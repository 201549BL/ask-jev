import { z } from 'zod';

export const postSchema = z.object({
  id: z.string().min(1), authorId: z.string().min(1), author: z.string().min(1),
  text: z.string(), createdAt: z.string().datetime(), parentId: z.string().optional(),
  replyToUserId: z.string().optional(), mentions: z.array(z.string()).default([]),
  media: z.array(z.object({ key: z.string(), type: z.enum(['photo', 'video', 'animated_gif', 'unsupported']), url: z.string().optional() })).default([]),
});
export type Post = z.infer<typeof postSchema>;
export type Invocation = { post: Post; eventId: string; trigger: 'mention' | 'reply' };
export type Context = { posts: Post[]; missing: string[]; limitations: string[]; complete: boolean };

const label = z.string().trim().min(1).max(48).refine(s => !/[\r\n@\u0000-\u001f]/u.test(s) && !/https?:|www\./i.test(s), 'Unsafe display label');
const description = z.string().trim().min(1).max(4000);
const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).refine(s => !['constructor', 'prototype'].includes(s));
const option = z.object({ id: identifier, label, description }).strict();
const base = { id: identifier, label, instructions: description };
export const questionSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('choice'), options: z.array(option).min(2).max(8) }).strict(),
  z.object({ ...base, type: z.literal('score'), levels: z.array(description).min(2).max(10) }).strict(),
  z.object({ ...base, type: z.literal('noul') }).strict(),
]);
export const preparedSchema = z.object({
  question: z.string().trim().min(1).max(16000).describe('Self-contained question interpreted from the invocation and its ancestors, preserving any explicit request.'),
  inferred: z.boolean().describe('True when a bare mention required inferring the question; false when clarifying an added question or request.'), evaluable: z.boolean().describe("True when the subject and a choice, score, or yes/no task can be identified, even with little or no supporting evidence. False only for an unidentified subject/candidates or an unsupported output format."),
  state: z.string().max(300000), condensed: z.boolean(),
  imageDescriptions: z.array(z.object({ postId: z.string(), mediaKey: z.string(), description }).strict()).max(8),
  questions: z.array(questionSchema).max(2),
}).strict();
export type Prepared = z.infer<typeof preparedSchema>;
export type Question = z.infer<typeof questionSchema>;
export type JevQuestion = { type: 'noul'; instructions: string } | { type: 'choice'; instructions: string; criteria: Record<string, string> } | { type: 'score'; instructions: string; criteria: string[] };
export type JevRequest = { model: string; state: string; questions: Record<string, JevQuestion> };
const probability = z.number().min(0).max(1);
export const answerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('noul'), noul: probability }),
  z.object({ type: z.literal('choice'), choice: z.string(), confidence: probability, probabilities: z.record(z.string(), probability) }),
  z.object({ type: z.literal('score'), score: z.number().nonnegative(), confidence: probability, probabilities: z.record(z.string(), probability), legend: z.record(z.string(), z.string()) }),
]);
export const resultSchema = z.object({ model: z.string().min(1), answers: z.record(z.string(), answerSchema), usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }) });
export type JevResult = z.infer<typeof resultSchema>;
export type Status = 'queued' | 'processing' | 'retry' | 'posting' | 'uncertain' | 'replied' | 'preview' | 'failed' | 'ignored';
export type Checkpoint = { context?: Context; prepared?: Prepared; result?: JevResult; condensedAttempted?: boolean; postingAt?: number; notice?: string };
export type RecordState = { id: string; requester: string; eligible: number; status: Status; event_json: string; checkpoint_json: string; reply_text: string | null; reply_id: string | null; failure: string | null; attempts: number; lease_token: string | null; lease_until: number; next_attempt: number; created_at: number; updated_at: number };
export class Fault extends Error {
  constructor(public code: string, public retryable = false, public retryAfter = 0, public ambiguous = false) { super(code); }
}
export const notices = {
  context_budget: 'This conversation exceeds my context retrieval allowance.',
  budget: 'My experiment budget is exhausted. Please try again next month.',
  unavailable: 'I couldn’t read enough of this conversation to evaluate it.',
  insufficient: 'Give me a question with something to judge or options to compare.',
  too_large: 'This conversation is too large to evaluate within my limits.',
  invalid: 'I couldn’t produce a supported result for this question.',
  failed: 'I couldn’t complete this evaluation after retrying. Please try again later.',
} as const;
