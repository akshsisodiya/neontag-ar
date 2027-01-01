// Settings of the optional sign-in (ADR-0059). Nothing set = off. A mistake turns sign-in off and never stops the game server.

import { createPrivateKey, type KeyObject } from 'node:crypto';
import { isIP } from 'node:net';

export interface AppleConfig {
  servicesId: string;
  appId: string;
  teamId: string;
  keyId: string;
  privateKey: KeyObject;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
}

export interface AccountConfig {
  /** postgres://... or 'memory:' (test hook). */
  databaseUrl: string;
  /** Scheme and host of the only address where sign-in works. */
  origin: string;
  secret: Buffer;
  apple: AppleConfig | null;
  google: GoogleConfig | null;
  /** Pretended Apple and Google (test hook). */
  testProviderUrl: string | null;
}

export const MEMORY_DATABASE = 'memory:';
const APP_ID = 'com.lightops.app';

const BASE = ['DATABASE_URL', 'AUTH_PUBLIC_ORIGIN', 'AUTH_SECRET'] as const;
const APPLE = ['AUTH_APPLE_SERVICES_ID', 'AUTH_APPLE_TEAM_ID', 'AUTH_APPLE_KEY_ID', 'AUTH_APPLE_PRIVATE_KEY'] as const;
const GOOGLE = ['AUTH_GOOGLE_CLIENT_ID', 'AUTH_GOOGLE_CLIENT_SECRET'] as const;
const OTHER = ['AUTH_APPLE_APP_ID', 'AUTH_TEST_PROVIDER_URL'] as const;

const LOCAL_HTTP = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

function parseOrigin(raw: string, testHooks: boolean): string | null {
  const text = raw.replace(/\/$/, '');
  if (testHooks && LOCAL_HTTP.test(text)) return text;
  try {
    const url = new URL(text);
    // Apple and Google take neither numbers nor bare names, so a phone could never get through.
    const named = url.hostname.includes('.') && isIP(url.hostname) === 0 && !url.hostname.startsWith('[');
    return url.protocol === 'https:' && url.origin === text && (named || testHooks) ? text : null;
  } catch {
    return null;
  }
}

function isPostgresUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === 'postgres:' || url.protocol === 'postgresql:') && url.pathname.length > 1;
  } catch {
    return false;
  }
}

function parseSecret(raw: string): Buffer | null {
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(raw)) return null;
  const bytes = Buffer.from(raw, 'base64'); // reads base64url too
  return bytes.length === 32 ? bytes : null;
}

function parseApplePrivateKey(raw: string): KeyObject | null {
  try {
    const key = createPrivateKey(raw.replace(/\\n/g, '\n'));
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

/** Warnings name the variable and never repeat its value. */
export function parseAccountConfig(env: NodeJS.ProcessEnv): { config: AccountConfig | null; warnings: string[] } {
  const get = (name: string): string => env[name]?.trim() ?? '';
  const anySet = [...BASE, ...APPLE, ...GOOGLE, ...OTHER].some((name) => get(name) !== '');
  if (!anySet) return { config: null, warnings: [] };

  // The test settings let anybody be anybody. The Docker image sets NODE_ENV=production, so there they cannot be switched on at all.
  const testHooks = /^(1|true|yes|on)$/i.test(get('NEONTAG_TEST_HOOKS')) && get('NODE_ENV') !== 'production' && get('RENDER') === '';
  const problems: string[] = [];
  /** The checked value; null = missing or wrong, and noted. */
  const need = <T>(name: string, rule: string, check: (raw: string) => T | null): T | null => {
    const raw = get(name);
    const value = raw === '' ? null : check(raw);
    if (value === null) problems.push(raw === '' ? `${name} is missing` : `${name} is not valid: ${rule}`);
    return value;
  };
  const matching = (re: RegExp) => (raw: string): string | null => (re.test(raw) ? raw : null);

  const databaseUrl = need('DATABASE_URL', 'postgres://user:password@host/database', (raw) =>
    isPostgresUrl(raw) || (testHooks && raw === MEMORY_DATABASE) ? raw : null);
  const origin = need('AUTH_PUBLIC_ORIGIN', 'https:// and a domain name, without a path', (raw) => parseOrigin(raw, testHooks));
  const secret = need('AUTH_SECRET', '32 random bytes as base64 (openssl rand -base64 32)', parseSecret);

  let testProviderUrl: string | null = null;
  const rawTestUrl = get('AUTH_TEST_PROVIDER_URL');
  let testUrlWrong = false;
  if (rawTestUrl !== '') {
    if (testHooks && LOCAL_HTTP.test(rawTestUrl)) testProviderUrl = rawTestUrl;
    else {
      testUrlWrong = true;
      problems.push('AUTH_TEST_PROVIDER_URL is only for tests (NEONTAG_TEST_HOOKS=1, never in production)');
    }
  }

  const wanted = (names: readonly string[]): boolean => names.some((name) => get(name) !== '');
  let apple: AppleConfig | null = null;
  if (wanted([...APPLE, 'AUTH_APPLE_APP_ID'])) {
    const id = /^[A-Za-z0-9.-]{3,255}$/;
    const servicesId = need('AUTH_APPLE_SERVICES_ID', 'the identifier of the Services ID', matching(id));
    const appId = get('AUTH_APPLE_APP_ID') === '' ? APP_ID : need('AUTH_APPLE_APP_ID', 'the bundle id of the app', matching(id));
    const teamId = need('AUTH_APPLE_TEAM_ID', '10 letters and digits', matching(/^[A-Z0-9]{10}$/));
    const keyId = need('AUTH_APPLE_KEY_ID', '10 letters and digits', matching(/^[A-Z0-9]{10}$/));
    const privateKey = need('AUTH_APPLE_PRIVATE_KEY', 'the text of the .p8 file', parseApplePrivateKey);
    if (servicesId && appId && teamId && keyId && privateKey) apple = { servicesId, appId, teamId, keyId, privateKey };
  }
  let google: GoogleConfig | null = null;
  if (wanted(GOOGLE)) {
    const clientId = need('AUTH_GOOGLE_CLIENT_ID', 'the client id', matching(/^[\x21-\x7e]{3,255}$/));
    const clientSecret = need('AUTH_GOOGLE_CLIENT_SECRET', 'the client secret', matching(/^[\x21-\x7e]{3,255}$/));
    if (clientId && clientSecret) google = { clientId, clientSecret };
  }
  if (!wanted(APPLE) && !wanted(GOOGLE)) problems.push('no keys of Apple or Google');

  const complete = databaseUrl !== null && origin !== null && secret !== null && !testUrlWrong && (apple !== null || google !== null);
  const working = [apple && 'Apple', google && 'Google'].filter(Boolean).join(' and ');
  const warnings = problems.map((p) => `Sign-in: ${p}. ${complete ? `Only ${working} works.` : 'Sign-in stays off, the game is not affected.'}`);
  return { config: complete ? { databaseUrl, origin, secret, apple, google, testProviderUrl } : null, warnings };
}
