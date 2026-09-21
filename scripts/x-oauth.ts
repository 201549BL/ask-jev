import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { xScopes } from '../src/x-oauth';
export { xScopes, tokenSecrets } from '../src/x-oauth';

export const redirectUri = 'http://127.0.0.1:4389/callback';

export function authorization(clientId: string) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
    scope: xScopes.join(' '), state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return { state, verifier, url: url.href };
}

export function callbackCode(url: URL, state: string) {
  if (url.origin !== new URL(redirectUri).origin || url.pathname !== '/callback' ||
      url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state ||
      url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1) return null;
  return url.searchParams.get('code') || null;
}

export async function saveSecrets(path: string, updates: Record<string, string>) {
  const previous = await readFile(path, 'utf8');
  const values: Record<string, string> = { ...updates };
  for (const [key, value] of Object.entries(parseEnv(previous))) {
    if (value !== undefined && !(key in updates)) values[key] = value;
  }
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || /[\r\n\0"\\]/.test(value)) {
      throw new Error('Unsupported secrets-file value');
    }
  }
  const temp = `${path}.${randomBytes(12).toString('hex')}.tmp`;
  try {
    await writeFile(temp, Object.entries(values).map(([key, value]) => `${key}="${value}"`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}
