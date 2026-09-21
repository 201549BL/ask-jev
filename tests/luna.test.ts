import { expect, it, vi } from 'vitest';
import { config } from '../src/config';
import { Models } from '../src/providers/models';
import { restRunner } from '../src/providers/gateway';
import { type Context, postSchema } from '../src/domain';
import type { Fetch } from '../src/providers/http';
import prepared from './fixtures/prepared.json';
import conversation from './fixtures/ai-slop-context.json';

const cfg = config({ GATEWAY_ACCOUNT_ID: 'test-account', PREPARATION_MODEL: 'openai/gpt-5.6-luna' });
const context = (): Context => ({ ...structuredClone(conversation), posts: conversation.posts.map(post => postSchema.parse(post)) });
function response(value: unknown = prepared) {
  return { status: 'completed', error: null, output: [
    { type: 'reasoning', summary: [] },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] },
  ], usage: { input_tokens: 1700, output_tokens: 300, output_tokens_details: { reasoning_tokens: 200 } } };
}

it('uses Luna native Responses with strict output, text-only evidence, no tools, and no response storage', async () => {
  expect(cfg.preparationModel).toBe('openai/gpt-5.6-luna');
  const fetcher = vi.fn<Fetch>(async (url, init) => {
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/test-account/ai/run');
    const envelope = JSON.parse(String(init?.body));
    expect(envelope.model).toBe('openai/gpt-5.6-luna');
    const input = envelope.input;
    expect(input).toMatchObject({ store: false, reasoning: { effort: 'none' }, max_output_tokens: 8192, text: { format: { type: 'json_schema', strict: true } } });
    expect(input).not.toHaveProperty('tools');
    expect(input).not.toHaveProperty('generationConfig');
    expect(input.input[0].content.every((part: { type: string }) => part.type === 'input_text')).toBe(true);
    expect(JSON.parse(input.input[0].content.at(-1).text).replyTarget.id).toBe('8001');
    const schema = input.text.format.schema;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.questions.items.anyOf).toHaveLength(3);
    expect(JSON.stringify(schema)).not.toContain('oneOf');
    expect(new Headers(init?.headers).get('cf-aig-gateway-id')).toBe('ask-jev');
    return Response.json({ success: true, result: response() });
  });
  const output = await new Models(cfg, restRunner(cfg, 'test-token', fetcher), fetcher).prepare(context(), false);
  expect(output.value).toEqual(prepared);
  expect(output.cost).toBe(735); // $0.20/M input + $1.20/M output + 5%; reasoning already included.
  expect(fetcher).toHaveBeenCalledTimes(1); // No image fetch despite ancestor attachment.
});

const ratingQuestion = {
  id: 'feasibility', label: 'Feasibility', type: 'score', instructions: 'Rate delivery feasibility.',
  levels: [
    'Cannot be delivered within the stated constraints',
    'Major obstacles require substantial changes to deliver',
    'Delivery requires substantial effort with little margin',
    'Minor obstacles remain with adequate delivery margin',
    'Straightforward delivery with ample available capacity',
  ],
};
it('constrains new score preparation to five descriptive levels in native structured output', async () => {
  const value = { ...prepared, questions: [ratingQuestion] };
  const run = vi.fn(async (_model: string, input: Record<string, unknown>) => {
    const payload = JSON.parse(JSON.stringify(input));
    const score = payload.text.format.schema.properties.questions.items.anyOf.find((q: { properties: { type: { const: string } } }) => q.properties.type.const === 'score');
    expect(score.properties.levels).toMatchObject({ minItems: 5, maxItems: 5 });
    return response(value);
  });
  expect((await new Models(cfg, run).prepare(context(), false)).value.questions).toEqual([ratingQuestion]);
});
it.each([3, 6])('rejects a new model-authored rubric with %i levels', async count => {
  const levels = Array.from({ length: count }, (_, i) => `Distinct situation ${i}`);
  const value = { ...prepared, questions: [{ ...ratingQuestion, levels }] };
  await expect(new Models(cfg, async () => response(value)).prepare(context(), false)).rejects.toThrow();
});

it.each(['incomplete', 'refusal', 'empty', 'malformed', 'invalid-label', 'invented-image'] as const)('rejects Luna %s output before evaluation', async kind => {
  const raw = response();
  if (kind === 'incomplete') raw.status = 'incomplete';
  if (kind === 'empty') raw.output = [];
  if (kind === 'refusal') raw.output = [{ type: 'message', content: [{ type: 'refusal', text: 'No' }] }];
  if (kind === 'malformed') raw.output = [{ type: 'message', content: [{ type: 'output_text', text: '{' }] }];
  if (kind === 'invalid-label' || kind === 'invented-image') {
    const value = kind === 'invalid-label'
      ? { ...prepared, questions: [{ ...prepared.questions[0], label: '@unsafe' }] }
      : { ...prepared, imageDescriptions: [{ postId: '8002', mediaKey: 'synthetic-workshop', description: 'Unseen image' }] };
    raw.output = response(value).output;
  }
  await expect(new Models(cfg, async () => raw).prepare(context(), false)).rejects.toThrow();
});

it('reserves the selected model’s higher prices and retains the estimate when usage is absent', async () => {
  const luna = new Models(cfg, async () => ({ ...response(), usage: undefined }));
  const gemini = new Models({ ...cfg, preparationModel: 'google/gemini-2.5-flash-lite' }, async () => ({}));
  expect(luna.preparationEstimate(context())).toBeGreaterThan(gemini.preparationEstimate(context()));
  const input = context();
  const actual = await luna.prepare(input, false);
  expect(actual.cost).toBe(luna.preparationEstimate(input));
  expect(actual.cost).toBeGreaterThan(735);
});

it.each([
  { input: 1700, cached: 500, writes: 1000, expected: 693 },
  { input: 273000, cached: 0, writes: 273000, expected: 143892 },
])('accounts for Luna cache reads, writes and long-context prices: $input input tokens', async ({ input, cached, writes, expected }) => {
  const raw = { ...response(), usage: { input_tokens: input, output_tokens: 300, input_tokens_details: { cached_tokens: cached, cache_write_tokens: writes } } };
  const actual = await new Models(cfg, async () => raw).prepare(context(), false);
  expect(actual.cost).toBe(expected);
});

it('rejects unsupported preparation models and image-enabled Luna before any provider request', async () => {
  expect(() => config({ PREPARATION_MODEL: 'unknown/model' })).toThrow();
  const run = vi.fn(async () => response());
  await expect(new Models({ ...cfg, interpretImages: true }, run).prepare(context(), false)).rejects.toMatchObject({ code: 'preparation_configuration' });
  expect(run).not.toHaveBeenCalled();
});
