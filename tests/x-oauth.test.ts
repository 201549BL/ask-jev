import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { describe, it, expect } from 'vitest';
import { authorization, callbackCode, redirectUri, saveSecrets, tokenSecrets, xScopes } from '../scripts/x-oauth';

describe('operator X authorization', () => {
  it('requests only the bot permissions with unique state and S256 PKCE', () => {
    const first = authorization('client'), second = authorization('client');
    const url = new URL(first.url);
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('scope')).toBe('tweet.read users.read tweet.write offline.access');
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(first.verifier).digest('base64url'));
    expect(first.state).not.toBe(second.state);
    expect(first.verifier).not.toBe(second.verifier);
  });
  it('rejects mismatched state, duplicate parameters and declined authorization', () => {
    expect(callbackCode(new URL(`${redirectUri}?state=expected&code=code`), 'expected')).toBe('code');
    for (const query of ['state=wrong&code=code', 'state=expected&code=one&code=two', 'state=expected&state=expected&code=code', 'state=expected&code=code&error=denied', 'state=expected']) {
      expect(callbackCode(new URL(`${redirectUri}?${query}`), 'expected')).toBeNull();
    }
  });
  it('rejects missing permissions and any additional permission including DMs', () => {
    const token = { token_type: 'bearer', access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 7200, scope: xScopes.join(' ') };
    expect(tokenSecrets(token, 1000)).toEqual({ X_USER_TOKEN: 'test-access', X_REFRESH_TOKEN: 'test-refresh', X_TOKEN_EXPIRES_AT: '7201000' });
    expect(() => tokenSecrets({ ...token, scope: token.scope + ' dm.read' })).toThrow('Unexpected token permissions');
    expect(() => tokenSecrets({ ...token, scope: 'tweet.read users.read' })).toThrow('Unexpected token permissions');
    expect(() => tokenSecrets({ ...token, refresh_token: undefined })).toThrow('Invalid token response');
  });
  it('preserves unrelated credentials and saves with owner-only permissions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ask-jev-auth-'));
    const path = join(directory, '.dev.vars');
    try {
      await writeFile(path, 'X_READ_TOKEN="existing"\nX_USER_TOKEN="old"\n');
      await saveSecrets(path, { X_USER_TOKEN: 'new', X_REFRESH_TOKEN: 'refresh' });
      expect(parseEnv(await readFile(path, 'utf8'))).toEqual({ X_READ_TOKEN: 'existing', X_USER_TOKEN: 'new', X_REFRESH_TOKEN: 'refresh' });
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      await expect(saveSecrets(path, { X_USER_TOKEN: 'bad\nINJECTED=1' })).rejects.toThrow();
      expect(parseEnv(await readFile(path, 'utf8')).X_USER_TOKEN).toBe('new');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
