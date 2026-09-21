import { z } from 'zod';

export const ratesSchema = z.object({
  xRead: z.number().int().positive().default(5000), xEvent: z.number().int().positive().default(5000),
  xWrite: z.number().int().positive().default(15000), xWriteUrl: z.number().int().positive().default(200000),
  geminiInputPerMillion: z.number().int().positive().default(100000),
  geminiOutputPerMillion: z.number().int().positive().default(400000),
  glm53InputPerMillion: z.number().int().positive().default(150000),
  glm53OutputPerMillion: z.number().int().positive().default(500000),
  glmInputPerMillion: z.number().int().positive().default(60500),
  glmOutputPerMillion: z.number().int().positive().default(400000),
  lunaInputPerMillion: z.number().int().positive().default(200000),
  lunaCachedInputPerMillion: z.number().int().positive().default(20000),
  lunaCacheWritePerMillion: z.number().int().positive().default(250000),
  lunaOutputPerMillion: z.number().int().positive().default(1200000),
  jevInputPerMillion: z.number().int().positive().default(42000),
  infrastructurePerStage: z.number().int().positive().default(100),
}).strict();
export type Config = {
  botId: string; botHandle: string; allowedUsers: string[]; publicAccess: boolean; processing: boolean; posting: boolean; interpretImages: boolean;
  monthly: number; contextBudget: number; hosting: number; rates: z.infer<typeof ratesSchema>;
  preparationModel: string; jevModel: string; gatewayAccount: string; gatewayId: string; modelFeeBps: number;
  maxAttempts: number; leaseMs: number; maxContextBytes: number; jevSingleLimit: number; jevTotalLimit: number;
};
export function config(input: object): Config {
  const env: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  const s = (key: string, fallback: string) => typeof env[key] === 'string' ? env[key] as string : fallback;
  const money = (key: string, fallback: string) => Math.round(z.coerce.number().nonnegative().max(100000).parse(s(key, fallback)) * 1e6);
  const segment = (key: string, fallback: string) => z.string().regex(/^[a-zA-Z0-9_-]+$/).parse(s(key, fallback));
  const posting = s('POSTING_ENABLED', 'false') === 'true';
  if (posting && s('X_AI_APPROVAL_CONFIRMED', 'false') !== 'true') throw new Error('X AI reply approval must be confirmed before posting');
  return {
    botId: s('BOT_ID', 'unconfigured'), botHandle: segment('BOT_HANDLE', 'AskJev'),
    allowedUsers: s('TEST_USER_IDS', '').split(',').map(x => x.trim()).filter(Boolean),
    publicAccess: s('PUBLIC_ACCESS_ENABLED', 'false') === 'true',
    processing: s('PROCESSING_ENABLED', 'false') === 'true', posting,
    interpretImages: s('IMAGE_INTERPRETATION_ENABLED', 'false') === 'true',
    monthly: money('MONTHLY_BUDGET_USD', '50'), contextBudget: money('CONTEXT_BUDGET_USD', '1'), hosting: money('HOSTING_ALLOWANCE_USD', '5'),
    rates: ratesSchema.parse(JSON.parse(s('RATES_JSON', '{}'))),
    preparationModel: z.enum(['@cf/zai-org/glm-5.3-flash', '@cf/zai-org/glm-4.7-flash', 'openai/gpt-5.6-luna', 'google/gemini-2.5-flash-lite']).parse(s('PREPARATION_MODEL', 'openai/gpt-5.6-luna')),
    jevModel: z.literal('typesafe/jev').parse(s('JEV_MODEL', 'typesafe/jev')),
    gatewayAccount: segment('GATEWAY_ACCOUNT_ID', 'unconfigured'), gatewayId: segment('GATEWAY_ID', 'ask-jev'),
    modelFeeBps: z.coerce.number().int().min(0).max(10000).parse(s('MODEL_FEE_BPS', '500')),
    maxAttempts: 3, leaseMs: 120000, maxContextBytes: 500000,
    jevSingleLimit: z.coerce.number().int().min(1024).max(1000000).parse(s('JEV_STATE_QUESTION_TOKENS', '32000')),
    jevTotalLimit: z.coerce.number().int().min(1024).max(1000000).parse(s('JEV_TOTAL_TOKENS', '32000')),
  };
}
export function tokenCost(tokens: number, perMillion: number) { return Math.ceil(tokens * perMillion / 1e6); }

// Allocate the Unified Billing credit-purchase fee to every model attempt.
export function modelCost(cost: number, cfg: Config) { return Math.ceil(cost * (10000 + cfg.modelFeeBps) / 10000); }
