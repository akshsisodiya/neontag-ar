import { describe, expect, it } from 'vitest';
import {
  APP_CALLBACK,
  offeredProviders,
  parseAccount,
  parseAppCallback,
  parseAuthOptions,
  parseDeleteResponse,
  parseExchangeRequest,
  parseExchangeResponse,
  parseProfilePatch,
  parseStartQuery,
  signInStart,
} from './account';
import { LOOK_COUNT } from './constants';

const A = 'a'.repeat(43);
const B = 'B-_9'.padEnd(43, 'x');

describe('options', () => {
  it('takes only what it knows', () => {
    expect(parseAuthOptions({ v: 1, status: 'ready', providers: ['google', 'apple', 'other', 'google'] })).toEqual({ v: 1, status: 'ready', providers: ['apple', 'google'] });
    expect(parseAuthOptions({ v: 1, status: 'down', providers: ['google'] })?.providers).toEqual([]);
    expect(parseAuthOptions({ v: 2, status: 'ready', providers: ['google'] })?.status).toBe('off');
  });
  it('is nothing for the page of an older server', () => {
    for (const x of [null, '<!doctype html>', [], {}, { v: 1, status: 'ready' }, { v: 1, status: 'x', providers: [] }]) expect(parseAuthOptions(x)).toBeNull();
  });
  it('never offers Google alone on iPhone', () => {
    const google = parseAuthOptions({ v: 1, status: 'ready', providers: ['google'] });
    expect(offeredProviders(google, 'ios')).toEqual([]);
    expect(offeredProviders(google, 'android')).toEqual(['google']);
    expect(offeredProviders(null, 'web')).toEqual([]);
  });
});

describe('profile', () => {
  it('cleans what the account says', () => {
    expect(parseAccount({ account: { provider: 'apple', name: '  Ana\u0000  B ', look: LOOK_COUNT } })).toEqual({ provider: 'apple', name: 'Ana B', look: null });
    expect(parseAccount({ account: { provider: 'x' } })).toBeNull();
    expect(parseAccount({})).toBeNull();
  });
  it('checks a change', () => {
    expect(parseProfilePatch({ name: ' Kim ', look: 2, provider: 'apple' })).toEqual({ name: 'Kim', look: 2 });
    expect(parseProfilePatch({ name: '   ' })).toEqual({ name: null });
    expect(parseProfilePatch({ look: null })).toEqual({ look: null });
    expect(Array.from(parseProfilePatch({ name: '\u{1F600}'.repeat(20) })?.name ?? '')).toHaveLength(16);
    for (const x of [null, [], 'x', {}, { name: 3 }, { look: -1 }, { look: LOOK_COUNT }, { look: 1.5 }, { name: 'x'.repeat(5000) }, { name: 'A', look: '1' }]) {
      expect(parseProfilePatch(x)).toBeNull();
    }
  });
  it('checks the other answers', () => {
    expect(parseDeleteResponse({ revocation: 'pending' })).toEqual({ revocation: 'pending' });
    expect(parseDeleteResponse({ revocation: 'x' })).toBeNull();
    expect(parseExchangeRequest({ code: A, verifier: B })).toEqual({ code: A, verifier: B });
    expect(parseExchangeRequest({ code: A, verifier: `${B}x` })).toBeNull();
    expect(parseExchangeResponse({ token: A, account: { provider: 'google', name: null, look: 0 } })?.account.look).toBe(0);
    expect(parseExchangeResponse({ account: { provider: 'google' } })).toBeNull();
  });
});

describe('the way there and back', () => {
  const get = (url: string) => (name: string) => new URL(url, 'https://x.example').searchParams.get(name);
  it('starts a sign-in', () => {
    const app = { client: 'android', challenge: A, state: B } as const;
    expect(parseStartQuery(get(signInStart('apple', app)))).toEqual(app);
    expect(parseStartQuery(get(signInStart('google', { client: 'web' })))).toEqual({ client: 'web' });
    expect(parseStartQuery(get('/auth/start/apple'))).toBeNull();
    expect(parseStartQuery(get(`/auth/start/apple?client=ios&challenge=${A}`))).toBeNull();
  });
  it('comes back to the app', () => {
    expect(parseAppCallback(`${APP_CALLBACK}?code=${A}&state=${B}`, B)).toEqual({ ok: true, code: A });
    expect(parseAppCallback(`${APP_CALLBACK}?state=${B}&error=cancelled#`, B)).toEqual({ ok: false, problem: 'cancelled' });
    expect(parseAppCallback(`${APP_CALLBACK}?state=${B}&error=ok`, B)).toEqual({ ok: false, problem: 'failed' });
    expect(parseAppCallback(`${APP_CALLBACK}?state=${B}&code=short`, B)).toEqual({ ok: false, problem: 'failed' });
  });
  it('ignores an answer to another sign-in', () => {
    expect(parseAppCallback(`${APP_CALLBACK}?code=${A}&state=${A}`, B)).toBeNull();
    expect(parseAppCallback(`${APP_CALLBACK}?code=${A}`, '')).toBeNull();
    expect(parseAppCallback(`https://x.example/signin?code=${A}&state=${B}`, B)).toBeNull();
  });
});
