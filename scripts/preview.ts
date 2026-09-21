import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { execFileSync } from 'node:child_process';
import { restRunner } from '../src/providers/gateway';
import { localDatabase } from './local-db';
import { Fixtures, fixtureConfig } from './fixtures';
import { config } from '../src/config';
import { Models } from '../src/providers/models';
import { Store } from '../src/store';
import { eligible, processInvocation } from '../src/workflow';
import { Fault } from '../src/domain';

const live = process.argv.includes('--live');
const diagnostic = process.argv.includes('--diagnostic');
const responses: Record<string, unknown> = {};
const billingSources: Record<string, string> = {};
const deployment = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const localVars = live && existsSync('.dev.vars') ? parseEnv(readFileSync('.dev.vars', 'utf8')) : {};
const settings = { ...deployment.vars, ...localVars, ...process.env };
const cfg = live ? { ...config({ ...settings, BOT_ID: '900', TEST_USER_IDS: '30', PUBLIC_ACCESS_ENABLED: 'false', PROCESSING_ENABLED: 'true', POSTING_ENABLED: 'false' }), botHandle: 'AskJev' } : fixtureConfig();
const database = await localDatabase(live ? '.wrangler/live-preview' : false);
try {
  const fixture = new Fixtures(cfg), event = fixture.event();
  if (live) {
    let token = settings.CLOUDFLARE_API_TOKEN;
    if (!token) {
      try {
        // Capture into memory; never print, persist, or forward OAuth credentials
        // to anything except Cloudflare's account API.
        const auth = JSON.parse(execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'auth', 'token', '--json'], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: '.wrangler/logs' },
        }));
        if (typeof auth.token !== 'string') throw new Error('missing token');
        token = auth.token;
      } catch { throw new Fault('Run wrangler login or set CLOUDFLARE_API_TOKEN with Workers AI Read permission'); }
    }
    const run = restRunner(cfg, token!);
    const models = new Models(cfg, async (model, input) => {
      const value = await run(model, input);
      if (diagnostic) responses[model] = value;
      if (value && typeof value === 'object' && 'gatewayMetadata' in value) {
        const metadata = value.gatewayMetadata;
        if (metadata && typeof metadata === 'object' && 'keySource' in metadata) {
          billingSources[model] = metadata.keySource === 'Unified' ? 'Unified' : 'other';
        }
      }
      return value;
    });
    fixture.prepare = (context, condense) => models.prepare(context, condense);
    fixture.evaluate = request => models.evaluate(request);
    fixture.preparationEstimate = context => models.preparationEstimate(context);
    fixture.evaluationEstimate = request => models.evaluationEstimate(request);
    // Each explicit run is a new invocation, sharing a persistent monthly ledger.
    event.post.id = `preview-${crypto.randomUUID()}`;
    fixture.posts.set(event.post.id, event.post);
  }
  const store = new Store(database.db, cfg);
  await store.accept(event, eligible(event, cfg));
  for (let attempt = 0; attempt < 5; attempt++) {
    await processInvocation(event.post.id, store, fixture, cfg);
    const record = await store.get(event.post.id);
    if (record?.status !== 'retry') break;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, record.next_attempt - Date.now())));
  }
  const record = await store.get(event.post.id);
  console.log(live ? 'LIVE MODEL PREVIEW — fixture conversation, no X traffic' : 'DETERMINISTIC FIXTURE PREVIEW — simulated model judgment, no network providers');
  console.log(`Status: ${record?.status}\n\n${record?.reply_text ?? 'No reply'}\n`);
  const cp = JSON.parse(record?.checkpoint_json ?? '{}');
  console.log(JSON.stringify({ invocation: event.post.id, ancestors: cp.context?.posts.map((p: { id: string }) => p.id), failure: record?.failure, billingSources, models: { preparation: cfg.preparationModel, evaluation: cfg.jevModel, actualJev: cp.result?.model }, ledger: (await database.db.prepare('SELECT * FROM monthly_spend').all()).results }, null, 2));
  if (record?.status !== 'preview' || record?.failure) process.exitCode = 1;
} finally {
  // Explicit diagnostics contain fixture-only model responses, never auth headers.
  if (live && diagnostic) writeFileSync('.wrangler/live-preview-responses.json', JSON.stringify(responses, null, 2), { mode: 0o600 });
  await database.dispose();
}
