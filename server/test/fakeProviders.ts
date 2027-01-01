// A pretended Apple and a pretended Google for tests (docs/sign-in.md, "Testing without keys"). It lives in server/test/, which is not in the server's
// bundle, and the server only talks to it with NEONTAG_TEST_HOOKS=1 outside production.
//
// It is as strict as the real ones are described to be: wrong client, secret, address, PKCE verifier or a code used twice are refused.
// All keys are made at every start.

import { createHash, generateKeyPairSync, randomBytes, verify, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signJwt, type Claims } from '../account/jwt';

export type FakeProvider = 'apple' | 'google';

/** Change at any time; applies to the next request. */
export interface FakeFaults {
  /** Answer of the token endpoint instead of the real one. */
  tokenStatus?: number;
  keysStatus?: number;
  revokeStatus?: number;
  /** These endpoints take the request and never answer. */
  silent?: Array<'token' | 'keys' | 'revoke'>;
  /** Changes the ID token's claims before it is signed. */
  claims?: (claims: Claims) => Claims;
  /** The ID token is signed with a key nobody knows, under the known name. */
  wrongSignature?: boolean;
}

export interface FakeProviders {
  /** http://127.0.0.1:<port>, for AUTH_TEST_PROVIDER_URL. */
  url: string;
  faults: FakeFaults;
  /** Refresh tokens that were withdrawn at Apple, oldest first. */
  revoked: string[];
  /** Everything the server needs to use this, for its environment. `origin`: where the browser opens the app, e.g. http://localhost:8787. */
  env(origin: string): Record<string, string>;
  /** Does what the person does on the provider's page: takes the address the server sent the browser to, returns the one it is sent back to. */
  decide(authorizeUrl: string, answer?: { subject?: string; cancel?: boolean }): string;
  /** One of Apple's notices, signed. `at`: seconds since 1970. */
  notice(type: string, subject: string, at: number, change?: (claims: Claims) => Claims): string;
  /** New signing keys, as the providers do it from time to time. */
  rotateKeys(): void;
  close(): Promise<void>;
}

export const FAKE_APPLE_SERVICES_ID = 'com.lightops.app.web';
export const FAKE_GOOGLE_CLIENT_ID = 'fake-client.apps.googleusercontent.com';
const TEAM_ID = 'TESTTEAM01';
const KEY_ID = 'TESTKEY001';
const GOOGLE_SECRET = 'fake-google-secret';
const ISSUER = { apple: 'https://appleid.apple.com', google: 'https://accounts.google.com' } as const;
const CODE_LIFE_MS = 300_000;

interface Issued {
  provider: FakeProvider;
  subject: string;
  redirectUri: string;
  nonce: string | null;
  challenge: string | null;
  at: number;
}

