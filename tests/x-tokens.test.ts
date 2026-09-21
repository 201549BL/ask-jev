import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { localDatabase } from '../scripts/local-db';
import { XTokens, type TokenCredentials } from '../src/x-tokens';
import { xScopes } from '../src/x-oauth';
import { XClient } from '../src/providers/x';
import { fixtureConfig } from '../scripts/fixtures';

let database: Awaited<ReturnType<typeof localDatabase>>;
let now: number;
const credentials: TokenCredentials = {
  clientId: 'test-client', clientSecret: 'test-client-secret', encryptionKey: 'ab'.repeat(32),
  bootstrap: JSON.stringify({ accessToken: 'bootstrap-access', refreshToken: 'bootstrap-refresh', expiresAt: 9999999999999 }),
};
const tokenResponse = (suffix = '1') => ({ token_type: 'bearer', access_token: `access-${suffix}`, refresh_token: `refresh-${suffix}`, expires_in: 7200, scope: xScopes.join(' ') });
beforeAll(async () => { database = await localDatabase(); });
afterAll(async () => { await database.dispose(); });
beforeEach(async () => { await database.db.prepare('DELETE FROM x_oauth').run(); now = 1000000; });

it('rotates once across concurrent workers, encrypts credentials, and reuses the durable result after restart', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe('https://api.x.com/2/oauth2/token');
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Basic ${Buffer.from('test-client:test-client-secret').toString('base64')}`);
    expect(new URLSearchParams(String(init?.body)).get('refresh_token')).toBe('bootstrap-refresh');
    started(); await gate;
    return Response.json(tokenResponse());
  });
  const first = new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken();
  await entered;
  await expect(new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken()).rejects.toMatchObject({ code: 'x_oauth_refresh_busy' });
  release(); expect(await first).toBe('access-1');
  expect(await new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken()).toBe('access-1');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const row = await database.db.prepare('SELECT * FROM x_oauth').first();
  expect(JSON.stringify(row)).not.toMatch(/bootstrap-access|bootstrap-refresh|access-1|refresh-1|test-client-secret/);
  expect(row).toMatchObject({ version: 1, state: 'ready', expires_at: now + 7200000 });
});

it('uses the rotated refresh token at the next renewal and supplies the current access token to replies', async () => {
  const used: string[] = [];
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    used.push(new URLSearchParams(String(init?.body)).get('refresh_token')!);
    return Response.json(tokenResponse(String(used.length)));
  });
  const tokens = new XTokens(database.db, '900', credentials, fetcher, () => now);
  await tokens.accessToken();
  now += 6700000;
  const post = vi.fn(async (_url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer access-2');
    return Response.json({ data: { id: 'reply-1' } });
  });
  expect((await new XClient(fixtureConfig(), 'read', () => tokens.accessToken(), post).postReply('104', 'Test')).value).toBe('reply-1');
  expect(used).toEqual(['bootstrap-refresh', 'refresh-1']);
});

it.each(['network', 'server', 'revoked', 'scope', 'json', 'oversized'] as const)('fails closed without leaking or replaying credentials after %s failure', async kind => {
  const fetcher = vi.fn(async () => {
    if (kind === 'network') throw new Error('private-token-value');
    if (kind === 'server') return new Response('private-token-value', { status: 503 });
    if (kind === 'revoked') return new Response('private-token-value', { status: 400 });
    if (kind === 'scope') return Response.json({ ...tokenResponse(), scope: xScopes.join(' ') + ' dm.read' });
    if (kind === 'oversized') return new Response('x'.repeat(40000));
    return new Response('private-token-value');
  });
  const tokens = new XTokens(database.db, '900', credentials, fetcher, () => now);
  await expect(tokens.accessToken()).rejects.toMatchObject({ code: kind === 'revoked' ? 'x_oauth_reauthorize' : 'x_oauth_refresh_uncertain' });
  now += 3600000;
  await expect(new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken()).rejects.toMatchObject({ code: 'x_oauth_reauthorize' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('does not replay a rotating token after a crashed worker leaves refresh in flight', async () => {
  const fetcher = vi.fn(async () => Response.json(tokenResponse()));
  await new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken();
  await database.db.prepare("UPDATE x_oauth SET state='refreshing'").run();
  now += 120000;
  await expect(new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken()).rejects.toMatchObject({ code: 'x_oauth_refresh_uncertain' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('honors rate-limit cooldown and stops after three rejected renewals', async () => {
  const fetcher = vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': '120' } }));
  const tokens = new XTokens(database.db, '900', credentials, fetcher, () => now);
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(tokens.accessToken()).rejects.toMatchObject({ code: 'x_oauth_rate_limit' });
    if (attempt < 2) await expect(tokens.accessToken()).rejects.toMatchObject({ code: 'x_oauth_rate_limit', retryAfter: 120 });
    now += 120000;
  }
  await expect(tokens.accessToken()).rejects.toMatchObject({ code: 'x_oauth_reauthorize' });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('rejects ciphertext tampering and the wrong encryption key before sending credentials', async () => {
  const fetcher = vi.fn(async () => Response.json(tokenResponse()));
  await new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken();
  await expect(new XTokens(database.db, '900', { ...credentials, encryptionKey: 'cd'.repeat(32) }, fetcher, () => now).accessToken()).rejects.toMatchObject({ code: 'x_oauth_storage' });
  await database.db.prepare("UPDATE x_oauth SET payload='invalid'").run();
  await expect(new XTokens(database.db, '900', credentials, fetcher, () => now).accessToken()).rejects.toMatchObject({ code: 'x_oauth_storage' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
