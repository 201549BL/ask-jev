import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { localDatabase } from '../scripts/local-db';
import { fixtureConfig, Fixtures } from '../scripts/fixtures';
import { Store } from '../src/store';
import { challenge, normalizeEvent, verifySignature, webhook } from '../src/webhook';
import { Models } from '../src/providers/models';
import { bindingRunner, restRunner, type ModelBinding } from '../src/providers/gateway';
import { XClient } from '../src/providers/x';
import { requestJson, type Fetch } from '../src/providers/http';
import { jevRequest, validatePrepared, validateResult } from '../src/contracts';
import { providers } from '../src/providers';
import { config } from '../src/config';
import { postSchema, type Context } from '../src/domain';
import activity from './fixtures/activity.json';
import prepared from './fixtures/prepared.json';
import jev from './fixtures/jev-choice.json';
import cloudflareJev from './fixtures/cloudflare-jev.json';
import aiSlopContext from './fixtures/ai-slop-context.json';

let database: Awaited<ReturnType<typeof localDatabase>>;
const cfg = { ...fixtureConfig(), gatewayAccount: 'test-account' }, secret = 'fixture-consumer-secret';
beforeAll(async () => { database = await localDatabase(); });
afterAll(async () => { await database.dispose(); });
beforeEach(async () => { await database.db.batch(['DELETE FROM spend', 'DELETE FROM invocations', 'DELETE FROM months'].map(sql => database.db.prepare(sql))); });
function signed(body = JSON.stringify(activity), signature?: string) {
  return new Request('https://example.test/webhooks/x', { method: 'POST', headers: { 'x-twitter-webhooks-signature': signature ?? `sha256=${createHmac('sha256', secret).update(body).digest('base64')}` }, body });
}
function context(): Context {
  const fixture = new Fixtures();
  return { posts: ['100', '101', '103', '104'].map(id => fixture.posts.get(id)!), complete: true, missing: [], limitations: [] };
}
it('uses X CRC and constant-time HMAC verification over the exact raw bytes', async () => {
  const expected = `sha256=${createHmac('sha256', secret).update('challenge-token').digest('base64')}`;
  expect(await challenge('challenge-token', secret)).toBe(expected);
  const response = await webhook(new Request('https://example.test/webhooks/x?crc_token=challenge-token'), cfg, new Store(database.db, cfg), secret, async () => {});
  expect(await response.json()).toEqual({ response_token: expected });
  const raw = new TextEncoder().encode(JSON.stringify(activity));
  expect(await verifySignature(raw, signed().headers.get('x-twitter-webhooks-signature'), secret)).toBe(true);
  expect(await verifySignature(new TextEncoder().encode('{}'), signed().headers.get('x-twitter-webhooks-signature'), secret)).toBe(false);
});
it('rejects forged events without durable work or spending', async () => {
  const enqueue = vi.fn(); const store = new Store(database.db, cfg);
  const response = await webhook(signed(undefined, 'sha256=forged'), cfg, store, secret, enqueue);
  expect(response.status).toBe(401); expect(await store.get('104')).toBeNull(); expect(enqueue).not.toHaveBeenCalled();
});
it('persists accepted work before enqueueing and acknowledgement, without inference', async () => {
  const store = new Store(database.db, cfg);
  const enqueue = vi.fn(async (id: string) => { expect((await store.get(id))?.status).toBe('queued'); });
  expect((await webhook(signed(), cfg, store, secret, enqueue)).status).toBe(200);
  expect(enqueue).toHaveBeenCalledWith('104'); expect((await store.get('104'))?.checkpoint_json).toBe('{}');
});
it('retains an outbox item when queue delivery fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = new Store(database.db, cfg);
  expect((await webhook(signed(), cfg, store, secret, async () => { throw new Error('queue unavailable'); })).status).toBe(200);
  expect(await store.due()).toEqual([{ id: '104' }]); log.mockRestore();
});
it('does not acknowledge a failed durable write', async () => {
  const store = new Store(database.db, cfg);
  store.accept = async () => { throw new Error('D1 unavailable'); };
  await expect(webhook(signed(), cfg, store, secret, async () => {})).rejects.toThrow('D1 unavailable');
});
it('normalizes the documented mention and direct-reply Activity envelopes', () => {
  expect(normalizeEvent(activity, cfg)?.post.parentId).toBe('103');
  const reply = structuredClone(activity); reply.data.event_type = 'post.reply.create'; reply.data.payload.in_reply_to_user_id = cfg.botId;
  expect(normalizeEvent(reply, cfg)?.trigger).toBe('reply');
  reply.data.filter.user_id = 'other'; expect(normalizeEvent(reply, cfg)).toBeNull();
});
it('deduplicates overlapping subscriptions while conservatively recording each delivery cost', async () => {
  const store = new Store(database.db, cfg);
  await webhook(signed(), cfg, store, secret, async () => {});
  const overlap = structuredClone(activity); overlap.data.event_type = 'post.reply.create'; overlap.data.event_uuid = 'reply-event';
  await webhook(signed(JSON.stringify(overlap)), cfg, store, secret, async () => {});
  expect((await database.db.prepare('SELECT COUNT(*) AS count FROM invocations').first<{ count: number }>())?.count).toBe(1);
  expect((await database.db.prepare('SELECT COUNT(*) AS count FROM spend').first<{ count: number }>())?.count).toBe(2);
});
it('rejects oversized and malformed payloads and fails closed without a webhook secret', async () => {
  const store = new Store(database.db, cfg);
  expect((await webhook(signed('{'), cfg, store, secret, async () => {})).status).toBe(400);
  expect((await webhook(signed('a'.repeat(1_000_001)), cfg, store, secret, async () => {})).status).toBe(413);
  expect((await webhook(signed(), cfg, store, '', async () => {})).status).toBe(503);
});
it('preserves native Jev request and response formats through Cloudflare Unified Billing', async () => {
  const request = jevRequest(validatePrepared(prepared, context()), context(), cfg);
  const fetcher = vi.fn<Fetch>(async (url, init) => {
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${cfg.gatewayAccount}/ai/run`);
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'typesafe/jev', input: { state: request.state, questions: request.questions } });
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer cloudflare-token');
    expect(headers.get('cf-aig-gateway-id')).toBe('ask-jev'); expect(headers.get('cf-aig-authorization')).toBeNull();
    expect(headers.get('x-goog-api-key')).toBeNull(); expect(headers.get('cf-aig-max-attempts')).toBe('1');
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('messages');
    return Response.json(jev);
  });
  const models = new Models(cfg, restRunner(cfg, 'cloudflare-token', fetcher), fetcher);
  const response = await models.evaluate(request);
  expect(validateResult(response.value, request).answers.judgment.type).toBe('choice');
  expect(response.cost).toBe(56); // 53 microdollars plus the 5% credit-purchase fee.
});
it('requests Gemini structured output with no tools, grounding, or final-writing pass', async () => {
  const fetcher = vi.fn<Fetch>(async (url, init) => {
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${cfg.gatewayAccount}/ai/run`);
    const envelope = JSON.parse(String(init?.body));
    expect(envelope.model).toBe('google/gemini-2.5-flash-lite');
    const body = envelope.input;
    expect(body.generationConfig.responseMimeType).toBe('application/json'); expect(body.generationConfig.responseJsonSchema).toHaveProperty('properties.questions');
    expect(body.tools).toBeUndefined(); const input = JSON.parse(body.contents[0].parts.at(-1).text);
    expect(input.invocation).toEqual(context().posts.at(-1));
    expect(input.botHandle).toBe(cfg.botHandle);
    expect(input).not.toHaveProperty('explicitQuestion');
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBeNull();
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(prepared) }] } }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 500 } });
  });
  const response = await new Models(cfg, restRunner(cfg, 'cloudflare-token', fetcher), fetcher).prepare(context(), false);
  expect(response.value).toEqual(prepared); expect(response.cost).toBe(420); expect(fetcher).toHaveBeenCalledTimes(1);
});
it('never fetches arbitrary links, redirects, or unvalidated image hosts', async () => {
  const input = context();
  input.posts[0].media = [{ key: 'evil', type: 'photo', url: 'https://pbs.twimg.com.attacker.test/media/image.jpg' }, { key: 'video', type: 'video', url: 'https://example.test/movie' }];
  const fetcher = vi.fn<Fetch>(async url => {
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${cfg.gatewayAccount}/ai/run`);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(prepared) }] } }] });
  });
  await new Models(cfg, restRunner(cfg, 'cloudflare-token', fetcher), fetcher).prepare(input, false);
  expect(fetcher).toHaveBeenCalledTimes(1); expect(input.limitations.join()).toContain('image not evaluated');
});
it('identifies the replied-to text separately from an older image for preparation and evaluation', async () => {
  const input: Context = { ...structuredClone(aiSlopContext), posts: aiSlopContext.posts.map(post => postSchema.parse(post)) };
  const run = vi.fn(async (_model: string, body: unknown) => {
    const payload = JSON.parse(JSON.stringify(body));
    const evidence = JSON.parse(payload.contents[0].parts.at(-1).text);
    expect(evidence.replyTarget.id).toBe('8001');
    expect(evidence.replyTarget.media).toEqual([]);
    expect(evidence.invocation.text).toBe('@ExampleBot is this ai slop');
    expect(JSON.parse(payload.contents[0].parts[0].text).context.posts[0].media).toHaveLength(1);
    return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(prepared) }] } }] };
  });
  const imageFetch: Fetch = async () => new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } });
  await new Models(cfg, run, imageFetch).prepare(input, false);
  const state = JSON.parse(jevRequest(validatePrepared(prepared, input), input, cfg).state);
  expect(state.replyTarget.id).toBe('8001');
  expect(state.conversation.map((post: { id: string }) => post.id)).toEqual(input.posts.map(post => post.id));
});
it('accepts Gemini display capitalization without changing question content or weakening validation', async () => {
  const fixture = structuredClone(prepared);
  const output = { ...fixture, questions: fixture.questions.map(question => ({ ...question, type: 'Choice' })) };
  const run = async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(output) }] } }] });
  const models = new Models(cfg, run);
  const result = await models.prepare(context(), false);
  expect(validatePrepared(result.value, context())).toEqual(prepared);
  output.questions[0].type = 'Freeform';
  await expect(models.prepare(context(), false)).rejects.toThrow();
  output.questions[0].type = 'Choice';
  output.questions[0].options[0].label = '@unsafe';
  await expect(models.prepare(context(), false)).rejects.toThrow();
});
it('sends validated provider images as inline evidence and associates descriptions with their attachment', async () => {
  const input = context(); input.posts[0].media = [{ key: 'image', type: 'photo', url: 'https://pbs.twimg.com/media/photo.jpg' }];
  const output = { ...prepared, imageDescriptions: [{ postId: '100', mediaKey: 'image', description: 'Screenshot of a chart.' }] };
  const fetcher: Fetch = async (url, init) => {
    if (url.startsWith('https://pbs.twimg.com/')) { expect(init?.redirect).toBe('manual'); return new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } }); }
    expect(JSON.parse(String(init?.body)).input.contents[0].parts.some((p: { inlineData?: unknown }) => p.inlineData)).toBe(true);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(output) }] } }] });
  };
  expect((await new Models(cfg, restRunner(cfg, 'cloudflare-token', fetcher), fetcher).prepare(input, false)).value).toEqual(output);
});
it('rejects invented image interpretations and incomplete Gemini responses', async () => {
  const fake = { ...prepared, imageDescriptions: [{ postId: '100', mediaKey: 'missing', description: 'invented image' }] };
  const fetcher: Fetch = async () => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(fake) }] } }] });
  await expect(new Models(cfg, restRunner(cfg, 'cloudflare-token', fetcher), fetcher).prepare(context(), false)).rejects.toMatchObject({ code: 'invented_media' });
  const blocked: Fetch = async () => Response.json({ candidates: [{ finishReason: 'SAFETY' }] });
  await expect(new Models(cfg, restRunner(cfg, 'cloudflare-token', blocked), blocked).prepare(context(), false)).rejects.toMatchObject({ code: 'preparation_incomplete' });
});
it('uses text only by default and never fetches or sends photos when interpretation is disabled', async () => {
  expect(config({}).interpretImages).toBe(false);
  const input: Context = { ...structuredClone(aiSlopContext), posts: aiSlopContext.posts.map(post => postSchema.parse(post)) };
  const fetcher = vi.fn<Fetch>(async () => { throw new Error('Text-only mode must not fetch images'); });
  const run = vi.fn(async (_model: string, body: unknown) => {
    const payload = JSON.parse(JSON.stringify(body));
    expect(payload.contents[0].parts.every((part: { inlineData?: unknown }) => !part.inlineData)).toBe(true);
    expect(JSON.parse(payload.contents[0].parts.at(-1).text).mediaLimitations).toContain('8002/synthetic-workshop: image not evaluated (text-only mode)');
    return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(prepared) }] } }] };
  });
  const response = await new Models({ ...cfg, interpretImages: false }, run, fetcher).prepare(input, false);
  expect(response.value.imageDescriptions).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});
it('rejects fabricated visual evidence in text-only mode', async () => {
  const input = context();
  input.posts[0].media = [{ key: 'image', type: 'photo', url: 'https://pbs.twimg.com/media/photo.jpg' }];
  const output = { ...prepared, imageDescriptions: [{ postId: '100', mediaKey: 'image', description: 'A made-up screenshot.' }] };
  const run = async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(output) }] } }] });
  await expect(new Models({ ...cfg, interpretImages: false }, run).prepare(input, false)).rejects.toMatchObject({ code: 'invented_media' });
});
it('looks up only the requested post and media without expanding other branches or paid user resources', async () => {
  const fetcher: Fetch = async url => {
    const parsed = new URL(url); expect(parsed.pathname).toBe('/2/tweets/104'); expect(parsed.searchParams.get('expansions')).toBe('attachments.media_keys');
    return Response.json({ data: activity.data.payload });
  };
  const response = await new XClient(cfg, 'read-token', 'user-token', fetcher).readPost('104');
  expect(response.value?.parentId).toBe('103'); expect(response.value?.mentions).toEqual(['900']);
});
it('posts one native X reply using a user token', async () => {
  const fetcher: Fetch = async (url, init) => {
    expect(url).toBe('https://api.x.com/2/tweets'); expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'Alice — 88% of options.', reply: { in_reply_to_tweet_id: '104' } });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer user-token');
    return Response.json({ data: { id: '777', text: 'Alice — 88% of options.' } });
  };
  expect((await new XClient(cfg, 'read-token', 'user-token', fetcher).postReply('104', 'Alice — 88% of options.')).value).toBe('777');
});
it('reconciles only exact text and parent matches by the bot', async () => {
  const fetcher: Fetch = async url => {
    expect(new URL(url).pathname).toBe('/2/users/900/tweets');
    return Response.json({ data: [{ ...activity.data.payload, id: '777', author_id: '900', text: 'Result', referenced_tweets: [{ type: 'replied_to', id: '104' }] }] });
  };
  const x = new XClient(cfg, 'r', 'u', fetcher);
  expect((await x.reconcileReply('104', 'Result', Date.now())).value).toBe('777');
  expect((await x.reconcileReply('103', 'Result', Date.now())).value).toBeNull();
});
it.each([429, 503, 529])('classifies HTTP %i as retryable and honors Retry-After', async status => {
  await expect(requestJson(async () => new Response('', { status, headers: { 'retry-after': '30' } }), 'https://provider.test', {})).rejects.toMatchObject({ retryable: true, retryAfter: 30 });
});
it('rejects redirects without forwarding a credential-bearing request', async () => {
  const fetcher = vi.fn<Fetch>(async (_url, init) => {
    expect(init?.redirect).toBe('manual');
    return new Response(null, { status: 302, headers: { location: 'https://other.example/' } });
  });
  await expect(requestJson(fetcher, 'https://api.x.com/2/users/me', { headers: { authorization: 'Bearer fixture' } })).rejects.toMatchObject({ code: 'http_302', retryable: false });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('treats write timeouts, server errors and malformed success as ambiguous', async () => {
  await expect(requestJson(async () => { throw new Error('timeout'); }, 'https://provider.test', {}, true)).rejects.toMatchObject({ ambiguous: true });
  await expect(requestJson(async () => new Response('', { status: 503 }), 'https://provider.test', {}, true)).rejects.toMatchObject({ ambiguous: true });
  await expect(requestJson(async () => new Response('not json'), 'https://provider.test', {}, true)).rejects.toMatchObject({ ambiguous: true });
  await expect(new XClient(cfg, 'r', 'u', async () => Response.json({})).postReply('104', 'text')).rejects.toMatchObject({ ambiguous: true });
});
it('requires credentials and explicit live-posting configuration', () => {
  expect(() => providers(cfg, {}).checkCredentials()).toThrow('credentials');
  expect(() => config({ POSTING_ENABLED: 'true' })).toThrow('approval');
  expect(config({}).posting).toBe(false); expect(config({}).processing).toBe(false);
});
it('authenticates deployed inference with the Worker binding and no model secrets', async () => {
  const run = vi.fn<ModelBinding['run']>().mockResolvedValue(jev);
  const value = await bindingRunner(cfg, { run })('typesafe/jev', { state: 'Evidence', questions: {} });
  expect(value).toEqual(jev);
  expect(run).toHaveBeenCalledWith('typesafe/jev', { state: 'Evidence', questions: {} }, expect.objectContaining({
    gateway: { id: 'ask-jev', skipCache: true, collectLog: false },
    extraHeaders: { 'cf-aig-max-attempts': '1' }, signal: expect.any(AbortSignal),
  }));
  // The full binding is not needed to exercise credential eligibility.
  const api = providers(cfg, { AI: { run }, X_READ_TOKEN: 'read-token' });
  expect(() => api.checkCredentials()).not.toThrow();
  expect(() => providers(cfg, { X_READ_TOKEN: 'read-token' }).checkCredentials()).toThrow('credentials');
});
it('unwraps a successful Cloudflare envelope and rejects failed envelopes without provider fallback', async () => {
  const fetcher = vi.fn<Fetch>().mockResolvedValueOnce(Response.json({ success: true, result: jev }))
    .mockResolvedValueOnce(Response.json({ success: false, errors: [{ code: 10000 }] }));
  const run = restRunner(cfg, 'cloudflare-token', fetcher);
  expect(await run('typesafe/jev', {})).toEqual(jev);
  await expect(run('typesafe/jev', {})).rejects.toMatchObject({ code: 'gateway_response' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(restRunner(cfg, '', fetcher)('typesafe/jev', {})).rejects.toMatchObject({ code: 'credentials' });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('unwraps the recorded Cloudflare Jev Completed job and preserves its model version and billed usage', async () => {
  const request = { model: cfg.jevModel, state: 'fixture', questions: {} };
  const result = await new Models(cfg, async () => cloudflareJev).evaluate(request);
  expect(result.value).toEqual(cloudflareJev.result);
  expect(result.cost).toBe(38); // 843 tokens, rounded up, plus credit-purchase fee.
  await expect(new Models(cfg, async () => ({ state: 'Running', result: null })).evaluate(request))
    .rejects.toMatchObject({ code: 'evaluation_incomplete' });
});
