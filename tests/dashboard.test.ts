import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { listRequests, overview, requestDetail, type Query } from '../scripts/dashboard-data';
import { allowedRequest, dashboardHeaders } from '../scripts/dashboard-http';

let db: DatabaseSync;
let sqlRead: string[];
const query: Query = async (_source, sql, params = []) => {
  sqlRead.push(sql);
  expect(sql.startsWith('SELECT ')).toBe(true);
  return db.prepare(sql).all(...params);
};
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  sqlRead = [];
  for (const file of readdirSync(new URL('../migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  const insert = db.prepare('INSERT INTO invocations(id,requester,eligible,status,event_json,checkpoint_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)');
  for (let i = 0; i < 28; i++) insert.run(`request-${i}`, 'alice', 1, i === 0 ? 'failed' : 'preview', JSON.stringify({ post: { text: i === 0 ? "Does ' OR 1=1 -- work?" : `Question ${i}` } }), JSON.stringify({ result: { model: 'jev' } }), i, i);
  db.exec("INSERT INTO months VALUES ('2026-09',50000000,5000000),('2026-08',50000000,5000000)");
  db.exec("INSERT INTO spend VALUES ('one','2026-09','request-0','gemini',10000,2000,1),('two','2026-09','request-0','jev',30000,NULL,2),('old','2026-08','request-0','jev',90000,90000,0)");
  db.prepare("INSERT INTO x_oauth(bot_id,payload,expires_at,state,updated_at) VALUES ('bot',?,123,'ready',100)").run('SECRET-CIPHERTEXT-MUST-NEVER-LEAVE-SERVER');
});
afterEach(() => db.close());

describe('read-only dashboard data', () => {
  it('paginates deterministically and filters statuses independently of totals', async () => {
    const first = await listRequests(query, {});
    const second = await listRequests(query, { page: 1 });
    expect(first.total).toBe(28);
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0].id).toBe('request-27');
    expect(second.rows).toHaveLength(3);
    expect(new Set([...first.rows, ...second.rows].map(row => row.id)).size).toBe(28);
    const failed = await listRequests(query, { status: 'failed' });
    expect(failed.total).toBe(1);
    expect(failed.rows[0].id).toBe('request-0');
  });
  it('treats search input literally and never allows SQL injection or wildcard expansion', async () => {
    expect((await listRequests(query, { q: "' OR 1=1 --" })).total).toBe(1);
    expect((await listRequests(query, { q: '%' })).total).toBe(0);
    expect((await listRequests(query, { q: 'ALICE' })).total).toBe(28);
    expect(db.prepare('SELECT COUNT(*) AS count FROM invocations').get()?.count).toBe(28);
  });
  it('returns exact saved checkpoints and attached spending, with missing records explicit', async () => {
    const detail = await requestDetail(query, 'preview', 'request-0');
    expect(detail?.checkpoint).toEqual({ result: { model: 'jev' } });
    expect(detail?.spend).toHaveLength(3);
    expect(detail).not.toHaveProperty('event_json');
    expect(await requestDetail(query, 'production', 'missing')).toBeNull();
    await expect(requestDetail(query, 'production', "' OR 1=1")).rejects.toThrow();
  });
  it('preserves an unreadable checkpoint without failing the entire activity view', async () => {
    db.exec("UPDATE invocations SET event_json='broken',checkpoint_json='broken' WHERE id='request-0'");
    expect((await listRequests(query, { status: 'failed' })).rows[0].question).toBe('');
    const detail = await requestDetail(query, 'preview', 'request-0');
    expect(detail?.checkpoint).toBeNull();
    expect(detail?.event).toBeNull();
  });
  it('counts all requests but limits spending to the current UTC month, including pending costs once', async () => {
    const data = await overview(query, 'production', new Date('2026-10-01T00:30:00+02:00'));
    expect(data.month).toBe('2026-09');
    expect(data.ledger).toMatchObject({ committed: 5032000, pending: 30000 });
    expect(data.counts.reduce((sum, row) => sum + Number(row.count), 0)).toBe(28);
    expect(data.stages).toHaveLength(2);
    expect(data.oauth).toMatchObject({ state: 'ready' });
    expect(JSON.stringify(data)).not.toContain('SECRET');
    expect(sqlRead.every(sql => !/\bpayload\b|SELECT \*/.test(sql))).toBe(true);
  });
  it('does not query production authorization from the private preview source', async () => {
    const data = await overview(query, 'preview', new Date('2026-11-01'));
    expect(data.oauth).toBeNull();
    expect(data.ledger).toBeNull();
    expect(sqlRead.some(sql => sql.includes('x_oauth'))).toBe(false);
  });
  it('rejects unsupported sources and unbounded or invalid filters', async () => {
    for (const input of [{ source: 'elsewhere' }, { page: -1 }, { status: 'arbitrary' }, { q: 'x'.repeat(121) }]) {
      await expect(listRequests(query, input)).rejects.toThrow();
    }
  });
});

describe('local dashboard access boundary', () => {
  const origin = 'http://127.0.0.1:4317';
  it('allows direct local navigation and same-origin reads', () => {
    expect(allowedRequest({ headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'none' } }, origin)).toBe(true);
    expect(allowedRequest({ headers: { host: '127.0.0.1:4317', origin, 'sec-fetch-site': 'same-origin' } }, origin)).toBe(true);
  });
  it('rejects DNS rebinding hosts, foreign origins, and cross-site requests', () => {
    for (const headers of [
      { host: 'attacker.example:4317' },
      { host: '127.0.0.1:4317', origin: 'https://attacker.example' },
      { host: '127.0.0.1:4317', 'sec-fetch-site': 'cross-site' },
      { host: '127.0.0.1:4317', 'sec-fetch-site': 'same-site' },
    ]) expect(allowedRequest({ headers }, origin)).toBe(false);
    expect(dashboardHeaders['Cache-Control']).toBe('no-store');
    expect(dashboardHeaders['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(dashboardHeaders['Content-Security-Policy']).not.toContain('unsafe-inline');
  });
});
