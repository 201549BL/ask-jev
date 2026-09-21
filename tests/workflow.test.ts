import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDatabase } from '../scripts/local-db';
import { Fixtures, fixtureConfig } from '../scripts/fixtures';
import { Store } from '../src/store';
import { eligible, processInvocation } from '../src/workflow';
import { Fault, notices, preparedSchema, type Context, type Invocation, type JevRequest } from '../src/domain';
import { validReply } from '../src/contracts';
import scoreResult from './fixtures/jev-score.json';
import thinPrepared from './fixtures/thin-context-prepared.json';

let database: Awaited<ReturnType<typeof localDatabase>>;
let cfg = fixtureConfig(), api = new Fixtures(cfg), store: Store, time: number;
beforeAll(async () => { database = await localDatabase(); });
afterAll(async () => { await database.dispose(); });
beforeEach(async () => {
  await database.db.batch(['DELETE FROM spend', 'DELETE FROM invocations', 'DELETE FROM months'].map(sql => database.db.prepare(sql)));
  cfg = fixtureConfig(); api = new Fixtures(cfg); time = Date.parse('2026-09-19T12:00:00Z'); store = new Store(database.db, cfg, () => time);
});
async function run(event = api.event()) {
  await store.accept(event, eligible(event, cfg));
  await processInvocation(event.post.id, store, api, cfg);
  return (await store.get(event.post.id))!;
}
async function retry(id = '104') { time += 200000; await processInvocation(id, store, api, cfg); return (await store.get(id))!; }
async function ledger(): Promise<{ month: string; committed: number; pending: number }[]> { return (await database.db.prepare('SELECT * FROM monthly_spend').all<{ month: string; committed: number; pending: number }>()).results; }

