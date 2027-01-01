// The conversation with Apple and Google: where to send the browser, code against identity, withdrawing Apple's access (ADR-0059).

import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { AuthProvider } from '../../shared/account';
import type { AccountConfig, AppleConfig, GoogleConfig } from './config';
import { KeySet, signJwt, verifyRs256, type Claims } from './jwt';

const REQUEST_TIMEOUT_MS = 8000;
const MAX_ANSWER_BYTES = 64 * 1024;
const CLOCK_TOLERANCE_SEC = 300;
const APPLE_SECRET_LIFE_SEC = 300;

interface Endpoints {
  authorize: string;
  token: string;
  keys: string;
}
const APPLE: Endpoints & { revoke: string } = {
  authorize: 'https://appleid.apple.com/auth/authorize',
  token: 'https://appleid.apple.com/auth/token',
  keys: 'https://appleid.apple.com/auth/keys',
  revoke: 'https://appleid.apple.com/auth/revoke',
};
const GOOGLE: Endpoints = {
  authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  keys: 'https://www.googleapis.com/oauth2/v3/certs',
};
const APPLE_ISSUER = 'https://appleid.apple.com';
const GOOGLE_ISSUERS: readonly unknown[] = ['https://accounts.google.com', 'accounts.google.com'];

/** No usable answer: try again later. */
export class ProviderUnavailable extends Error {
  override name = 'ProviderUnavailable';
}
/** A clear no. The message is for the log and holds no code, token or id. */
export class ProviderRefused extends Error {
  override name = 'ProviderRefused';
}

interface Answer {
  status: number;
  text: string;
}

/** Redirects are not followed, and the time counts for everything together. */
function ask(url: string, form: Record<string, string> | null, timeoutMs: number): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const body = form && new URLSearchParams(form).toString();
    const fail = (why: string): void => {
      clearTimeout(timer);
      req.destroy();
      reject(new ProviderUnavailable(`${new URL(url).host}: ${why}`));
    };
    const headers = { Accept: 'application/json', ...(body !== null && { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }) };
    const req = (url.startsWith('https:') ? httpsRequest : httpRequest)(url, { method: body === null ? 'GET' : 'POST', headers }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_ANSWER_BYTES) fail('answer too long');
        else chunks.push(c);
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', () => fail('connection lost'));
    });
    const timer = setTimeout(() => fail('no answer in time'), timeoutMs);
    req.on('error', (e: NodeJS.ErrnoException) => fail(e.code ?? 'connection failed'));
    req.end(body ?? undefined);
  });
}

/** "Later", not "no". */
const isLater = (status: number): boolean => status >= 500 || status === 429 || status === 408 || (status >= 300 && status < 400);

function parseJson(text: string): Claims | null {
  try {
    const x: unknown = JSON.parse(text);
    return typeof x === 'object' && x !== null ? (x as Claims) : null;
  } catch {
    return null;
  }
}

/** The short error word of a provider, if it is one. */
export const errorWord = (x: unknown): string => (typeof x === 'string' && /^[a-z_]{1,40}$/.test(x) ? x : 'no reason');

export interface Flow {
  state: string;
  nonce: string;
  /** PKCE; Apple's pages list no such parameters. */
  verifier: string;
}

export interface Identified {
  subject: string;
  refreshToken: string | null;
}

export interface AppleNotice {
  type: string;
  subject: string;
  /** Epoch ms. */
  at: number;
}

abstract class Provider {
  protected readonly keys: KeySet;

  constructor(
    protected readonly endpoints: Endpoints,
    protected readonly clientId: string,
    protected readonly clock: () => number,
  ) {
    this.keys = new KeySet(async () => {
      const { status, text } = await ask(endpoints.keys, null, REQUEST_TIMEOUT_MS);
      const body = status === 200 ? parseJson(text) : null;
      if (!body) throw new ProviderUnavailable(`keys: status ${status}`);
      return body;
    }, clock);
  }

  abstract authorizeUrl(flow: Flow, redirectUri: string): string;
  protected abstract clientSecret(): string;
  protected abstract isIssuer(iss: unknown): boolean;

  /** Code against identity. Throws ProviderRefused or ProviderUnavailable. */
  async identify(code: string, flow: Flow, redirectUri: string): Promise<Identified> {
    const { status, text } = await ask(
      this.endpoints.token,
      { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: this.clientId, client_secret: this.clientSecret(), ...this.proof(flow) },
      REQUEST_TIMEOUT_MS,
    );
    if (isLater(status)) throw new ProviderUnavailable(`token: status ${status}`);
    const body = parseJson(text);
    if (status !== 200 || !body) throw new ProviderRefused(`token: status ${status}, ${errorWord(body?.error)}`);
    if (typeof body.id_token !== 'string') throw new ProviderRefused('token: no ID token');
    const claims = await this.verified(body.id_token, [this.clientId]);
    const now = this.clock() / 1000;
    if (typeof claims.exp !== 'number' || claims.exp < now - CLOCK_TOLERANCE_SEC) throw new ProviderRefused('ID token: too old');
    if (claims.nonce !== flow.nonce) throw new ProviderRefused('ID token: wrong nonce');
    return { subject: subjectOf(claims.sub), refreshToken: typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : null };
  }

