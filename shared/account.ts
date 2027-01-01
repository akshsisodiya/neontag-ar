// Optional sign-in with Apple or Google (ADR-0059).
// CONTRACT FILE: server, web app and phone apps import these names. HTTP endpoints and errors: SPEC.md §4.8.
// No browser or Node API in here: the phone apps run this file too.
//
// A match knows nothing of accounts. The account only keeps the name and the lobby character; the app puts them into its local
// settings and sends them to a room exactly as a guest does.

import { MAX_NAME_LENGTH } from './constants';
import { isValidLook, sanitizeName } from './rules';

export const ACCOUNT_API_VERSION = 1;

export const AUTH_PROVIDERS = ['apple', 'google'] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];
export const PROVIDER_NAMES: Readonly<Record<AuthProvider, string>> = { apple: 'Apple', google: 'Google' };

export type AuthClient = 'web' | 'ios' | 'android';

export const API_PREFIX = '/api/';
export const AUTH_PREFIX = '/auth/';
export const OPTIONS_PATH = '/api/auth/options';
export const EXCHANGE_PATH = '/api/auth/exchange';
export const SIGN_OUT_PATH = '/api/auth/signout';
export const ACCOUNT_PATH = '/api/account';
export const APPLE_NOTIFY_PATH = '/auth/apple/notify';
export const startPath = (provider: AuthProvider): string => `/auth/start/${provider}`;
/** The address registered at Apple and Google: AUTH_PUBLIC_ORIGIN + this. Changing it breaks sign-in until it is registered again. */
export const callbackPath = (provider: AuthProvider): string => `/auth/callback/${provider}`;

/** How the phone apps get control back. Registered on Android; on iPhone only passed to ASWebAuthenticationSession. */
export const APP_SCHEME = 'com.lightops.app';
export const APP_CALLBACK = `${APP_SCHEME}:/signin`;

export const MAX_ACCOUNT_BODY_BYTES = 2048;

/** 'off': no database or keys, or not this server's address. 'down': set up, but the database does not answer now. */
export type AccountStatus = 'off' | 'ready' | 'down';

/** GET /api/auth/options. `providers` is empty unless the status is 'ready'. */
export interface AuthOptions {
  v: number;
  status: AccountStatus;
  providers: AuthProvider[];
}

/** null = nothing saved yet. */
export interface SavedProfile {
  name: string | null;
  look: number | null;
}

export interface AccountProfile extends SavedProfile {
  /** With which button this account was made. */
  provider: AuthProvider;
}

/** PATCH /api/account: at least one field. null removes the saved value. */
export type ProfilePatch = Partial<SavedProfile>;

/** GET and PATCH /api/account. */
export interface AccountResponse {
  account: AccountProfile;
}

/** POST /api/auth/exchange (phone apps). */
export interface ExchangeRequest {
  code: string;
  verifier: string;
}
export interface ExchangeResponse {
  token: string;
  account: AccountProfile;
}

/**
 * DELETE /api/account. Whether Apple was told to forget the connection: 'none' = nothing to tell (Google), 'pending' = Apple did not
 * answer, the server tries again, 'manual' = not possible, the player can do it in the settings of the Apple Account.
 */
export type Revocation = 'none' | 'done' | 'pending' | 'manual';
export interface DeleteResponse {
  revocation: Revocation;
}

export const ACCOUNT_ERRORS = {
  BAD_REQUEST: 400,
  CODE_INVALID: 400,
  NOT_SIGNED_IN: 401,
  FORBIDDEN_ORIGIN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  TOO_LARGE: 413,
  UNSUPPORTED_TYPE: 415,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  UNAVAILABLE: 503,
} as const;
export type AccountErrorCode = keyof typeof ACCOUNT_ERRORS;
export interface AccountErrorResponse {
  error: AccountErrorCode;
}

/** How a trip to Apple or Google ended: `/?signin=<result>` on the web, `error=<result>` in the apps' callback. */
export const SIGN_IN_RESULTS = ['ok', 'cancelled', 'expired', 'failed', 'unavailable', 'busy'] as const;
export type SignInResult = (typeof SIGN_IN_RESULTS)[number];
export type SignInProblem = Exclude<SignInResult, 'ok'>;
export const SIGN_IN_PARAM = 'signin';

// --- checks ------------------------------------------------------------------------------------------------------

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

/** 32 bytes as base64url: session tokens, one-time codes, verifiers, challenges and the apps' `state`. */
export function isKey(x: unknown): x is string {
  return typeof x === 'string' && KEY_RE.test(x);
}

export function isAuthProvider(x: unknown): x is AuthProvider {
  return (AUTH_PROVIDERS as readonly unknown[]).includes(x);
}

export function isSignInResult(x: unknown): x is SignInResult {
  return (SIGN_IN_RESULTS as readonly unknown[]).includes(x);
}

