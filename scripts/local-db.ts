import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

export async function localDatabase(persist: string | false = false) {
  // The newest published workerd trails the deployment compatibility date by
  // one day. This harness hosts D1 only; production uses wrangler.jsonc's date.
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch() { return new Response("test database"); } }', compatibilityDate: '2026-09-18', d1Databases: ['DB'], resourcePersistencePath: persist || undefined }));
  const db = await runtime.getD1Database('DB');
  const exists = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='invocations'").first();
  if (!exists) {
    const sql = await readFile(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
    await db.batch(sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  const authSql = await readFile(new URL('../migrations/0002_x_oauth.sql', import.meta.url), 'utf8');
  await db.prepare(authSql).run();
  return { db, dispose: () => runtime.dispose() };
}