describe('invocation to reply', () => {
  it('evaluates only chronological ancestors and renders the selected option probability, not confidence', async () => {
    const record = await run();
    expect(record.status).toBe('preview');
    expect(record.reply_text).toBe('Prototype (options):\n★ Alice: 88%\nPartial agreement: 6%\nInsufficient evidence: 4%\nBob: 2%');
    const state = JSON.parse(api.evaluations[0].state);
    expect(state.conversation.map((p: { id: string }) => p.id)).toEqual(['100', '101', '103', '104']);
    expect(api.evaluations[0].state).not.toMatch(/SIBLING|LATER/);
    expect(state.question).toBe('Who is right for this prototype?');
    expect(state.replyTarget.id).toBe('103');
    expect(api.preparations).toHaveLength(1);
    expect(api.replies).toHaveLength(0);
    expect((await ledger())[0].pending).toBe(0);
  });
  it('handles a standalone invocation', async () => {
    delete api.posts.get('104')!.parentId;
    expect((await run()).status).toBe('preview');
    expect(api.reads).toEqual(['104']);
    expect(JSON.parse(api.evaluations[0].state).replyTarget).toBeNull();
  });
  it('does not substitute an older post when the direct target is missing', async () => {
    api.posts.delete('103');
    await run();
    expect(JSON.parse(api.evaluations[0].state).replyTarget).toBeNull();
  });
  it.each(['@AskJev', '@Alice @AskJev ?'])('accepts a question inferred for bare invocation %s', async text => {
    api.posts.get('104')!.text = text;
    api.prepared = { ...preparedSchema.parse(api.prepared), inferred: true };
    const record = await run();
    expect(record.failure).toBeNull();
    expect(record.reply_text).toBe('Prototype (options):\n★ Alice: 88%\nPartial agreement: 6%\nInsufficient evidence: 4%\nBob: 2%');
    expect(JSON.parse(api.evaluations[0].state)).toMatchObject({ inferred: true, originalMessage: text, question: 'Who is right for this prototype?' });
  });
  it('collects a fresh chain for explicitly tagged follow-ups to the bot', async () => {
    const botReply = { ...api.posts.get('104')!, id: '106', authorId: '900', author: 'AskJev', text: 'Previous judgment', parentId: '104', createdAt: '2026-09-19T10:06:00.000Z' };
    api.posts.set('106', botReply);
    const follow = { ...api.posts.get('104')!, id: '107', text: '@AskJev Who is right for this prototype?', mentions: ['900'], parentId: '106', replyToUserId: '900', createdAt: '2026-09-19T10:07:00.000Z' };
    api.posts.set('107', follow);
    const event: Invocation = { post: follow, eventId: 'followup', trigger: 'reply' };
    expect((await run(event)).status).toBe('preview');
    expect(JSON.parse(api.evaluations[0].state).conversation.map((p: { id: string }) => p.id)).toEqual(['100', '101', '103', '104', '106', '107']);
  });
  it.each(['outsider', 'self', 'unrelated'] as const)('ignores %s before paid work', async scenario => {
    const event = api.event();
    if (scenario === 'outsider') event.post.authorId = '555';
    if (scenario === 'self') event.post.authorId = '900';
    if (scenario === 'unrelated') { event.trigger = 'reply'; event.post.replyToUserId = '10'; event.post.mentions = []; }
    expect((await run(event)).status).toBe('ignored');
    expect(api.reads).toEqual([]); expect(api.preparations).toEqual([]); expect(await ledger()).toEqual([]);
  });
  it.each([false, true])('ignores untagged replies to the bot before paid work (public access: %s)', async publicAccess => {
    cfg.publicAccess = publicAccess; cfg.posting = true;
    const event = api.event(); event.trigger = 'reply';
    event.post.mentions = []; event.post.text = 'What about this?'; event.post.replyToUserId = cfg.botId;
    expect((await run(event)).status).toBe('ignored');
    expect(api.reads).toEqual([]); expect(api.preparations).toEqual([]);
    expect(api.evaluations).toEqual([]); expect(api.replies).toEqual([]); expect(await ledger()).toEqual([]);
  });
  it('ignores previously accepted untagged replies when processing queued work', async () => {
    const event = api.event(); event.trigger = 'reply';
    event.post.mentions = []; event.post.replyToUserId = cfg.botId;
    await store.accept(event, true);
    await processInvocation(event.post.id, store, api, cfg);
    expect((await store.get(event.post.id))?.status).toBe('ignored');
    expect(api.reads).toEqual([]); expect(api.replies).toEqual([]);
  });
  it('checks allowlist again after an account is removed', async () => {
    const event = api.event(); await store.accept(event, true); cfg.allowedUsers = [];
    await processInvocation(event.post.id, store, api, cfg);
    expect((await store.get(event.post.id))!.status).toBe('ignored'); expect(api.reads).toEqual([]);
  });
  it.each(['mention', 'reply'] as const)('public access answers a new user’s tagged %s event once', async trigger => {
    cfg.publicAccess = true; cfg.posting = true;
    const event = api.event(); event.post.authorId = '555'; event.trigger = trigger;
    if (trigger === 'reply') { event.post.replyToUserId = cfg.botId; }
    expect((await run(event)).status).toBe('replied');
    await run(event);
    expect(api.evaluations).toHaveLength(1);
    expect(api.replies).toEqual([{ parentId: event.post.id, text: 'Prototype (options):\n★ Alice: 88%\nPartial agreement: 6%\nInsufficient evidence: 4%\nBob: 2%' }]);
  });
  it.each(['self', 'unrelated', 'unmentioned'] as const)('public access still ignores %s activity before paid work', async scenario => {
    cfg.publicAccess = true; cfg.posting = true;
    const event = api.event();
    if (scenario === 'self') event.post.authorId = cfg.botId;
    if (scenario === 'unrelated') { event.trigger = 'reply'; event.post.replyToUserId = '10'; event.post.mentions = []; }
    if (scenario === 'unmentioned') event.post.mentions = [];
    expect((await run(event)).status).toBe('ignored');
    expect(api.reads).toEqual([]); expect(api.replies).toEqual([]);
  });
  it('stops new users in queued work when public access is turned off again', async () => {
    cfg.publicAccess = true;
    const event = api.event(); event.post.authorId = '555';
    await store.accept(event, eligible(event, cfg));
    cfg.publicAccess = false;
    await processInvocation(event.post.id, store, api, cfg);
    expect((await store.get(event.post.id))?.status).toBe('ignored');
    expect(api.reads).toEqual([]);
  });
  it('enforces the same monthly budget for public users', async () => {
    cfg.publicAccess = true; cfg.monthly = cfg.hosting;
    const event = api.event(); event.post.authorId = '555';
    const record = await run(event);
    expect(record.failure).toBe('budget'); expect(api.reads).toEqual([]); expect(api.evaluations).toEqual([]);
  });
  it('deduplicates repeated events and concurrent claims with one evaluation and reply', async () => {
    cfg.posting = true;
    const event = api.event();
    await Promise.all([store.accept(event, true), store.accept({ ...event, eventId: 'overlap' }, true)]);
    await Promise.all([processInvocation('104', store, api, cfg), processInvocation('104', store, api, cfg)]);
    await run();
    expect(api.evaluations).toHaveLength(1); expect(api.replies).toHaveLength(1);
    expect(api.replies[0].parentId).toBe('104'); expect((await store.get('104'))?.reply_id).toBe('reply-9000');
  });
  it.each(['deleted', 'cycle', 'future', 'wrong-id'] as const)('marks %s ancestors as incomplete', async kind => {
    if (kind === 'deleted') api.posts.delete('100');
    if (kind === 'cycle') api.posts.get('100')!.parentId = '103';
    if (kind === 'future') api.posts.get('100')!.createdAt = '2026-09-20T10:00:00.000Z';
    if (kind === 'wrong-id') api.posts.get('100')!.id = '999';
    const record = await run();
    expect(record.reply_text).toContain('Partial context.');
    expect(JSON.parse(api.evaluations[0].state).context.complete).toBe(false);
    expect(api.reads.length).toBeLessThanOrEqual(4);
  });
  it('does not invent an unavailable invocation', async () => {
    const event = api.event(); api.posts.delete('104');
    expect((await run(event)).reply_text).toBe(notices.unavailable); expect(api.evaluations).toEqual([]);
  });
  it.each(['@AskJev who is right here??', '@Alice @AskJev can you judge this?'])('evaluates a clarified request while retaining original message %s', async text => {
    api.posts.get('104')!.text = text;
    api.prepared = { ...preparedSchema.parse(api.prepared), question: 'Whose architecture is better supported for this prototype?', inferred: false };
    const record = await run();
    expect(record.failure).toBeNull();
    expect(record.reply_text).toBe('Prototype (options):\n★ Alice: 88%\nPartial agreement: 6%\nInsufficient evidence: 4%\nBob: 2%');
    const state = JSON.parse(api.evaluations[0].state);
    expect(state.originalMessage).toBe(text);
    expect(state.conversation.at(-1).text).toBe(text);
    expect(state.question).toBe('Whose architecture is better supported for this prototype?');
    expect(JSON.parse(record.checkpoint_json).prepared.question).toBe(state.question);
  });
  it('does not use inference metadata as an exact-copy gate', async () => {
    api.posts.get('104')!.text = '@AskJev';
    api.prepared = { ...preparedSchema.parse(api.prepared), inferred: false };
    expect((await run()).failure).toBeNull();
    expect(api.evaluations).toHaveLength(1);
    expect(JSON.parse(api.evaluations[0].state).inferred).toBe(true);
  });
  it('marks an added question as explicit even when Gemini calls it inferred', async () => {
    api.prepared = { ...preparedSchema.parse(api.prepared), inferred: true };
    expect((await run()).failure).toBeNull();
    expect(JSON.parse(api.evaluations[0].state).inferred).toBe(false);
  });
  it.each(['standalone', 'missing-parent'] as const)('lets Jev pick from named options with no supporting evidence: %s', async kind => {
    const invocation = api.posts.get('104')!;
    invocation.text = '@AskJev Pizza or tacos for dinner? Pick the best one.';
    if (kind === 'standalone') delete invocation.parentId;
    else invocation.parentId = 'deleted';
    api.prepared = structuredClone(thinPrepared);
    api.result = { model: cfg.jevModel, answers: { dinner: { type: 'choice', choice: 'pizza', confidence: 0.1, probabilities: { pizza: 0.51, tacos: 0.49 } } }, usage: { input_tokens: 10, output_tokens: 2 } };
    const record = await run();
    expect(record.failure).toBeNull();
    expect(record.reply_text).toBe('Dinner pick (options):\n★ Pizza: 51%\nTacos: 49%' + (kind === 'missing-parent' ? '\nPartial context.' : ''));
    expect(api.evaluations).toHaveLength(1);
    expect(api.evaluations[0].questions.dinner).toMatchObject({ type: 'choice', criteria: {
      pizza: thinPrepared.questions[0].options[0].description,
      tacos: thinPrepared.questions[0].options[1].description,
    } });
    const state = JSON.parse(api.evaluations[0].state);
    expect(state.conversation).toHaveLength(1);
    expect(state.originalMessage).toBe(invocation.text);
    expect(state.replyTarget).toBeNull();
    expect(state.context.missing).toEqual(kind === 'missing-parent' ? ['deleted'] : []);
  });
  it('asks for a task when no subject can be identified, without inventing a Jev question', async () => {
    api.posts.get('104')!.text = '@AskJev what do you think?';
    delete api.posts.get('104')!.parentId;
    api.prepared = { ...preparedSchema.parse(api.prepared), evaluable: false, questions: [] };
    expect((await run()).reply_text).toBe(notices.insufficient); expect(api.evaluations).toEqual([]);
  });
  it.each(['duplicate-question', 'duplicate-option', 'invalid-rubric', 'unsupported'] as const)('rejects %s preparation', async kind => {
    const p = preparedSchema.parse(api.prepared), question = p.questions[0];
    if (kind === 'duplicate-question') p.questions.push(question);
    if (kind === 'duplicate-option' && question.type === 'choice') question.options[1].id = question.options[0].id;
    if (kind === 'invalid-rubric') p.questions = [{ id: 'bad', type: 'score', instructions: 'Rate', label: 'Rating', levels: ['One level'] }];
    api.prepared = kind === 'unsupported' ? { ...p, questions: [{ type: 'essay' }] } : p;
    expect((await run()).reply_text).toBe(notices.invalid); expect(api.evaluations).toEqual([]);
  });
  it('normalizes a score by its actual rubric endpoints', async () => {
    const levels = Object.values(scoreResult.answers.complexity.legend);
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'complexity', label: 'Overengineering', type: 'score', instructions: 'Rate unnecessary complexity', levels }] };
    api.result = scoreResult;
    expect((await run()).reply_text).toBe('Overengineering: 9.2/10\nRating probabilities: 0/10: 2% · 5/10: 12% · 10/10: 86%');
  });
  it('maps five unnumbered rubric levels to a 0–10 display in application code', async () => {
    const levels = ['Cannot deliver', 'Major changes needed', 'Substantial effort needed', 'Minor obstacles remain', 'Straightforward delivery'];
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'feasibility', label: 'Feasibility', type: 'score', instructions: 'Rate delivery feasibility', levels }] };
    api.result = { model: cfg.jevModel, answers: { feasibility: {
      type: 'score', score: 2.75, confidence: 0.4,
      probabilities: { '0': 0.05, '1': 0.1, '2': 0.2, '3': 0.35, '4': 0.3 },
      legend: Object.fromEntries(levels.map((level, i) => [String(i), level])),
    } }, usage: { input_tokens: 10, output_tokens: 2 } };
    expect((await run()).reply_text).toBe('Feasibility: 6.9/10\nRating probabilities: 0/10: 5% · 2.5/10: 10% · 5/10: 20% · 7.5/10: 35% · 10/10: 30%');
    expect(api.evaluations[0].questions.feasibility).toMatchObject({ type: 'score', criteria: levels });
  });
  it('rejects a score inconsistent with its documented probability-weighted mean', async () => {
    const levels = Object.values(scoreResult.answers.complexity.legend);
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'complexity', label: 'Overengineering', type: 'score', instructions: 'Rate unnecessary complexity', levels }] };
    const result = structuredClone(scoreResult);
    result.answers.complexity.score = 1.5;
    api.result = result;
    const record = await run();
    expect(record.failure).toBe('score_distribution');
    expect(record.reply_text).toBe(notices.invalid);
  });
  it('displays Noul as probability of yes without invented confidence', async () => {
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'needed', label: 'Services needed', type: 'noul', instructions: 'Are twelve services needed?' }] };
    api.result = { model: cfg.jevModel, answers: { needed: { type: 'noul', noul: 0.12 } }, usage: { input_tokens: 12, output_tokens: 2 } };
    expect((await run()).reply_text).toBe('Services needed:\n★ No: 88%\nYes: 12%');
  });
  it('shows every choice including zero-probability outcomes and marks only Jev\'s selected tie winner', async () => {
    const probabilities = [0.3, 0.3, 0.1, 0.1, 0.1, 0.1, 0, 0];
    const options = probabilities.map((_, i) => ({ id: `option_${i}`, label: `Option ${i}`, description: `Alternative ${i}` }));
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'judgment', label: 'Comparison', instructions: 'Compare', type: 'choice', options }] };
    api.result = { model: cfg.jevModel, answers: { judgment: { type: 'choice', choice: 'option_1', confidence: 0.99, probabilities: Object.fromEntries(options.map((option, i) => [option.id, probabilities[i]])) } }, usage: { input_tokens: 10, output_tokens: 10 } };
    const record = await run();
    expect(record.failure).toBeNull();
    expect(record.reply_text).toContain('Comparison (options):\n★ Option 1: 30%\nOption 0: 30%');
    for (let i = 0; i < options.length; i++) expect(record.reply_text).toContain(`Option ${i}: ${Math.round(probabilities[i] * 100)}%`);
    expect(record.reply_text?.match(/★/g)).toHaveLength(1);
    expect(record.reply_text).not.toContain('99%');
    expect(validReply(record.reply_text!)).toBe(true);
  });
  it('shows both binary outcomes without inventing a winner for a tie', async () => {
    api.prepared = { ...preparedSchema.parse(api.prepared), questions: [{ id: 'needed', label: 'Needed', type: 'noul', instructions: 'Is it needed?' }] };
    api.result = { model: cfg.jevModel, answers: { needed: { type: 'noul', noul: 0.5 } }, usage: { input_tokens: 12, output_tokens: 2 } };
    expect((await run()).reply_text).toBe('Needed:\nYes: 50%\nNo: 50%');
  });
  it.each(['missing', 'unknown-choice', 'bad-probability', 'mismatched-type'] as const)('does not publish %s provider results', async kind => {
    const base = { type: 'choice', choice: 'alice', confidence: 0.5, probabilities: { alice: 0.88, bob: 0.02, partial: 0.06, insufficient: 0.04 } };
    api.result = { model: cfg.jevModel, answers: kind === 'missing' ? {} : { judgment: kind === 'unknown-choice' ? { ...base, choice: 'outsider' } : kind === 'bad-probability' ? { ...base, probabilities: { ...base.probabilities, alice: 1.5 } } : { type: 'noul', noul: 0.5 } }, usage: { input_tokens: 10, output_tokens: 2 } };
    expect((await run()).reply_text).toBe(notices.invalid);
  });
  it('preserves a legacy checkpoint result instead of deleting its selected option after evaluation', async () => {
    api.result = { model: cfg.jevModel, answers: { judgment: { type: 'choice', choice: 'insufficient', confidence: 0.3, probabilities: { alice: 0.1, bob: 0.1, partial: 0.1, insufficient: 0.7 } } }, usage: { input_tokens: 10, output_tokens: 1 } };
    expect((await run()).reply_text).toBe('Prototype (options):\n★ Insufficient evidence: 70%\nAlice: 10%\nBob: 10%\nPartial agreement: 10%');
  });
  it('keeps unsupported media in evidence without adding a routine reply footer', async () => {
    api.posts.get('100')!.media = [{ key: 'pic', type: 'photo', url: 'https://pbs.twimg.com/media/test.jpg' }, { key: 'vid', type: 'video' }];
    api.prepared = { ...preparedSchema.parse(api.prepared), imageDescriptions: [{ postId: '100', mediaKey: 'pic', description: 'A screenshot appears to show three active users.' }] };
    const record = await run();
    expect(record.reply_text).toContain('Images interpreted.'); expect(record.reply_text).not.toContain('Some media not evaluated.');
    expect(JSON.parse(api.evaluations[0].state).interpretedImages).toHaveLength(1);
    expect(JSON.parse(api.evaluations[0].state).context.limitations).toContain('100/vid: video not evaluated');
  });
  it('condenses oversized context once, preserving the explicit question and limitations', async () => {
    api.posts.get('100')!.text = 'The competing claim. '.repeat(2000);
    const original = api.prepare.bind(api);
    api.prepare = async (context, condense) => {
      const response = await original(context, condense);
      return { ...response, value: condense ? { ...preparedSchema.parse(response.value), condensed: true, state: 'Alice supports one database for three users and a two-day deadline; Bob supports twelve services for anticipated growth.' } : response.value };
    };
    const record = await run();
    expect(record.reply_text).toContain('Context condensed.'); expect(api.preparations.map(p => p.condense)).toEqual([false, true]);
    expect(JSON.parse(api.evaluations[0].state).question).toBe('Who is right for this prototype?');
    expect(JSON.parse(api.evaluations[0].state).originalMessage).toBe(api.posts.get('104')!.text);
    expect(JSON.parse(api.evaluations[0].state).replyTarget).toEqual(api.posts.get('103'));
  });
  it('stops when condensed context still exceeds limits', async () => {
    api.posts.get('100')!.text = 'Long text '.repeat(4000);
    api.prepared = { ...preparedSchema.parse(api.prepared), condensed: true, state: 'Still long '.repeat(4000) };
    expect((await run()).reply_text).toBe(notices.too_large); expect(api.evaluations).toEqual([]);
  });
  it('rejects an unrepresentable reply without truncating the verdict or notices', async () => {
    const p = preparedSchema.parse(api.prepared), q = p.questions[0];
    q.label = '漢'.repeat(48);
    if (q.type === 'choice') q.options[0].label = '語'.repeat(48);
    p.questions.push({ ...q, id: 'other' }); api.prepared = p;
    const original = api.result as { answers: Record<string, unknown> };
    api.result = { ...original, answers: { ...original.answers, other: original.answers.judgment } };
    expect((await run()).reply_text).toBe(notices.invalid);
    expect(validReply('👨‍👩‍👧‍👦'.repeat(140))).toBe(true);
    expect(validReply('漢'.repeat(141))).toBe(false);
  });
});