  protected proof(_flow: Flow): Record<string, string> {
    return {};
  }

  /** Signature, issuer, audience and age of anything the provider signed. */
  protected async verified(token: string, audiences: readonly string[]): Promise<Claims> {
    const result = await verifyRs256(token, this.keys);
    if ('error' in result) throw new ProviderRefused(`token: ${result.error}`);
    const { claims } = result;
    if (!this.isIssuer(claims.iss)) throw new ProviderRefused('token: wrong issuer');
    if (typeof claims.aud !== 'string' || !audiences.includes(claims.aud)) throw new ProviderRefused('token: wrong audience');
    if (typeof claims.iat !== 'number' || claims.iat > this.clock() / 1000 + CLOCK_TOLERANCE_SEC) throw new ProviderRefused('token: from the future');
    return claims;
  }
}

function subjectOf(sub: unknown): string {
  if (typeof sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(sub)) throw new ProviderRefused('token: no usable subject');
  return sub;
}

export class AppleProvider extends Provider {
  constructor(
    private readonly cfg: AppleConfig,
    clock: () => number,
    private readonly urls = APPLE,
  ) {
    super(urls, cfg.servicesId, clock);
  }

  authorizeUrl(flow: Flow, redirectUri: string): string {
    // No scope: then Apple may answer with a normal GET, and we are told nothing but who it is.
    const query = { client_id: this.clientId, redirect_uri: redirectUri, response_type: 'code', response_mode: 'query', state: flow.state, nonce: flow.nonce };
    return `${this.urls.authorize}?${new URLSearchParams(query).toString()}`;
  }

  protected clientSecret(): string {
    const now = Math.floor(this.clock() / 1000);
    const claims = { iss: this.cfg.teamId, iat: now, exp: now + APPLE_SECRET_LIFE_SEC, aud: APPLE_ISSUER, sub: this.clientId };
    return signJwt('ES256', this.cfg.keyId, claims, this.cfg.privateKey);
  }

  protected isIssuer(iss: unknown): boolean {
    return iss === APPLE_ISSUER;
  }

  /** Ends the connection between the person and Light Ops at Apple. Throws ProviderRefused or ProviderUnavailable. */
  async revoke(refreshToken: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<void> {
    const { status, text } = await ask(
      this.urls.revoke,
      { client_id: this.clientId, client_secret: this.clientSecret(), token: refreshToken, token_type_hint: 'refresh_token' },
      timeoutMs,
    );
    if (status === 200) return;
    if (isLater(status)) throw new ProviderUnavailable(`revoke: status ${status}`);
    throw new ProviderRefused(`revoke: status ${status}, ${errorWord(parseJson(text)?.error)}`);
  }

  /** Server-to-server notice: null = genuine, but without an event we can read. Throws like identify(). */
  async readNotice(payload: string): Promise<AppleNotice | null> {
    const claims = await this.verified(payload, [this.cfg.servicesId, this.cfg.appId]);
    const events = typeof claims.events === 'string' ? parseJson(claims.events) : (claims.events as Claims | null | undefined);
    if (typeof events !== 'object' || events === null) return null;
    const { type, sub, event_time: time } = events;
    if (typeof type !== 'string' || typeof sub !== 'string' || typeof time !== 'number' || !Number.isFinite(time)) return null;
    // Apple's example has seconds.
    return { type, subject: sub, at: time > 1e12 ? time : time * 1000 };
  }
}

export class GoogleProvider extends Provider {
  constructor(
    private readonly cfg: GoogleConfig,
    clock: () => number,
    private readonly urls = GOOGLE,
  ) {
    super(urls, cfg.clientId, clock);
  }

  authorizeUrl(flow: Flow, redirectUri: string): string {
    const query = {
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    };
    return `${this.urls.authorize}?${new URLSearchParams(query).toString()}`;
  }

  protected clientSecret(): string {
    return this.cfg.clientSecret;
  }

  protected isIssuer(iss: unknown): boolean {
    return GOOGLE_ISSUERS.includes(iss);
  }

  protected override proof(flow: Flow): Record<string, string> {
    return { code_verifier: flow.verifier };
  }
}

export interface Providers {
  apple: AppleProvider | null;
  google: GoogleProvider | null;
}

export function createProviders(cfg: AccountConfig, clock: () => number): Providers {
  const test = (p: AuthProvider, what: string): string => `${cfg.testProviderUrl}/${p}/${what}`;
  const fake = (p: AuthProvider) => ({ authorize: test(p, 'authorize'), token: test(p, 'token'), keys: test(p, 'keys'), revoke: test(p, 'revoke') });
  const isTest = cfg.testProviderUrl !== null;
  return {
    apple: cfg.apple && new AppleProvider(cfg.apple, clock, isTest ? fake('apple') : APPLE),
    google: cfg.google && new GoogleProvider(cfg.google, clock, isTest ? fake('google') : GOOGLE),
  };
}
