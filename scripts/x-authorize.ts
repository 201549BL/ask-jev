import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { authorization, callbackCode, redirectUri, saveSecrets, tokenSecrets, xScopes } from './x-oauth';

const secretsPath = '.dev.vars';
const secrets = parseEnv(await readFile(secretsPath, 'utf8'));
if (!secrets.X_CLIENT_ID || !secrets.X_CLIENT_SECRET) throw new Error('Set X_CLIENT_ID and X_CLIENT_SECRET in .dev.vars first');
const session = authorization(secrets.X_CLIENT_ID);
const nonce = randomBytes(32).toString('hex');
const origin = new URL(redirectUri).origin;
let exchanging = false;
let complete = false;

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  // Preserve the loopback Origin on form POSTs while suppressing it to X.
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self' https://x.com; frame-ancestors 'none'");
  if (request.headers.host !== '127.0.0.1:4389') { response.writeHead(403).end('Forbidden'); return; }
  const url = new URL(request.url ?? '/', origin);
  if (request.method === 'GET' && url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(`<!doctype html><title>Connect bot account</title><h1>Connect bot account</h1><p>Sign in to X as your configured bot account before continuing.</p><p>Requested permissions: ${xScopes.join(', ')}. No direct-message permissions.</p><form method="post" action="/start"><input type="hidden" name="nonce" value="${nonce}"><button>Review permissions on X</button></form>`);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/start' && request.headers.origin === origin && !complete && !exchanging) {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024) { response.writeHead(413).end(); return; }
    }
    if (new URLSearchParams(body).get('nonce') !== nonce) { response.writeHead(403).end(); return; }
    response.writeHead(303, { Location: session.url }).end(); return;
  }
  if (request.method === 'GET' && url.pathname === '/complete' && complete) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>X connected</title><h1>X credentials saved locally</h1><p>The access token and refresh token are in the private .dev.vars file. No post was sent. Automatic production token renewal still needs configuring.</p>');
    return;
  }
  const code = request.method === 'GET' ? callbackCode(url, session.state) : null;
  if (!code || exchanging || complete) { response.writeHead(400).end('Invalid or already used authorization callback.'); return; }
  exchanging = true;
  try {
    const result = await fetch('https://api.x.com/2/oauth2/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${secrets.X_CLIENT_ID}:${secrets.X_CLIENT_SECRET}`).toString('base64')}`,
      },
      body: new URLSearchParams({ code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: session.verifier }),
    });
    if (!result.ok) throw new Error('Token exchange failed');
    await saveSecrets(secretsPath, tokenSecrets(await result.json()));
    complete = true;
    console.log('X access and refresh tokens saved locally. No credential values logged.');
    response.writeHead(303, { Location: '/complete' }).end();
  } catch {
    // Never include upstream bodies, URLs, codes, tokens, or exception details.
    console.error('X authorization failed. Restart the command to try again.');
    response.writeHead(400).end('Authorization failed. Restart the local command. No credentials were logged.');
  }
});
server.listen(4389, '127.0.0.1', () => console.log('Open http://127.0.0.1:4389/ to connect your bot account. Stop this command when finished.'));