describe('retries and recovery', () => {
  it('yields long chains durably without evaluating partial retrieval or rereading posts', async () => {
    for (let i = 0; i < 30; i++) api.posts.set(`ancestor-${i}`, { ...api.posts.get('100')!, id: `ancestor-${i}`, parentId: i ? `ancestor-${i - 1}` : undefined, createdAt: new Date(Date.parse('2026-09-19T09:00:00Z') + i * 1000).toISOString() });
    api.posts.get('104')!.parentId = 'ancestor-29';
    expect((await run()).status).toBe('retry'); expect(api.evaluations).toHaveLength(0);
    expect((await retry()).status).toBe('preview');
    expect(api.reads).toHaveLength(31); expect(new Set(api.reads).size).toBe(31);
    expect(JSON.parse(api.evaluations[0].state).conversation).toHaveLength(31);
  });
  it('retries a recoverable read with checkpointed ancestors and charged attempts', async () => {
    const read = api.readPost.bind(api); let failed = false;
    api.readPost = async id => { if (id === '101' && !failed) { failed = true; throw new Fault('http_429', true, 10); } return read(id); };
    const first = await run(); expect(first.status).toBe('retry'); expect(first.next_attempt - time).toBeGreaterThanOrEqual(10000);
    expect((await retry()).status).toBe('preview'); expect(api.reads.filter(id => id === '104')).toHaveLength(1);
    expect((await ledger())[0].pending).toBe(cfg.rates.xRead);
  });
  it('does not repeat preparation when retrying Jev', async () => {
    const evaluate = api.evaluate.bind(api); let attempts = 0;
    api.evaluate = async request => { if (++attempts === 1) throw new Fault('http_529', true); return evaluate(request); };
    expect((await run()).status).toBe('retry'); expect((await retry()).status).toBe('preview');
    expect(api.preparations).toHaveLength(1); expect(api.evaluations).toHaveLength(1);
  });
  it('bounds retries and publishes one fixed failure notice', async () => {
    let calls = 0;
    cfg.posting = true; api.evaluate = async () => { calls++; throw new Fault('http_503', true); };
    await run(); await retry(); await retry(); const record = await retry();
    expect(record.status).toBe('replied'); expect(record.reply_text).toBe(notices.failed); expect(api.replies).toHaveLength(1);
    expect(calls).toBe(3);
  });
  it('leaves missing credentials operator-visible without paid calls', async () => {
    api.checkCredentials = () => { throw new Fault('credentials'); };
    expect((await run()).status).toBe('failed'); expect(api.reads).toEqual([]); expect(api.replies).toEqual([]);
  });
  it('reconciles a timeout with an accepted reply without posting twice', async () => {
    cfg.posting = true;
    api.postReply = async (parentId, text) => { api.replies.push({ parentId, text }); throw new Fault('network', true, 0, true); };
    expect((await run()).status).toBe('posting');
    api.reconciliation = 'confirmed-reply';
    const record = await retry(); expect(record.status).toBe('replied'); expect(record.reply_id).toBe('confirmed-reply'); expect(api.replies).toHaveLength(1);
  });
  it('retains unresolved writes for inspection and never blindly retries', async () => {
    cfg.posting = true; api.postReply = async () => { throw new Fault('network', true, 0, true); };
    await run(); expect((await retry()).status).toBe('uncertain');
    expect(await store.due()).toEqual([]); expect((await retry()).status).toBe('uncertain');
  });
  it('recovers a crashed posting worker by reconciliation', async () => {
    cfg.posting = true; const event = api.event(); await store.accept(event, true);
    const claimed = (await store.claim('104'))!;
    await store.save(claimed, { postingAt: time }, { status: 'posting', replyText: 'Previous result' });
    api.reconciliation = 'previous-id';
    api.checkCredentials = stage => { if (stage !== 'reconcile') throw new Fault('credentials'); };
    const record = await retry(); expect(record.reply_id).toBe('previous-id'); expect(api.replies).toEqual([]); expect(api.evaluations).toEqual([]);
  });
  it('retries an explicit write rate-limit rejection without re-evaluating', async () => {
    cfg.posting = true; const post = api.postReply.bind(api); let calls = 0;
    api.postReply = async (id, text) => { if (++calls === 1) throw new Fault('http_429', true, 10); return post(id, text); };
    expect((await run()).status).toBe('retry'); expect((await retry()).status).toBe('replied');
    expect(api.evaluations).toHaveLength(1); expect(api.replies).toHaveLength(1);
    expect((await store.get('104'))?.failure).toBeNull();
  });
  it('keeps an ambiguous write uncertain when reconciliation credentials are missing', async () => {
    cfg.posting = true;
    api.postReply = async () => { throw new Fault('network', true, 0, true); };
    await run();
    api.checkCredentials = () => { throw new Fault('credentials'); };
    expect((await retry()).status).toBe('uncertain');
    expect(await store.due()).toEqual([]);
  });
  it('does not recursively post error notices when posting is rejected', async () => {
    cfg.posting = true; const post = vi.fn(async () => { throw new Fault('http_403'); }); api.postReply = post;
    expect((await run()).status).toBe('failed'); expect(post).toHaveBeenCalledTimes(1); await retry(); expect(post).toHaveBeenCalledTimes(1);
  });
  it('fences a stale worker after lease expiry', async () => {
    await store.accept(api.event(), true); const old = (await store.claim('104'))!;
    time += cfg.leaseMs + 1; const current = (await store.claim('104'))!;
    await expect(store.reserve(old, 'evaluate', 10)).rejects.toMatchObject({ code: 'lease_lost' });
    await expect(store.save(old, {}, { status: 'replied' })).rejects.toMatchObject({ code: 'lease_lost' });
    await store.save(current, {}, { status: 'preview' });
  });
});

