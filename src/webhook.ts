import { z } from 'zod';
import { Buffer } from 'node:buffer';
import type { Config } from './config';
import type { Invocation } from './domain';
import { boundedBytes } from './providers/http';
import { normalizePost } from './providers/x';
import { Store } from './store';
import { eligible } from './workflow';

async function hmacKey(secret: string, usage: KeyUsage[]) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}
export async function challenge(token: string, secret: string) {
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret, ['sign']), new TextEncoder().encode(token));
  return `sha256=${Buffer.from(signature).toString('base64')}`;
}
export async function verifySignature(raw: Uint8Array, header: string | null, secret: string) {
  if (!header || !/^sha256=[A-Za-z0-9+/]{43}=$/.test(header)) return false;
  return crypto.subtle.verify('HMAC', await hmacKey(secret, ['verify']), Buffer.from(header.slice(7), 'base64'), Uint8Array.from(raw));
}
const activitySchema = z.object({ data: z.object({ event_uuid: z.string().min(1), filter: z.object({ user_id: z.string() }), event_type: z.string(), payload: z.unknown(), includes: z.unknown().optional() }) });
export function normalizeEvent(raw: unknown, cfg: Config): Invocation | null {
  const { data } = activitySchema.parse(raw);
  if (data.filter.user_id !== cfg.botId || !['post.mention.create', 'post.reply.create'].includes(data.event_type)) return null;
  return { eventId: data.event_uuid, trigger: data.event_type === 'post.mention.create' ? 'mention' : 'reply', post: normalizePost(data.payload, data.includes, cfg) };
}
export async function webhook(request: Request, cfg: Config, store: Store, secret: string, enqueue: (id: string) => Promise<unknown>) {
  if (!secret) return new Response('Webhook not configured', { status: 503 });
  if (request.method === 'GET') {
    const token = new URL(request.url).searchParams.get('crc_token');
    if (!token || token.length > 4096) return new Response('Invalid challenge', { status: 400 });
    return Response.json({ response_token: await challenge(token, secret) });
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  let body: Uint8Array;
  try { body = await boundedBytes(request, 1_000_000); } catch { return new Response('Payload too large', { status: 413 }); }
  if (!await verifySignature(body, request.headers.get('x-twitter-webhooks-signature'), secret)) return new Response('Invalid signature', { status: 401 });
  let event: Invocation | null;
  try { event = normalizeEvent(JSON.parse(new TextDecoder().decode(body)), cfg); } catch { return new Response('Invalid event', { status: 400 }); }
  if (!event) return new Response(null, { status: 200 });
  // D1 is the durable outbox. If queue send fails after commit, the scheduled
  // sweep recovers it. Never return success before this write has completed.
  await store.ingress(event.post.id);
  const record = await store.accept(event, eligible(event, cfg));
  if (record?.status === 'queued' && cfg.processing) {
    try { await enqueue(record.id); } catch { console.error(JSON.stringify({ event: 'enqueue_failed', invocation: record.id })); }
  }
  return new Response(null, { status: 200 });
}
