import { z } from 'zod';

export const sourceSchema = z.enum(['production', 'preview']);
export type Source = z.infer<typeof sourceSchema>;
export type Row = Record<string, unknown>;
export type Query = (source: Source, sql: string, params?: (string | number)[]) => Promise<Row[]>;
export const statuses = ['queued', 'processing', 'retry', 'posting', 'uncertain', 'replied', 'preview', 'failed', 'ignored'] as const;
const listSchema = z.object({
  source: sourceSchema.default('production'),
  status: z.enum(['all', ...statuses]).default('all'),
  q: z.string().max(120).default(''),
  page: z.coerce.number().int().min(0).max(10000).default(0),
});
const textSql = "CASE WHEN json_valid(event_json) THEN json_extract(event_json,'$.post.text') ELSE '' END";
const columns = `id,requester,status,eligible,attempts,reply_text,reply_id,failure,created_at,updated_at,next_attempt,lease_until`;
export function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value); } catch { return null; }
}

export async function listRequests(query: Query, input: object) {
  const { source, status, q, page } = listSchema.parse(input);
  const where = `(?='all' OR status=?) AND (?='' OR instr(lower(id || ' ' || requester || ' ' || COALESCE(${textSql},'')),lower(?))>0)`;
  const params = [status, status, q, q];
  const [rows, count] = await Promise.all([
    query(source, `SELECT ${columns},substr(${textSql},1,240) AS question FROM invocations WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET ?`, [...params, page * 25]),
    query(source, `SELECT COUNT(*) AS total FROM invocations WHERE ${where}`, params),
  ]);
  return { rows, total: Number(count[0]?.total ?? 0), page, pageSize: 25 };
}

export async function overview(query: Query, source: Source, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const [counts, ledger, stages, oauth] = await Promise.all([
    query(source, 'SELECT status,COUNT(*) AS count FROM invocations GROUP BY status'),
    query(source, 'SELECT month,ceiling,hosting,committed,pending FROM monthly_spend WHERE month=?', [month]),
    query(source, 'SELECT stage,SUM(COALESCE(actual,reserved)) AS committed,SUM(CASE WHEN actual IS NULL THEN reserved ELSE 0 END) AS pending,COUNT(*) AS attempts FROM spend WHERE month=? GROUP BY stage ORDER BY committed DESC', [month]),
    source === 'production' ? query(source, 'SELECT bot_id,state,version,expires_at,updated_at,retry_at,failures FROM x_oauth LIMIT 1') : Promise.resolve([]),
  ]);
  return { month, counts, ledger: ledger[0] ?? null, stages, oauth: oauth[0] ?? null, checkedAt: now.toISOString() };
}

export async function requestDetail(query: Query, source: Source, id: string) {
  z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).parse(id);
  const rows = await query(source, `SELECT ${columns},event_json,checkpoint_json FROM invocations WHERE id=? LIMIT 1`, [id]);
  if (!rows[0]) return null;
  const { event_json, checkpoint_json, ...record } = rows[0];
  const spend = await query(source, 'SELECT stage,reserved,actual,created_at FROM spend WHERE invocation=? ORDER BY created_at LIMIT 200', [id]);
  return { ...record, event: parseJson(event_json), checkpoint: parseJson(checkpoint_json), spend };
}
