import type { Config } from './config';
import { Fault, type Checkpoint, type Invocation, type RecordState, type Status } from './domain';

export class Store {
  constructor(public db: Pick<D1Database, 'prepare' | 'batch'>, private cfg: Config, public now: () => number = Date.now) {}
  async month() {
    const month = new Date(this.now()).toISOString().slice(0, 7);
    await this.db.prepare('INSERT INTO months(month,ceiling,hosting) VALUES(?,?,?) ON CONFLICT(month) DO UPDATE SET ceiling=MIN(ceiling,excluded.ceiling), hosting=MAX(hosting,excluded.hosting)').bind(month, this.cfg.monthly, this.cfg.hosting).run();
    return month;
  }
  async accept(event: Invocation, eligible: boolean) {
    const now = this.now();
    await this.db.prepare('INSERT OR IGNORE INTO invocations(id,requester,eligible,status,event_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .bind(event.post.id, event.post.authorId, Number(eligible), eligible ? 'queued' : 'ignored', JSON.stringify(event), now, now).run();
    return this.get(event.post.id);
  }
  // Ingress has already been billed outside our control. Record every delivery,
  // including duplicate/ignored events, rather than assuming provider deduplication.
  async ingress(invocation: string | null) {
    const month = await this.month();
    await this.db.prepare('INSERT INTO spend(id,month,invocation,stage,reserved,actual,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), month, invocation, 'x-event', this.cfg.rates.xEvent, this.cfg.rates.xEvent, this.now()).run();
  }
  async get(id: string) { return this.db.prepare('SELECT * FROM invocations WHERE id=?').bind(id).first<RecordState>(); }
  async claim(id: string) {
    const now = this.now();
    return this.db.prepare(`UPDATE invocations SET lease_token=?, lease_until=?, updated_at=?,
      status=CASE WHEN status='posting' THEN 'posting' ELSE 'processing' END
      WHERE id=? AND status IN ('queued','retry','processing','posting') AND lease_until<=? AND next_attempt<=?
      RETURNING *`).bind(crypto.randomUUID(), now + this.cfg.leaseMs, now, id, now, now).first<RecordState>();
  }
  async save(record: RecordState, checkpoint: Checkpoint, fields: { status?: Status; replyText?: string; replyId?: string; failure?: string; delay?: number; progressed?: boolean; incrementFailures?: boolean } = {}) {
    const status = fields.status ?? record.status;
    const released = !['processing', 'posting'].includes(status);
    const clearFailure = fields.progressed || (['replied', 'preview'].includes(status) && !checkpoint.notice);
    const result = await this.db.prepare(`UPDATE invocations SET checkpoint_json=?, status=?, reply_text=COALESCE(?,reply_text),
      reply_id=COALESCE(?,reply_id),failure=CASE WHEN ? THEN NULL ELSE COALESCE(?,failure) END,next_attempt=?,lease_until=?,updated_at=?,attempts=CASE WHEN ? THEN 0 ELSE attempts+? END
      WHERE id=? AND lease_token=? AND lease_until>?`)
      .bind(JSON.stringify(checkpoint), status, fields.replyText ?? null, fields.replyId ?? null, Number(clearFailure ?? false), fields.failure ?? null,
        this.now() + (fields.delay ?? 0), released ? 0 : this.now() + this.cfg.leaseMs, this.now(), Number(fields.progressed ?? false), Number(fields.incrementFailures ?? false), record.id, record.lease_token, this.now()).run();
    if (!result.meta.changes) throw new Fault('lease_lost');
    record.status = status;
    if (fields.progressed) record.attempts = 0;
    else if (fields.incrementFailures) record.attempts++;
    record.checkpoint_json = JSON.stringify(checkpoint);
    if (fields.replyText !== undefined) record.reply_text = fields.replyText;
  }
  async reserve(record: RecordState, stage: string, amount: number) {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Fault('invalid_cost');
    const month = await this.month(), id = crypto.randomUUID();
    // This single INSERT ... SELECT is atomic in D1's SQLite writer. Concurrent
    // requests cannot both observe and spend the same remaining balance.
    const result = await this.db.prepare(`INSERT INTO spend(id,month,invocation,stage,reserved,created_at)
      SELECT ?,?,?,?,?,? WHERE
      EXISTS(SELECT 1 FROM invocations WHERE id=? AND lease_token=? AND lease_until>?) AND
      (SELECT hosting + COALESCE((SELECT SUM(COALESCE(actual,reserved)) FROM spend WHERE month=?),0) + ? <= ceiling FROM months WHERE month=?)
      AND (? != 'x-read' OR COALESCE((SELECT SUM(COALESCE(actual,reserved)) FROM spend WHERE invocation=? AND stage='x-read'),0)+?<=?)`)
      .bind(id, month, record.id, stage, amount, this.now(), record.id, record.lease_token, this.now(), month, amount, month, stage, record.id, amount, this.cfg.contextBudget).run();
    if (!result.meta.changes) {
      const current = await this.get(record.id);
      if (current?.lease_token !== record.lease_token || current.lease_until <= this.now()) throw new Fault('lease_lost');
      const row = await this.db.prepare("SELECT COALESCE(SUM(COALESCE(actual,reserved)),0) AS total FROM spend WHERE invocation=? AND stage='x-read'").bind(record.id).first<{ total: number }>();
      throw new Fault(stage === 'x-read' && (row?.total ?? 0) + amount > this.cfg.contextBudget ? 'context_budget' : 'budget');
    }
    return id;
  }
  async reconcile(id: string, actual: number) {
    if (!Number.isSafeInteger(actual) || actual < 0) throw new Fault('invalid_cost');
    await this.db.prepare('UPDATE spend SET actual=? WHERE id=? AND actual IS NULL').bind(actual, id).run();
  }
  async due() {
    return (await this.db.prepare(`SELECT id FROM invocations WHERE status IN ('queued','retry','processing','posting') AND lease_until<=? AND next_attempt<=? ORDER BY updated_at LIMIT 100`).bind(this.now(), this.now()).all<{ id: string }>()).results;
  }
}
