// A game server's account endpoints (SPEC §4.8) in a few lines, for tests and pictures of the screens. The real server is used in
// __tests__/account.test.ts.

import type { AccountProfile, AccountStatus, AuthProvider, Revocation } from '../../src/logic';

export class FakeAccounts {
  /** null: a server from before sign-in, which answers everything with its start page. */
  status: AccountStatus | null = null;
  providers: AuthProvider[] = ['apple', 'google'];
  /** The one account; its token is TOKEN. */
  account: AccountProfile = { provider: 'apple', name: null, look: null };
  revocation: Revocation = 'done';
  /** No answer to anything. */
  dead = false;
  /** Requests are answered when this is done. */
  wait: Promise<void> = Promise.resolve();
  readonly calls: Array<{ method: string; path: string; body: unknown; token: string | null }> = [];

  static readonly TOKEN = 't'.repeat(43);
  static readonly CODE = 'c'.repeat(43);

  readonly fetch = async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; text(): Promise<string> }> => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = init.method ?? 'GET';
    const token = init.headers?.Authorization?.replace('Bearer ', '') ?? null;
    const body: unknown = init.body ? JSON.parse(init.body) : null;
    this.calls.push({ method, path, body, token });
    await this.wait;
    if (this.dead) throw new TypeError('Network request failed');
    const [status, answer] = this.answer(method, path, body, token);
    return { status, text: () => Promise.resolve(typeof answer === 'string' ? answer : JSON.stringify(answer)) };
  };

  private answer(method: string, path: string, body: unknown, token: string | null): [number, object | string] {
    if (this.status === null) return [200, '<!doctype html>'];
    if (path === '/api/auth/options') return [200, { v: 1, status: this.status, providers: this.status === 'ready' ? this.providers : [] }];
    if (this.status === 'off') return [404, { error: 'NOT_FOUND' }];
    if (this.status === 'down') return [503, { error: 'UNAVAILABLE' }];
    if (path === '/api/auth/exchange') {
      return (body as { code: string }).code === FakeAccounts.CODE ? [200, { token: FakeAccounts.TOKEN, account: this.account }] : [400, { error: 'CODE_INVALID' }];
    }
    if (path === '/api/auth/signout') return [204, ''];
    if (token !== FakeAccounts.TOKEN) return [401, { error: 'NOT_SIGNED_IN' }];
    if (method === 'DELETE') return [200, { revocation: this.revocation }];
    if (method === 'PATCH') Object.assign(this.account, body);
    return [200, { account: this.account }];
  }
}

/** What the browser hands to the app after the trip: the answer to the address that was opened. */
export function callbackFor(opened: string, answer = `code=${FakeAccounts.CODE}`): string {
  return `com.lightops.app:/signin?state=${/state=([^&]+)/.exec(opened)?.[1]}&${answer}`;
}
