import conversation from '../tests/fixtures/conversation.json';
import prepared from '../tests/fixtures/prepared.json';
import result from '../tests/fixtures/jev-choice.json';
import { config, type Config } from '../src/config';
import { postSchema, type Context, type Invocation, type JevRequest, type Post } from '../src/domain';
import type { Providers } from '../src/providers/types';

export function fixtureConfig(): Config {
  return config({ BOT_ID: '900', BOT_HANDLE: 'AskJev', TEST_USER_IDS: '30', PROCESSING_ENABLED: 'true', IMAGE_INTERPRETATION_ENABLED: 'true', PREPARATION_MODEL: 'google/gemini-2.5-flash-lite' });
}
export class Fixtures implements Providers {
  posts = new Map<string, Post>(conversation.posts.map(p => { const post = postSchema.parse(p); return [post.id, post]; }));
  prepared: unknown = structuredClone(prepared);
  result: unknown = structuredClone(result);
  reads: string[] = [];
  preparations: { context: Context; condense: boolean }[] = [];
  evaluations: JevRequest[] = [];
  replies: { parentId: string; text: string }[] = [];
  reconciliation: string | null = null;
  constructor(public cfg = fixtureConfig()) {}
  event(): Invocation { return { post: this.posts.get(conversation.invocationId)!, eventId: 'fixture-event', trigger: 'mention' }; }
  checkCredentials(_stage?: 'processing' | 'reconcile') {}
  async readPost(id: string) { this.reads.push(id); return { value: structuredClone(this.posts.get(id) ?? null), cost: this.cfg.rates.xRead }; }
  preparationEstimate(_context: Context) { return 5000; }
  async prepare(context: Context, condense: boolean) { this.preparations.push({ context: structuredClone(context), condense }); return { value: structuredClone(this.prepared), cost: 1000 }; }
  evaluationEstimate(_request: JevRequest) { return 1000; }
  async evaluate(request: JevRequest) { this.evaluations.push(structuredClone(request)); return { value: structuredClone(this.result), cost: 100 }; }
  async postReply(parentId: string, text: string) { this.replies.push({ parentId, text }); return { value: 'reply-9000', cost: this.cfg.rates.xWrite }; }
  reconciliationEstimate() { return 500000; }
  async reconcileReply() { return { value: this.reconciliation, cost: 5000 }; }
}
