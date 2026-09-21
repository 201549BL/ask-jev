import type { Context, JevRequest, Post } from '../domain';
export type Metered<T> = { value: T; cost: number };
export interface Providers {
  checkCredentials(stage?: 'processing' | 'reconcile'): void;
  readPost(id: string): Promise<Metered<Post | null>>;
  prepare(context: Context, condense: boolean): Promise<Metered<unknown>>;
  preparationEstimate(context: Context): number;
  evaluate(request: JevRequest): Promise<Metered<unknown>>;
  evaluationEstimate(request: JevRequest): number;
  postReply(parentId: string, text: string): Promise<Metered<string>>;
  reconcileReply(parentId: string, text: string, since: number): Promise<Metered<string | null>>;
  reconciliationEstimate(): number;
}