describe('spending controls', () => {
  it('does not evaluate a budget-truncated ancestor chain', async () => {
    cfg.contextBudget = 2 * cfg.rates.xRead;
    expect((await run()).reply_text).toBe(notices.context_budget); expect(api.reads).toHaveLength(2); expect(api.evaluations).toEqual([]);
  });
  it('blocks new paid work when hosting consumes the month', async () => {
    cfg.monthly = cfg.hosting;
    expect((await run()).reply_text).toBe(notices.budget); expect(api.reads).toEqual([]); expect(api.preparations).toEqual([]);
  });
  it('does not post even a failure notice without a write reservation', async () => {
    cfg.monthly = cfg.hosting; cfg.posting = true;
    expect((await run()).status).toBe('failed'); expect(api.replies).toEqual([]);
  });
  it('atomically reserves the remaining balance across concurrent invocations', async () => {
    cfg.monthly = cfg.hosting + 100;
    const event = api.event(); await store.accept(event, true); await store.accept({ ...event, post: { ...event.post, id: 'other' } }, true);
    const a = (await store.claim('104'))!, b = (await store.claim('other'))!;
    const outcomes = await Promise.allSettled([store.reserve(a, 'evaluate', 80), store.reserve(b, 'evaluate', 80)]);
    expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
    expect((await ledger())[0].committed).toBe(cfg.hosting + 80);
  });
  it('cannot raise a lowered monthly ceiling through an older worker configuration', async () => {
    await store.month();
    const lower = new Store(database.db, { ...cfg, monthly: cfg.hosting + 10 }, () => time);
    await lower.month(); await store.month();
    expect((await database.db.prepare('SELECT ceiling FROM months').first<{ ceiling: number }>())?.ceiling).toBe(cfg.hosting + 10);
  });
  it('reconciles actual costs once and blocks when actual usage overruns an estimate', async () => {
    cfg.monthly = cfg.hosting + 100; await store.accept(api.event(), true); const record = (await store.claim('104'))!;
    const reservation = await store.reserve(record, 'evaluate', 80); await store.reconcile(reservation, 120); await store.reconcile(reservation, 0);
    await expect(store.reserve(record, 'evaluate', 1)).rejects.toMatchObject({ code: 'budget' }); expect((await ledger())[0].committed).toBe(cfg.hosting + 120);
  });
  it('accounts every delivered event including duplicates and ignored users', async () => {
    await store.ingress('104'); await store.ingress('104'); await store.ingress('outsider');
    expect((await ledger())[0].committed).toBe(cfg.hosting + cfg.rates.xEvent * 3);
  });
  it('rolls over by UTC calendar month while preserving outstanding prior reservations', async () => {
    await store.accept(api.event(), true); const record = (await store.claim('104'))!;
    const reserved = await store.reserve(record, 'evaluate', 100);
    time = Date.parse('2026-10-01T00:00:00Z'); await store.ingress('104'); await store.reconcile(reserved, 50);
    const months = await ledger();
    expect(months.map(m => m.month)).toEqual(['2026-09', '2026-10']);
    expect(months[0].committed).toBe(cfg.hosting + 50); expect(months[1].committed).toBe(cfg.hosting + cfg.rates.xEvent);
  });
});
