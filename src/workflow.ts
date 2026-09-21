import type { Config } from './config';
import { bytes, fitsJev, formatResult, hasUrl, jevRequest, validatePrepared, validateResult } from './contracts';
import { Fault, notices, type Checkpoint, type Invocation } from './domain';
import type { Metered, Providers } from './providers/types';
import { Store } from './store';

export function eligible(event: Invocation, cfg: Config) {
  return event.post.authorId !== cfg.botId && (cfg.publicAccess || cfg.allowedUsers.includes(event.post.authorId)) &&
    event.post.mentions.includes(cfg.botId);
}
export async function processInvocation(id: string, store: Store, providers: Providers, cfg: Config) {
  if (!cfg.processing) return;
  const record = await store.claim(id);
  if (!record) return;
  const cp: Checkpoint = JSON.parse(record.checkpoint_json);
  const event: Invocation = JSON.parse(record.event_json);
  const paid = async <T>(stage: string, estimate: number, operation: () => Promise<Metered<T>>): Promise<T> => {
    await store.save(record, cp); // renew lease before a bounded external request
    const reservation = await store.reserve(record, stage, Math.ceil(estimate + (stage === 'x-read' ? 0 : cfg.rates.infrastructurePerStage)));
    const result = await operation();
    // Unknown outcomes retain the estimate; successful attempts use observed
    // tokens/resources. No assumed refund for failed/ambiguous requests.
    await store.reconcile(reservation, Math.ceil(result.cost + (stage === 'x-read' ? 0 : cfg.rates.infrastructurePerStage)));
    return result.value;
  };
  try {
    if (!record.eligible || !eligible(event, cfg)) { await store.save(record, cp, { status: record.status === 'posting' ? 'uncertain' : 'ignored', failure: 'ineligible' }); return; }
    if (record.status === 'posting') {
      await reconcile();
      return;
    }
    providers.checkCredentials();
    if (record.reply_text) { await deliver(record.reply_text); return; }
    if (!cp.context) {
      const invocation = await paid('x-read', cfg.rates.xRead, () => providers.readPost(id));
      if (!invocation || invocation.id !== id || invocation.authorId !== event.post.authorId) throw new Fault('unavailable');
      // Eligibility must still hold for the canonical lookup (including edits).
      if (!eligible({ ...event, post: invocation }, cfg)) { await store.save(record, cp, { status: 'ignored' }); return; }
      cp.context = { posts: [invocation], complete: false, missing: [], limitations: [] };
      if (bytes(cp.context) > cfg.maxContextBytes) throw new Fault('too_large');
      await store.save(record, cp, { progressed: true });
    }
    const context = cp.context;
    const sliceStart = store.now();
    let fetchedThisSlice = 0;
    while (!context.complete && !context.missing.length) {
      const oldest = context.posts[0];
      const parentId = oldest.parentId;
      if (!parentId) { context.complete = true; break; }
      if (context.posts.some(p => p.id === parentId)) { context.missing.push(parentId); break; }
      const parent = await paid('x-read', cfg.rates.xRead, () => providers.readPost(parentId));
      if (!parent || parent.id !== parentId || Date.parse(parent.createdAt) > Date.parse(oldest.createdAt)) { context.missing.push(parentId); break; }
      context.posts.unshift(parent);
      if (bytes(context) > cfg.maxContextBytes) throw new Fault('too_large');
      await store.save(record, cp, { progressed: true });
      if (++fetchedThisSlice >= 25 || store.now() - sliceStart > 45000) { await store.save(record, cp, { status: 'retry', progressed: true }); return; }
    }
    context.limitations = [...new Set([...context.limitations, ...context.posts.flatMap(p => p.media.filter(m => m.type !== 'photo').map(m => `${p.id}/${m.key}: ${m.type} not evaluated`))])];
    await store.save(record, cp);
    if (!cp.prepared) {
      const raw = await paid('prepare', providers.preparationEstimate(context), () => providers.prepare(context, false));
      cp.prepared = validatePrepared(raw, context);
      await store.save(record, cp, { progressed: true });
    }
    if (!cp.prepared.evaluable) throw new Fault('insufficient');
    let request = jevRequest(cp.prepared, context, cfg);
    if (!fitsJev(request, cfg)) {
      if (cp.condensedAttempted) throw new Fault('too_large');
      const raw = await paid('condense', providers.preparationEstimate(context), () => providers.prepare(context, true));
      cp.prepared = validatePrepared(raw, context);
      cp.condensedAttempted = true;
      if (!cp.prepared.evaluable) throw new Fault('insufficient');
      if (!cp.prepared.condensed) throw new Fault('too_large');
      request = jevRequest(cp.prepared, context, cfg);
      await store.save(record, cp, { progressed: true });
      if (!fitsJev(request, cfg)) throw new Fault('too_large');
    }
    for (const p of context.posts) for (const m of p.media) {
      if (m.type === 'photo' && !cp.prepared.imageDescriptions.some(d => d.postId === p.id && d.mediaKey === m.key)) context.limitations.push(`${p.id}/${m.key}: image not interpreted`);
    }
    context.limitations = [...new Set(context.limitations)];
    // Rebuild after media limitations are known so Jev sees the same caveats.
    request = jevRequest(cp.prepared, context, cfg);
    if (!fitsJev(request, cfg)) throw new Fault('too_large');
    if (!cp.result) {
      const raw = await paid('evaluate', providers.evaluationEstimate(request), () => providers.evaluate(request));
      cp.result = validateResult(raw, request);
      await store.save(record, cp, { progressed: true });
    }
    await deliver(formatResult(cp.prepared, cp.result, context));
  } catch (error) {
    if (error instanceof Fault && error.code === 'lease_lost') return;
    if (record.status === 'posting') {
      // Once intent is durable, every unknown failure requires reconciliation.
      await store.save(record, cp, { status: 'posting', failure: 'write_uncertain', delay: 60000 });
      return;
    }
    const fault = error instanceof Fault ? error : new Fault('invalid');
    await store.save(record, cp, { failure: fault.code, incrementFailures: true });
    if (fault.retryable && record.attempts < cfg.maxAttempts) {
      await store.save(record, cp, { status: 'retry', failure: fault.code, delay: Math.max(fault.retryAfter * 1000, 2000 * 2 ** record.attempts) });
      return;
    }
    const code = fault.code;
    const notice = code in notices ? notices[code as keyof typeof notices] : fault.retryable ? notices.failed : notices.invalid;
    cp.notice = notice;
    await store.save(record, cp, { failure: code });
    if (code === 'credentials') { await store.save(record, cp, { status: 'failed', failure: code }); return; }
    try { await deliver(notice); }
    catch (deliveryError) {
      if (deliveryError instanceof Fault && deliveryError.code === 'lease_lost') return;
      const latest = await store.get(id);
      await store.save(record, cp, { status: latest?.status === 'posting' ? 'posting' : 'failed', failure: 'notice_delivery_failed', delay: 60000 });
    }
  }

  async function deliver(text: string) {
    if (!cfg.posting) { await store.save(record!, cp, { status: 'preview', replyText: text }); return; }
    const price = hasUrl(text) ? cfg.rates.xWriteUrl : cfg.rates.xWrite;
    const reservation = await store.reserve(record!, 'x-write', price + cfg.rates.infrastructurePerStage);
    cp.postingAt = store.now();
    await store.save(record!, cp, { status: 'posting', replyText: text });
    try {
      const result = await providers.postReply(id, text);
      await store.reconcile(reservation, result.cost + cfg.rates.infrastructurePerStage);
      await store.save(record!, cp, { status: 'replied', replyId: result.value });
    } catch (error) {
      if (error instanceof Fault && !error.ambiguous) {
        // A definite rejection (e.g. 429) is safe to retry; a 5xx, timeout, or
        // unreadable success is not. Never replace a rejected reply with a notice.
        delete cp.postingAt;
        await store.save(record!, cp, { status: error.retryable && record!.attempts + 1 < cfg.maxAttempts ? 'retry' : 'failed', failure: error.code, incrementFailures: true, delay: Math.max(error.retryAfter * 1000, 4000 * 2 ** record!.attempts) });
        return;
      }
      throw error;
    }
  }
  async function reconcile() {
    if (!record!.reply_text || !cp.postingAt) { await store.save(record!, cp, { status: 'uncertain', failure: 'missing_write_intent' }); return; }
    try {
      providers.checkCredentials('reconcile');
      const found = await paid('reconcile', providers.reconciliationEstimate(), () => providers.reconcileReply(id, record!.reply_text!, cp.postingAt!));
      await store.save(record!, cp, found ? { status: 'replied', replyId: found } : { status: 'uncertain', failure: 'write_not_confirmed' });
    } catch (error) {
      if (error instanceof Fault && error.code === 'lease_lost') throw error;
      await store.save(record!, cp, { status: 'uncertain', failure: 'reconciliation_failed' });
    }
  }
}
