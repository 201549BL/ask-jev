import { afterAll, beforeAll, expect, it } from 'vitest';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import activity from './fixtures/activity.json';

let runtime: Miniflare;
beforeAll(async () => {
  const bundle = await build({ entryPoints: ['src/worker.ts'], bundle: true, write: false, format: 'esm', target: 'es2023', platform: 'browser', external: ['node:*'] });
  runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-09-18', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], queueProducers: { WORK: 'ask-jev' }, bindings: { BOT_ID: '900', BOT_HANDLE: 'AskJev', TEST_USER_IDS: '30', PROCESSING_ENABLED: 'false', POSTING_ENABLED: 'false', X_CONSUMER_SECRET: 'test-secret' } }));
  const db = await runtime.getD1Database('DB');
  const sql = await readFile(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
  await db.batch(sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
});

it('renews from the scheduled handler in workerd even while processing and posting are disabled', async () => {
  const requests: string[] = [];
  const bundle = await build({ stdin: { contents: `import worker from './src/worker'; export default { async fetch(request, env) { await worker.scheduled({ scheduledTime: Date.now(), cron: '*/5 * * * *', noRetry() {} }, env); return new Response('done'); } };`, resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', target: 'es2023', platform: 'browser', external: ['node:*'] });
  const authRuntime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-09-18', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], bindings: { BOT_ID: '900', PROCESSING_ENABLED: 'false', POSTING_ENABLED: 'false',
      X_CLIENT_ID: 'client', X_CLIENT_SECRET: 'secret', X_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
      X_OAUTH_BOOTSTRAP: JSON.stringify({ accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 }) },
    outboundService: async request => {
      requests.push(request.url);
      return Response.json({ token_type: 'bearer', access_token: 'renewed', refresh_token: 'rotated', expires_in: 7200, scope: 'tweet.read users.read tweet.write offline.access' });
    },
  }));
  try {
    const db = await authRuntime.getD1Database('DB');
    await db.prepare(await readFile(new URL('../migrations/0002_x_oauth.sql', import.meta.url), 'utf8')).run();
    expect((await authRuntime.dispatchFetch('https://example.test/test-cron')).status).toBe(200);
    expect(await db.prepare('SELECT state,version FROM x_oauth').first()).toEqual({ state: 'ready', version: 1 });
    expect(requests).toEqual(['https://api.x.com/2/oauth2/token']);
  } finally { await authRuntime.dispose(); }
});
afterAll(async () => { await runtime?.dispose(); });
it('runs the actual Worker bundle and persists a signed request in workerd', async () => {
  expect((await runtime.dispatchFetch('https://example.test/health')).status).toBe(200);
  expect((await runtime.dispatchFetch('https://example.test/unknown')).status).toBe(404);
  const body = JSON.stringify(activity), signature = `sha256=${createHmac('sha256', 'test-secret').update(body).digest('base64')}`;
  const response = await runtime.dispatchFetch('https://example.test/webhooks/x', { method: 'POST', body, headers: { 'x-twitter-webhooks-signature': signature } });
  expect(response.status).toBe(200);
  const db = await runtime.getD1Database('DB');
  expect(await db.prepare('SELECT id,status FROM invocations').first()).toEqual({ id: '104', status: 'queued' });
  const crc = await runtime.dispatchFetch('https://example.test/webhooks/x?crc_token=challenge');
  expect(await crc.json()).toEqual({ response_token: `sha256=${createHmac('sha256', 'test-secret').update('challenge').digest('base64')}` });
});
