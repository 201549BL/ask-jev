import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { Fault } from './domain';
import { boundedBytes, type Fetch } from './providers/http';
import { tokenSecrets } from './x-oauth';

const sessionSchema = z.object({ accessToken: z.string().min(1).max(8192), refreshToken: z.string().min(1).max(8192), expiresAt: z.number().int().nonnegative() });
type Session = z.infer<typeof sessionSchema>;
type Row = { bot_id: string; payload: string; expires_at: number; version: number; state: 'ready' | 'refreshing' | 'reauthorize'; updated_at: number; retry_at: number; failures: number };
export type TokenCredentials = { clientId: string; clientSecret: string; encryptionKey: string; bootstrap: string };

export function tokenCredentials(env: Partial<Pick<Env, 'X_CLIENT_ID' | 'X_CLIENT_SECRET' | 'X_TOKEN_ENCRYPTION_KEY' | 'X_OAUTH_BOOTSTRAP'>>): TokenCredentials | null {
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET || !env.X_TOKEN_ENCRYPTION_KEY || !env.X_OAUTH_BOOTSTRAP) return null;
  return { clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET, encryptionKey: env.X_TOKEN_ENCRYPTION_KEY, bootstrap: env.X_OAUTH_BOOTSTRAP };
}

// The encryption key lives in Worker secrets, separately from database backups.
// Bind ciphertext to this bot so copying a row cannot switch account identity.
async function key(secret: string) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Fault('x_oauth_configuration');
  return crypto.subtle.importKey('raw', Buffer.from(secret, 'hex'), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(session: Session, secret: string, botId: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(botId) }, await key(secret), new TextEncoder().encode(JSON.stringify(session)));
  return `${Buffer.from(iv).toString('base64')}.${Buffer.from(encrypted).toString('base64')}`;
}
async function decrypt(payload: string, secret: string, botId: string): Promise<Session> {
  try {
    const [iv, data, extra] = payload.split('.');
    if (!iv || !data || extra) throw new Error();
    const decoded = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(iv, 'base64'), additionalData: new TextEncoder().encode(botId) }, await key(secret), Buffer.from(data, 'base64'));
    return sessionSchema.parse(JSON.parse(new TextDecoder().decode(decoded)));
  } catch { throw new Fault('x_oauth_storage'); }
}

export class XTokens {
  constructor(private db: D1Database, private botId: string, private credentials: TokenCredentials, private fetcher: Fetch = fetch, private now = Date.now) {}

  private async load(): Promise<Row> {
    let row = await this.db.prepare('SELECT * FROM x_oauth WHERE bot_id=?').bind(this.botId).first<Row>();
    if (!row) {
      let initial: Session;
      try { initial = sessionSchema.parse(JSON.parse(this.credentials.bootstrap)); }
      catch { throw new Fault('x_oauth_configuration'); }
      const payload = await encrypt(initial, this.credentials.encryptionKey, this.botId);
      // Force an initial rotation to verify the deployed refresh path. Bootstrap
      // is used only once; restarts and deploys must preserve rotated credentials.
      await this.db.prepare("INSERT OR IGNORE INTO x_oauth (bot_id,payload,expires_at,state,updated_at) VALUES (?,?,0,'ready',?)").bind(this.botId, payload, this.now()).run();
      row = await this.db.prepare('SELECT * FROM x_oauth WHERE bot_id=?').bind(this.botId).first<Row>();
    }
    if (!row) throw new Fault('x_oauth_storage');
    return row;
  }

  async accessToken(): Promise<string> {
    const row = await this.load(), now = this.now();
    if (row.state === 'reauthorize') throw new Fault('x_oauth_reauthorize');
    if (row.state === 'refreshing') {
      // A crash or lost response can consume a rotating refresh token. Never
      // reclaim that token on lease expiry and blindly send it to X again.
      if (now - row.updated_at > 60000) throw new Fault('x_oauth_refresh_uncertain');
      throw new Fault('x_oauth_refresh_busy', true, 60);
    }
    const session = await decrypt(row.payload, this.credentials.encryptionKey, this.botId);
    if (row.expires_at > now + 10 * 60000) return session.accessToken;
    if (row.retry_at > now) throw new Fault('x_oauth_rate_limit', true, Math.ceil((row.retry_at - now) / 1000));
    const claimed = await this.db.prepare("UPDATE x_oauth SET state='refreshing',updated_at=? WHERE bot_id=? AND version=? AND state='ready' AND retry_at<=?")
      .bind(now, this.botId, row.version, now).run();
    if (!claimed.meta.changes) throw new Fault('x_oauth_refresh_busy', true, 60);
    try {
      const fetcher = this.fetcher;
      const response = await fetcher('https://api.x.com/2/oauth2/token', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${this.credentials.clientId}:${this.credentials.clientSecret}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }).toString(),
      });
      if (response.status === 429) {
        const header = response.headers.get('retry-after') ?? '';
        const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
        const retryAt = now + Math.max(60000, Math.min(86400000, Number.isFinite(delay) ? delay : 60000));
        await response.body?.cancel();
        await this.db.prepare('UPDATE x_oauth SET state=?,retry_at=?,failures=failures+1 WHERE bot_id=? AND version=? AND state=\'refreshing\'')
          .bind(row.failures >= 2 ? 'reauthorize' : 'ready', retryAt, this.botId, row.version).run();
        throw new Fault('x_oauth_rate_limit', row.failures < 2, Math.ceil((retryAt - now) / 1000));
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Fault(response.status >= 500 || response.status === 408 ? 'x_oauth_refresh_uncertain' : 'x_oauth_reauthorize');
      }
      const raw = JSON.parse(new TextDecoder().decode(await boundedBytes(response, 32768)));
      const renewed = tokenSecrets(raw, now);
      const next: Session = { accessToken: renewed.X_USER_TOKEN, refreshToken: renewed.X_REFRESH_TOKEN, expiresAt: Number(renewed.X_TOKEN_EXPIRES_AT) };
      const payload = await encrypt(next, this.credentials.encryptionKey, this.botId);
      const saved = await this.db.prepare("UPDATE x_oauth SET payload=?,expires_at=?,version=version+1,state='ready',updated_at=?,retry_at=0,failures=0 WHERE bot_id=? AND version=? AND state='refreshing'")
        .bind(payload, next.expiresAt, this.now(), this.botId, row.version).run();
      if (!saved.meta.changes) throw new Fault('x_oauth_refresh_uncertain');
      return next.accessToken;
    } catch (error) {
      if (error instanceof Fault && error.code === 'x_oauth_rate_limit') throw error;
      // Persist a safe failure marker; never log upstream errors or token bodies.
      await this.db.prepare("UPDATE x_oauth SET state='reauthorize' WHERE bot_id=? AND version=? AND state='refreshing'").bind(this.botId, row.version).run();
      throw new Fault(error instanceof Fault && error.code === 'x_oauth_reauthorize' ? error.code : 'x_oauth_refresh_uncertain');
    }
  }
}
