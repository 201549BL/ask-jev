import { z } from 'zod';
import { Fault, postSchema, type Post } from '../domain';
import type { Config } from '../config';
import { hasUrl } from '../contracts';
import { requestJson, type Fetch } from './http';

export const xPostSchema = z.object({
  id: z.string(), author_id: z.string(), text: z.string(), created_at: z.string().datetime(),
  note_tweet: z.object({ text: z.string(), entities: z.object({ mentions: z.array(z.object({ id: z.string().optional(), username: z.string() })).optional() }).optional() }).optional(),
  in_reply_to_user_id: z.string().optional(), in_reply_to_tweet_id: z.string().optional(),
  referenced_tweets: z.array(z.object({ type: z.string(), id: z.string() })).optional(),
  entities: z.object({ mentions: z.array(z.object({ id: z.string().optional(), username: z.string() })).optional() }).optional(),
  attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
});
const includesSchema = z.object({
  media: z.array(z.object({ media_key: z.string(), type: z.string(), url: z.string().optional() })).optional(),
}).optional();
export function normalizePost(raw: unknown, includes: unknown, cfg: Config): Post {
  const p = xPostSchema.parse(raw), attachments = includesSchema.parse(includes);
  const parents = p.referenced_tweets?.filter(r => r.type === 'replied_to') ?? [];
  if (parents.length > 1 || (p.in_reply_to_tweet_id && parents[0] && parents[0].id !== p.in_reply_to_tweet_id)) throw new Fault('malformed_parent');
  return postSchema.parse({
    id: p.id, authorId: p.author_id, author: p.author_id, text: p.note_tweet?.text ?? p.text, createdAt: p.created_at,
    parentId: parents[0]?.id ?? p.in_reply_to_tweet_id, replyToUserId: p.in_reply_to_user_id,
    mentions: (p.note_tweet?.entities?.mentions ?? p.entities?.mentions ?? []).flatMap(m => m.id ? [m.id] : m.username.toLowerCase() === cfg.botHandle.toLowerCase() ? [cfg.botId] : []),
    media: (p.attachments?.media_keys ?? []).map(key => {
      const m = attachments?.media?.find(a => a.media_key === key);
      return { key, type: m && ['photo', 'video', 'animated_gif'].includes(m.type) ? m.type : 'unsupported', url: m?.url };
    }),
  });
}
const fields = 'author_id,created_at,referenced_tweets,in_reply_to_user_id,entities,attachments,note_tweet';
export class XClient {
  constructor(private cfg: Config, private readToken: string, private userToken: string | (() => Promise<string>), private fetcher: Fetch) {}
  async readPost(id: string) {
    const url = new URL(`https://api.x.com/2/tweets/${encodeURIComponent(id)}`);
    url.searchParams.set('tweet.fields', fields);
    // Avoid expanding authors or referenced posts: those are separately billed
    // resources and would also admit evidence outside the direct parent chain.
    url.searchParams.set('expansions', 'attachments.media_keys');
    url.searchParams.set('media.fields', 'type,url');
    try {
      const raw = z.object({ data: z.unknown().optional(), includes: z.unknown().optional(), errors: z.array(z.unknown()).optional() }).parse(await requestJson(this.fetcher, url.href, { headers: { authorization: `Bearer ${this.readToken}` } }));
      if (!raw.data) {
        if (raw.errors) return { value: null, cost: this.cfg.rates.xRead };
        throw new Fault('x_contract');
      }
      return { value: normalizePost(raw.data, raw.includes, this.cfg), cost: this.cfg.rates.xRead };
    } catch (error) {
      if (error instanceof Fault && ['http_404', 'http_403'].includes(error.code)) return { value: null, cost: this.cfg.rates.xRead };
      throw error;
    }
  }
  async postReply(id: string, text: string) {
    const raw = await requestJson(this.fetcher, 'https://api.x.com/2/tweets', { method: 'POST', headers: { authorization: `Bearer ${typeof this.userToken === 'string' ? this.userToken : await this.userToken()}`, 'content-type': 'application/json' }, body: JSON.stringify({ text, reply: { in_reply_to_tweet_id: id } }) }, true);
    const result = z.object({ data: z.object({ id: z.string().min(1) }) }).safeParse(raw);
    if (!result.success) throw new Fault('write_response', false, 0, true);
    return { value: result.data.data.id, cost: hasUrl(text) ? this.cfg.rates.xWriteUrl : this.cfg.rates.xWrite };
  }
  reconciliationEstimate() { return 100 * this.cfg.rates.xRead; }
  async reconcileReply(parentId: string, text: string, since: number) {
    const url = new URL(`https://api.x.com/2/users/${encodeURIComponent(this.cfg.botId)}/tweets`);
    url.searchParams.set('tweet.fields', fields);
    url.searchParams.set('start_time', new Date(since - 60000).toISOString());
    url.searchParams.set('max_results', '100');
    const raw = z.object({ data: z.array(xPostSchema).optional() }).parse(await requestJson(this.fetcher, url.href, { headers: { authorization: `Bearer ${typeof this.userToken === 'string' ? this.userToken : await this.userToken()}` } }));
    const posts = raw.data ?? [];
    const matches = posts.filter(p => p.author_id === this.cfg.botId && (p.note_tweet?.text ?? p.text) === text && p.referenced_tweets?.some(r => r.type === 'replied_to' && r.id === parentId));
    // Absence on this bounded page never proves absence on X. Leave uncertainty
    // for an operator; only a single exact match can confirm a write.
    return { value: matches.length === 1 ? matches[0].id : null, cost: posts.length * this.cfg.rates.xRead };
  }
}
