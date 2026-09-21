import { expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { Models } from '../src/providers/models';
import { restRunner } from '../src/providers/gateway';
import { postSchema, type Context } from '../src/domain';
import type { Fetch } from '../src/providers/http';
import prepared from './fixtures/prepared.json';
import conversation from './fixtures/ai-slop-context.json';

const cfg = config({ GATEWAY_ACCOUNT_ID: 'test-account', PREPARATION_MODEL: '@cf/zai-org/glm-4.7-flash' });
const context = (): Context => ({ ...structuredClone(conversation), posts: conversation.posts.map(post => postSchema.parse(post)) });
const response = () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(prepared) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } });

it('uses the GLM native endpoint with structured text-only output and accounts for usage', async () => {
  const fetcher = vi.fn<Fetch>(async (url, init) => {
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/zai-org/glm-4.7-flash');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ response_format: { type: 'json_schema', json_schema: { strict: true } }, chat_template_kwargs: { enable_thinking: false }, max_completion_tokens: 8192, stream: false, store: false });
    expect(body.messages).toHaveLength(2);
    expect(body).not.toHaveProperty('tools');
    expect(new Headers(init?.headers).get('cf-aig-collect-log')).toBe('false');
    return Response.json({ success: true, result: response() });
  });
  const actual = await new Models(cfg, restRunner(cfg, 'fixture-token', fetcher), fetcher).prepare(context(), false);
  expect(actual.value).toEqual(prepared);
  expect(actual.cost).toBe(149);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['length', 'content_filter', 'tool_calls'])('rejects incomplete GLM output: %s', async finish_reason => {
  const raw = response(); raw.choices[0].finish_reason = finish_reason;
  await expect(new Models(cfg, async () => raw).prepare(context(), false)).rejects.toThrow();
});
it('rejects malformed JSON and invented images', async () => {
  const raw = response(); raw.choices[0].message.content = '{';
  await expect(new Models(cfg, async () => raw).prepare(context(), false)).rejects.toThrow();
  raw.choices[0].message.content = JSON.stringify({ ...prepared, imageDescriptions: [{ postId: '8002', mediaKey: 'synthetic-workshop', description: 'Invented visual' }] });
  await expect(new Models(cfg, async () => raw).prepare(context(), false)).rejects.toMatchObject({ code: 'invented_media' });
});
it('retains the reservation when usage is absent', async () => {
  const model = new Models(cfg, async () => ({ ...response(), usage: undefined }));
  const input = context(); const actual = await model.prepare(input, false);
  expect(actual.cost).toBe(model.preparationEstimate(input));
});
it('rejects image mode and oversized context without calling the provider', async () => {
  const run = vi.fn(async () => response());
  await expect(new Models({ ...cfg, interpretImages: true }, run).prepare(context(), false)).rejects.toMatchObject({ code: 'preparation_configuration' });
  const input = context(); input.posts[0].text = 'a'.repeat(140000);
  await expect(new Models(cfg, run).prepare(input, false)).rejects.toMatchObject({ code: 'preparation_context_limit' });
  expect(run).not.toHaveBeenCalled();
});

it('rejects a type name substituted for the resolved question', async () => {
  const raw = response(); raw.choices[0].message.content = JSON.stringify({ ...prepared, question: 'choice' });
  await expect(new Models(cfg, async () => raw).prepare(context(), false)).rejects.toMatchObject({ code: 'preparation_question' });
});

it('uses the GLM 5.3 Flash route and its own rates', async () => {
  const newer = config({ GATEWAY_ACCOUNT_ID: 'test-account', PREPARATION_MODEL: '@cf/zai-org/glm-5.3-flash' });
  const fetcher = vi.fn<Fetch>(async (url) => {
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/zai-org/glm-5.3-flash');
    return Response.json({ success: true, result: response() });
  });
  const model = new Models(newer, restRunner(newer, 'fixture-token', fetcher));
  const actual = await model.prepare(context(), false);
  expect(actual.value).toEqual(prepared);
  expect(actual.cost).toBe(263);
  expect(model.preparationEstimate(context())).toBeGreaterThan(new Models(cfg, async () => response()).preparationEstimate(context()));
});