function record(x: unknown): Record<string, unknown> | null {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

/** Cleans a name like the rooms do. Nothing left = null. */
export function cleanSavedName(raw: string): string | null {
  return sanitizeName(raw, '') || null;
}

/** Client: null for anything else, such as the page an older server sends for unknown addresses. Then there is no sign-in. */
export function parseAuthOptions(x: unknown): AuthOptions | null {
  const o = record(x);
  if (!o || typeof o.v !== 'number' || !Array.isArray(o.providers)) return null;
  if (o.status !== 'off' && o.status !== 'ready' && o.status !== 'down') return null;
  // A later version that old apps cannot use raises `v`.
  if (o.v !== ACCOUNT_API_VERSION) return { v: o.v, status: 'off', providers: [] };
  const offered = o.providers;
  return { v: o.v, status: o.status, providers: o.status === 'ready' ? AUTH_PROVIDERS.filter((p) => offered.includes(p)) : [] };
}

/** Client: an unknown look (from a newer app) counts as not saved. */
export function parseAccount(x: unknown): AccountProfile | null {
  const a = record(record(x)?.account);
  if (!a || !isAuthProvider(a.provider)) return null;
  return {
    provider: a.provider,
    name: typeof a.name === 'string' ? cleanSavedName(a.name) : null,
    look: isValidLook(a.look) ? a.look : null,
  };
}

export function parseExchangeResponse(x: unknown): ExchangeResponse | null {
  const account = parseAccount(x);
  const token = record(x)?.token;
  return account && isKey(token) ? { token, account } : null;
}

export function parseDeleteResponse(x: unknown): DeleteResponse | null {
  const r = record(x)?.revocation;
  return r === 'none' || r === 'done' || r === 'pending' || r === 'manual' ? { revocation: r } : null;
}

/** Server. Unknown fields are ignored; a wrong known field refuses all. */
export function parseProfilePatch(x: unknown): ProfilePatch | null {
  const o = record(x);
  if (!o) return null;
  const out: ProfilePatch = {};
  if (o.name !== undefined) {
    if (o.name === null) out.name = null;
    else if (typeof o.name === 'string' && o.name.length <= MAX_NAME_LENGTH * 16) out.name = cleanSavedName(o.name);
    else return null;
  }
  if (o.look !== undefined) {
    if (o.look !== null && !isValidLook(o.look)) return null;
    out.look = o.look;
  }
  return out.name === undefined && out.look === undefined ? null : out;
}

/** Server. */
export function parseExchangeRequest(x: unknown): ExchangeRequest | null {
  const o = record(x);
  return o && isKey(o.code) && isKey(o.verifier) ? { code: o.code, verifier: o.verifier } : null;
}

export type StartRequest = { client: 'web' } | { client: 'ios' | 'android'; challenge: string; state: string };

/** Server: the query of /auth/start/<provider>. `get` is URLSearchParams.get. */
export function parseStartQuery(get: (name: string) => string | null): StartRequest | null {
  const client = get('client');
  if (client === 'web') return { client };
  if (client !== 'ios' && client !== 'android') return null;
  const challenge = get('challenge');
  const state = get('state');
  return isKey(challenge) && isKey(state) ? { client, challenge, state } : null;
}

// --- client helpers ----------------------------------------------------------------------------------------------

/** Apple first. On iPhone never Google alone: App Review guideline 4.8 wants an equal private sign-in beside it. */
export function offeredProviders(options: AuthOptions | null, client: AuthClient): AuthProvider[] {
  const list = options?.status === 'ready' ? options.providers : [];
  return client === 'ios' && !list.includes('apple') ? [] : [...list];
}

/** Path and query that start a sign-in. All values are URL-safe already. */
export function signInStart(provider: AuthProvider, req: StartRequest): string {
  const query = req.client === 'web' ? 'client=web' : `client=${req.client}&challenge=${req.challenge}&state=${req.state}`;
  return `${startPath(provider)}?${query}`;
}

export type AppCallback = { ok: true; code: string } | { ok: false; problem: SignInProblem };

/** null: not our callback, or the answer to another sign-in. Written without `URL`, which React Native only has in part. */
export function parseAppCallback(url: string, expectedState: string): AppCallback | null {
  if (!url.startsWith(`${APP_CALLBACK}?`)) return null;
  const query = new Map<string, string>();
  for (const part of url.slice(APP_CALLBACK.length + 1).split('#')[0].split('&')) {
    const eq = part.indexOf('=');
    // Only plain values are ever sent: nothing to decode.
    if (eq > 0 && !query.has(part.slice(0, eq))) query.set(part.slice(0, eq), part.slice(eq + 1));
  }
  if (!isKey(expectedState) || query.get('state') !== expectedState) return null;
  const code = query.get('code');
  if (isKey(code)) return { ok: true, code };
  const error = query.get('error');
  return { ok: false, problem: isSignInResult(error) && error !== 'ok' ? error : 'failed' };
}
