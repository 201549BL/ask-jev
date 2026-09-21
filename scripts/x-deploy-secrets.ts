import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { saveSecrets } from './x-oauth';

const secrets = parseEnv(await readFile('.dev.vars', 'utf8'));
for (const name of ['X_CONSUMER_SECRET', 'X_READ_TOKEN', 'X_CLIENT_ID', 'X_CLIENT_SECRET', 'X_USER_TOKEN', 'X_REFRESH_TOKEN', 'X_TOKEN_EXPIRES_AT']) {
  if (!secrets[name]) throw new Error(`Missing ${name}; complete npm run x:authorize first`);
}
const expiresAt = Number(secrets.X_TOKEN_EXPIRES_AT);
if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw new Error('Invalid token expiry');
const encryptionKey = secrets.X_TOKEN_ENCRYPTION_KEY || randomBytes(32).toString('hex');
if (!/^[a-f0-9]{64}$/.test(encryptionKey)) throw new Error('Invalid encryption key');
if (!secrets.X_TOKEN_ENCRYPTION_KEY) await saveSecrets('.dev.vars', { X_TOKEN_ENCRYPTION_KEY: encryptionKey });
await mkdir('.wrangler', { recursive: true });
await writeFile('.wrangler/deploy-secrets.json', JSON.stringify({
  X_CONSUMER_SECRET: secrets.X_CONSUMER_SECRET, X_READ_TOKEN: secrets.X_READ_TOKEN,
  X_CLIENT_ID: secrets.X_CLIENT_ID, X_CLIENT_SECRET: secrets.X_CLIENT_SECRET,
  X_TOKEN_ENCRYPTION_KEY: encryptionKey,
  X_OAUTH_BOOTSTRAP: JSON.stringify({ accessToken: secrets.X_USER_TOKEN, refreshToken: secrets.X_REFRESH_TOKEN, expiresAt }),
}), { mode: 0o600, flag: 'wx' });
console.log('Created private .wrangler/deploy-secrets.json. Deploy it, then remove this temporary file. No credential values logged.');
