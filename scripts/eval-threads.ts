// Small manual live-eval batch. Uses the production workflow; X is fixture-only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import originalCases from '../tests/fixtures/thread-evals.json';
import genericCases from '../tests/fixtures/generic-invocation-evals.json';
import thinCases from '../tests/fixtures/thin-context-evals.json';
import { config } from '../src/config';
import { postSchema, type JevRequest } from '../src/domain';
import { restRunner } from '../src/providers/gateway';
import { Models } from '../src/providers/models';
import { Store } from '../src/store';
import { eligible, processInvocation } from '../src/workflow';
import { Fixtures } from './fixtures';
import { localDatabase } from './local-db';

const cases = process.argv.includes('--thin') ? thinCases : process.argv.includes('--generic') ? genericCases : originalCases;
const noInstructions = process.argv.includes('--no-instructions');
const selected = process.argv.slice(2).filter(arg => !['--generic', '--thin', '--no-instructions'].includes(arg));
if (selected.some(id => !cases.some(c => c.id === id))) throw new Error('Unknown case ID');
const settings = {
  ...JSON.parse(readFileSync('wrangler.jsonc', 'utf8')).vars,
  ...(existsSync('.dev.vars') ? parseEnv(readFileSync('.dev.vars', 'utf8')) : {}),
  ...process.env,
};
const cfg = config({ ...settings, BOT_ID: '900', BOT_HANDLE: 'AskJev', TEST_USER_IDS: '30',
  PUBLIC_ACCESS_ENABLED: 'false', PROCESSING_ENABLED: 'true', POSTING_ENABLED: 'false', IMAGE_INTERPRETATION_ENABLED: 'false' });
let token = settings.CLOUDFLARE_API_TOKEN;
if (!token) {
  try {
    token = JSON.parse(execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'auth', 'token', '--json'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: '.wrangler/logs' },
    })).token;
  } catch { throw new Error('Run wrangler login or configure CLOUDFLARE_API_TOKEN'); }
}
if (typeof token !== 'string' || !token) throw new Error('Missing Cloudflare token');
const run = restRunner(cfg, token);
const output = `.private/evals/${new Date().toISOString().replace(/[:.]/g, '-')}`;
mkdirSync(output, { recursive: true });
const database = await localDatabase('.wrangler/live-preview');
try {
  const store = new Store(database.db, cfg);
  for (const scenario of cases.filter(c => !selected.length || selected.includes(c.id))) {
    const fixture = new Fixtures(cfg);
    fixture.posts.clear();
    const invocationId = `eval-${scenario.id}-${crypto.randomUUID()}`;
    const ids = new Map(scenario.posts.map(p => [p.id, p.id === 'ask' ? invocationId : `${invocationId}-${p.id}`]));
    scenario.posts.forEach((p, i) => {
      const post = postSchema.parse({ ...p, id: ids.get(p.id), parentId: p.parentId ? ids.get(p.parentId) ?? p.parentId : undefined,
        authorId: p.id === 'ask' ? '30' : `person-${p.author}`, mentions: p.id === 'ask' ? ['900'] : [],
        createdAt: new Date(Date.UTC(2026, 8, 20, 10, i)).toISOString() });
      fixture.posts.set(post.id, post);
    });
    const event = { post: fixture.posts.get(invocationId)!, eventId: invocationId, trigger: 'mention' as const };
    const calls: { model: string; input: unknown; response: unknown }[] = [];
    const requests: JevRequest[] = [];
    const costs: { stage: string; microdollars: number }[] = [];
    const models = new Models(cfg, async (model, input) => {
      // Experimental ablation at the model boundary; production request builder is unchanged.
      if (noInstructions && model === cfg.jevModel) {
        const questions = input.questions as Record<string, Record<string, unknown>>;
        input = { ...input, questions: Object.fromEntries(Object.entries(questions).map(([id, question]) => {
          const { instructions: _instructions, ...rest } = question;
          return [id, { ...rest, instructions: "" }];
        })) };
      }
      const call = { model, input, response: undefined as unknown };
      calls.push(call);
      call.response = await run(model, input);
      return call.response;
    });
    fixture.prepare = async (context, condense) => {
      const result = await models.prepare(context, condense);
      costs.push({ stage: condense ? 'condense' : 'prepare', microdollars: result.cost });
      return result;
    };
    fixture.evaluate = async request => {
      requests.push(structuredClone(request));
      const result = await models.evaluate(request);
      costs.push({ stage: 'evaluate', microdollars: result.cost });
      return result;
    };
    fixture.preparationEstimate = context => models.preparationEstimate(context);
    fixture.evaluationEstimate = request => models.evaluationEstimate(request);
    await store.accept(event, eligible(event, cfg));
    for (let attempt = 0; attempt < 5; attempt++) {
      await processInvocation(invocationId, store, fixture, cfg);
      const record = await store.get(invocationId);
      if (record?.status !== 'retry') break;
      await new Promise(resolve => setTimeout(resolve, Math.min(60000, Math.max(0, record.next_attempt - Date.now()))));
    }
    const record = await store.get(invocationId);
    const checkpoint = JSON.parse(record?.checkpoint_json ?? '{}');
    const ledger = (await database.db.prepare('SELECT stage,reserved,actual FROM spend WHERE invocation=?').bind(invocationId).all()).results;
    const result = { experiment: noInstructions ? "jev-empty-instructions" : "default", scenario, invocationId, runAt: new Date().toISOString(), models: { preparation: cfg.preparationModel, evaluation: cfg.jevModel },
      status: record?.status, failure: record?.failure, reply: record?.reply_text, reads: fixture.reads, checkpoint, requests, calls, costs, ledger };
    writeFileSync(`${output}/${scenario.id}.json`, JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ case: scenario.id, status: record?.status, failure: record?.failure,
      question: checkpoint.prepared?.question, types: checkpoint.prepared?.questions.map((q: { type: string }) => q.type),
      evaluable: checkpoint.prepared?.evaluable, reply: record?.reply_text }));
  }
} finally { await database.dispose(); }
console.log(`Saved evidence: ${output}`);
