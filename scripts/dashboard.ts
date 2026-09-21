import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { z } from 'zod';
import { listRequests, overview, requestDetail, sourceSchema, type Query } from './dashboard-data';
import { dashboardHeaders, allowedRequest } from './dashboard-http';

const root = fileURLToPath(new URL('../', import.meta.url));
const deployment = JSON.parse(await readFile(resolve(root, 'wrangler.jsonc'), 'utf8'));
const portArg = process.argv.indexOf('--port');
const port = z.coerce.number().int().min(1024).max(65535).parse(portArg < 0 ? 4317 : process.argv[portArg + 1]);
const origin = `http://127.0.0.1:${port}`;
const assets = new Map(await Promise.all(['index.html', 'app.js', 'style.css'].map(async name => [name, await readFile(resolve(root, 'dashboard', name))] as const)));
let auth: { token: string; until: number } | undefined;
let authPending: Promise<string> | undefined;
async function cloudflareToken(): Promise<string> {
  if (auth && auth.until > Date.now()) return auth.token;
  if (!authPending) authPending = (async () => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'auth', 'token', '--json'], {
        cwd: root, timeout: 20000, maxBuffer: 100000,
        env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: resolve(root, '.wrangler/logs') },
      });
      const { token } = z.object({ token: z.string().min(1) }).parse(JSON.parse(stdout));
      auth = { token, until: Date.now() + 240000 };
      return token;
    } catch { throw new Error('Cloudflare login unavailable. Run npx wrangler login, then refresh.'); }
  })().finally(() => { authPending = undefined; });
  return authPending;
}
const query: Query = async (source, sql, params = []) => {
  // All SQL originates in dashboard-data.ts. No browser-supplied SQL is accepted.
  if (!sql.startsWith('SELECT ')) throw new Error('Read-only queries required');
  if (source === 'preview') {
    const directory = resolve(root, '.wrangler/live-preview/d1/miniflare-D1DatabaseObject');
    const files = await readdir(directory).catch(() => []);
    const databases = files.filter(name => /^[a-f0-9]+\.sqlite$/.test(name));
    if (databases.length !== 1) throw new Error('Private preview database unavailable. Run npm run preview:live to create a recorded model test.');
    const db = new DatabaseSync(resolve(directory, databases[0]), { readOnly: true });
    try { return db.prepare(sql).all(...params); } finally { db.close(); }
  }
  const token = await cloudflareToken();
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${deployment.account_id}/d1/database/${deployment.d1_databases[0].database_id}/query`;
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ sql, params }),
  });
  if (response.status === 401 || response.status === 403) { auth = undefined; throw new Error('Cloudflare denied database access. Check your Wrangler login.'); }
  if (!response.ok) throw new Error(`Cloudflare database request failed (${response.status}). Try refreshing.`);
  const body = z.object({ success: z.boolean(), result: z.array(z.object({ success: z.boolean(), results: z.array(z.record(z.string(), z.unknown())) })) }).parse(await response.json());
  if (!body.success || !body.result[0]?.success) throw new Error('Cloudflare could not read the database.');
  return body.result[0].results;
};
const safeConfig = {
  publicAccess: deployment.vars.PUBLIC_ACCESS_ENABLED === 'true',
  botHandle: deployment.vars.BOT_HANDLE, processing: deployment.vars.PROCESSING_ENABLED === 'true', posting: deployment.vars.POSTING_ENABLED === 'true',
  preparation: deployment.vars.PREPARATION_MODEL, evaluation: deployment.vars.JEV_MODEL,
  interpretImages: deployment.vars.IMAGE_INTERPRETATION_ENABLED === 'true',
  allowedUsers: deployment.vars.TEST_USER_IDS.split(',').filter(Boolean), budget: Number(deployment.vars.MONTHLY_BUDGET_USD),
  contextBudget: Number(deployment.vars.CONTEXT_BUDGET_USD), hosting: Number(deployment.vars.HOSTING_ALLOWANCE_USD),
  gatewayUrl: `https://dash.cloudflare.com/${deployment.account_id}/ai/ai-gateway/gateways/${deployment.vars.GATEWAY_ID}`,
  workerUrl: `https://dash.cloudflare.com/${deployment.account_id}/workers/services/view/${deployment.name}/production/observability`,
  xUrl: 'https://console.x.com/',
};
const server = createServer(async (req, res) => {
  for (const [key, value] of Object.entries(dashboardHeaders)) res.setHeader(key, value);
  if (!allowedRequest(req, origin)) { res.writeHead(403).end('Local access only'); return; }
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); res.writeHead(405).end('Read-only dashboard'); return; }
  const url = new URL(req.url ?? '/', origin);
  const send = (value: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
  try {
    if (url.pathname.startsWith('/api/')) {
      const source = sourceSchema.parse(url.searchParams.get('source') ?? 'production');
      if (url.pathname === '/api/overview') send({ ...await overview(query, source), config: safeConfig });
      else if (url.pathname === '/api/requests') send(await listRequests(query, Object.fromEntries(url.searchParams)));
      else if (url.pathname.startsWith('/api/requests/')) {
        const detail = await requestDetail(query, source, decodeURIComponent(url.pathname.slice('/api/requests/'.length)));
        send(detail ?? { error: 'Request not found' }, detail ? 200 : 404);
      } else send({ error: 'Not found' }, 404);
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const asset = assets.get(name);
    if (!asset) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'content-type': name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8' }).end(asset);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof URIError) send({ error: 'Invalid request or unexpected provider response.' }, 400);
    else {
      // Never return arbitrary errors, provider bodies, SQL, or credentials.
      const message = error instanceof Error ? error.message : '';
      const safe = /^(Cloudflare (login unavailable|denied database access|database request failed|could not read)|Private preview database unavailable)/.test(message);
      send({ error: safe ? message : 'Could not load this view. Check the connection and refresh.' }, 503);
    }
  }
});
server.requestTimeout = 30000;
server.on('error', error => { console.error('Dashboard could not start:', 'code' in error ? error.code : 'unknown'); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log(`Ask Jev dashboard: ${origin}\nRead-only. Cloudflare credentials remain on this computer. Ctrl+C to stop.`));