const rsa = (): { privateKey: KeyObject; publicKey: KeyObject } => generateKeyPairSync('rsa', { modulusLength: 2048 });
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export async function startFakeProviders(opts: { port?: number; clock?: () => number } = {}): Promise<FakeProviders> {
  const clock = opts.clock ?? Date.now;
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const stranger = rsa();
  let keyNumber = 1;
  let keys = rsa();
  const kid = (): string => `fake-key-${keyNumber}`;
  const codes = new Map<string, Issued>();
  const refreshTokens = new Set<string>();
  const faults: FakeFaults = {};
  const revoked: string[] = [];
  let lastSubject = 'player-1';

  /** What is wrong with a request to the sign-in page; null = fine. */
  function checkAuthorize(provider: FakeProvider, q: URLSearchParams): string | null {
    const redirect = q.get('redirect_uri') ?? '';
    if (!/^(https:\/\/[^/#]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)\/auth\/callback\/(apple|google)$/.test(redirect) || !redirect.endsWith(`/${provider}`)) return 'redirect_uri';
    if (q.get('response_type') !== 'code') return 'response_type';
    if (!q.get('state')) return 'state';
    if (provider === 'apple') {
      if (q.get('client_id') !== FAKE_APPLE_SERVICES_ID) return 'client_id';
      if (q.get('scope') ? q.get('response_mode') !== 'form_post' : !['query', 'fragment', 'form_post'].includes(q.get('response_mode') ?? 'query')) return 'response_mode';
    } else {
      if (q.get('client_id') !== FAKE_GOOGLE_CLIENT_ID) return 'client_id';
      if (!(q.get('scope') ?? '').split(' ').includes('openid')) return 'scope';
      if (q.get('code_challenge') && q.get('code_challenge_method') !== 'S256') return 'code_challenge_method';
    }
    return null;
  }

  function answerOf(provider: FakeProvider, q: URLSearchParams, subject: string, cancel: boolean): string {
    const problem = checkAuthorize(provider, q);
    if (problem) throw new Error(`The pretended ${provider} refuses the sign-in: ${problem}`);
    const back = new URL(q.get('redirect_uri')!);
    back.searchParams.set('state', q.get('state')!);
    if (cancel) back.searchParams.set('error', provider === 'apple' ? 'user_cancelled_authorize' : 'access_denied');
    else {
      lastSubject = subject;
      const code = `${provider}.${randomBytes(24).toString('base64url')}`;
      codes.set(code, { provider, subject, redirectUri: q.get('redirect_uri')!, nonce: q.get('nonce'), challenge: q.get('code_challenge'), at: clock() });
      back.searchParams.set('code', code);
    }
    return back.href;
  }

  function page(provider: FakeProvider, q: URLSearchParams): string {
    const hidden = [...q].map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pretended ${provider}</title>
<body style="font:18px system-ui;max-width:24rem;margin:3rem auto;padding:0 1rem"><h1>Pretended ${provider} (test)</h1>
<form action="/${provider}/decide" method="get">${hidden}
<p><label>Who are you? <input name="fake-subject" data-testid="fake-subject" value="${esc(lastSubject)}"></label>
<p><button name="fake-answer" value="continue" data-testid="fake-continue">Continue</button>
<button name="fake-answer" value="cancel" data-testid="fake-cancel">Cancel</button></form></body></html>`;
  }

  function idToken(issued: Issued): string {
    const now = Math.floor(clock() / 1000);
    const claims: Claims = {
      iss: ISSUER[issued.provider],
      aud: issued.provider === 'apple' ? FAKE_APPLE_SERVICES_ID : FAKE_GOOGLE_CLIENT_ID,
      sub: issued.subject,
      iat: now,
      exp: now + (issued.provider === 'apple' ? 86_400 : 3600),
      ...(issued.nonce !== null && { nonce: issued.nonce }),
    };
    return signJwt('RS256', kid(), faults.claims ? faults.claims(claims) : claims, faults.wrongSignature ? stranger.privateKey : keys.privateKey);
  }

  function appleSecretOk(secret: string): boolean {
    const [h = '', c = '', s = ''] = secret.split('.');
    try {
      const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as Claims;
      const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as Claims;
      const now = clock() / 1000;
      return header.alg === 'ES256' && header.kid === KEY_ID && claims.iss === TEAM_ID && claims.sub === FAKE_APPLE_SERVICES_ID && claims.aud === ISSUER.apple
        && Number(claims.iat) <= now + 60 && Number(claims.exp) > now && Number(claims.exp) <= now + 15_777_000
        && verify('sha256', Buffer.from(`${h}.${c}`), { key: apple.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    } catch {
      return false;
    }
  }

  function clientOk(provider: FakeProvider, form: URLSearchParams): boolean {
    const secret = form.get('client_secret') ?? '';
    return provider === 'apple'
      ? form.get('client_id') === FAKE_APPLE_SERVICES_ID && appleSecretOk(secret)
      : form.get('client_id') === FAKE_GOOGLE_CLIENT_ID && secret === GOOGLE_SECRET;
  }

  function token(provider: FakeProvider, form: URLSearchParams): [number, object] {
    if (!clientOk(provider, form)) return [400, { error: 'invalid_client' }];
    if (form.get('grant_type') !== 'authorization_code') return [400, { error: 'unsupported_grant_type' }];
    const code = form.get('code') ?? '';
    const issued = codes.get(code);
    codes.delete(code);
    if (!issued || issued.provider !== provider || clock() - issued.at > CODE_LIFE_MS || issued.redirectUri !== form.get('redirect_uri')) return [400, { error: 'invalid_grant' }];
    if (issued.challenge !== null && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== issued.challenge) return [400, { error: 'invalid_grant' }];
    const answer = { access_token: randomBytes(24).toString('base64url'), token_type: 'Bearer', expires_in: 3600, id_token: idToken(issued) };
    if (provider === 'google') return [200, { ...answer, scope: 'openid' }];
    const refresh = `fake-refresh.${randomBytes(24).toString('base64url')}`;
    refreshTokens.add(refresh);
    return [200, { ...answer, refresh_token: refresh }];
  }

  const send = (res: ServerResponse, status: number, type: string, body: string, extra: Record<string, string> = {}): void => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
    res.end(body);
  };
  const sendJson = (res: ServerResponse, status: number, body: object): void => send(res, status, 'application/json', JSON.stringify(body));

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const [, provider, what] = url.pathname.split('/');
    if (provider !== 'apple' && provider !== 'google') return send(res, 404, 'text/plain', 'not found');
    const q = url.searchParams;
    if (req.method === 'GET' && what === 'authorize') {
      const problem = checkAuthorize(provider, q);
      return problem ? send(res, 400, 'text/plain', `invalid_request: ${problem}`) : send(res, 200, 'text/html; charset=utf-8', page(provider, q));
    }
    if (req.method === 'GET' && what === 'decide') {
      return send(res, 302, 'text/plain', '', { Location: answerOf(provider, q, q.get('fake-subject') || lastSubject, q.get('fake-answer') === 'cancel') });
    }
    if (req.method === 'GET' && what === 'keys') {
      if (faults.silent?.includes('keys')) return;
      if (faults.keysStatus) return sendJson(res, faults.keysStatus, { error: 'fault' });
      return sendJson(res, 200, { keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: kid(), use: 'sig', alg: 'RS256' }] });
    }
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const form = new URLSearchParams(body);
    if (req.method === 'POST' && what === 'token') {
      if (faults.silent?.includes('token')) return;
      if (faults.tokenStatus) return sendJson(res, faults.tokenStatus, { error: 'fault' });
      return sendJson(res, ...token(provider, form));
    }
    if (req.method === 'POST' && what === 'revoke' && provider === 'apple') {
      if (faults.silent?.includes('revoke')) return;
      if (faults.revokeStatus) return sendJson(res, faults.revokeStatus, { error: 'fault' });
      if (!clientOk('apple', form)) return sendJson(res, 400, { error: 'invalid_client' });
      const t = form.get('token') ?? '';
      // Apple says 200 for tokens it does not know, too.
      if (refreshTokens.delete(t)) revoked.push(t);
      return send(res, 200, 'text/plain', '');
    }
    return send(res, 404, 'text/plain', 'not found');
  }

  const server = createServer((req, res) => {
    onRequest(req, res).catch((e: unknown) => {
      if (!res.headersSent) send(res, 400, 'text/plain', String(e));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });

  const fakes: FakeProviders = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    faults,
    revoked,
    env: (origin) => ({
      NEONTAG_TEST_HOOKS: '1',
      DATABASE_URL: 'memory:',
      AUTH_PUBLIC_ORIGIN: origin,
      AUTH_SECRET: randomBytes(32).toString('base64'),
      AUTH_APPLE_SERVICES_ID: FAKE_APPLE_SERVICES_ID,
      AUTH_APPLE_TEAM_ID: TEAM_ID,
      AUTH_APPLE_KEY_ID: KEY_ID,
      AUTH_APPLE_PRIVATE_KEY: String(apple.privateKey.export({ type: 'pkcs8', format: 'pem' })),
      AUTH_GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
      AUTH_GOOGLE_CLIENT_SECRET: GOOGLE_SECRET,
      AUTH_TEST_PROVIDER_URL: fakes.url,
    }),
    decide(authorizeUrl, answer = {}) {
      const url = new URL(authorizeUrl);
      const [, provider] = url.pathname.split('/');
      return answerOf(provider as FakeProvider, url.searchParams, answer.subject ?? lastSubject, answer.cancel ?? false);
    },
    notice(type, subject, at, change = (c) => c) {
      const now = Math.floor(clock() / 1000);
      // `events` is JSON text here; Apple's example shows an object. The server takes both.
      const claims = { iss: ISSUER.apple, aud: FAKE_APPLE_SERVICES_ID, iat: now, jti: randomBytes(8).toString('hex'), events: JSON.stringify({ type, sub: subject, event_time: at }) };
      return signJwt('RS256', kid(), change(claims), keys.privateKey);
    },
    rotateKeys() {
      keyNumber++;
      keys = rsa();
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return fakes;
}
