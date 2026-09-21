import { Fault } from './domain';
import { XTokens, tokenCredentials } from './x-tokens';
import { config } from './config';
import { providers } from './providers';
import { Store } from './store';
import { webhook } from './webhook';
import { processInvocation } from './workflow';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ service: 'ask-jev', ok: true });
    if (url.pathname !== '/webhooks/x') return new Response('Not found', { status: 404 });
    try {
      const cfg = config(env);
      return await webhook(request, cfg, new Store(env.DB, cfg), env.X_CONSUMER_SECRET ?? '', async id => {
        // Acceptance is already durable in D1. Keep queue latency outside the
        // acknowledgement path; the sweep recovers a dropped or failed send.
        ctx.waitUntil(env.WORK.send({ id }).catch(() => {
          console.error(JSON.stringify({ event: 'enqueue_failed', invocation: id }));
        }));
      });
    } catch {
      console.error(JSON.stringify({ event: 'webhook_accept_failed' }));
      return new Response('Temporarily unavailable', { status: 503 });
    }
  },
  async queue(batch, env) {
    const cfg = config(env), store = new Store(env.DB, cfg), api = providers(cfg, env);
    for (const message of batch.messages) {
      const body = message.body;
      if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') { message.ack(); continue; }
      try {
        await processInvocation(body.id, store, api, cfg);
        const result = await store.get(body.id);
        console.log(JSON.stringify({ event: 'invocation_processed', invocation: body.id, status: result?.status, failure: result?.failure }));
        if (result?.status === 'retry' && result.attempts === 0 && result.next_attempt <= store.now()) {
          // A traversal checkpoint is continuation, not a failed delivery. Start
          // a fresh message so a long chain does not exhaust queue retries.
          await env.WORK.send({ id: body.id });
          message.ack();
        } else if (result && ['retry', 'posting', 'processing'].includes(result.status)) {
          message.retry({ delaySeconds: Math.min(43200, Math.max(1, Math.ceil((Math.max(result.next_attempt, result.lease_until) - store.now()) / 1000))) });
        } else message.ack();
      } catch {
        console.error(JSON.stringify({ event: 'processing_interrupted', invocation: body.id }));
        message.retry({ delaySeconds: 120 });
      }
    }
  },
  async scheduled(_event, env) {
    const cfg = config(env);
    const credentials = tokenCredentials(env);
    if (credentials) {
      try {
        await new XTokens(env.DB, cfg.botId, credentials).accessToken();
        console.log(JSON.stringify({ event: 'x_oauth_ready' }));
      } catch (error) {
        console.error(JSON.stringify({ event: 'x_oauth_unavailable', code: error instanceof Fault ? error.code : 'storage' }));
      }
    }
    if (!cfg.processing) return;
    const store = new Store(env.DB, cfg);
    for (const row of await store.due()) await env.WORK.send({ id: row.id });
  },
} satisfies ExportedHandler<Env>;
