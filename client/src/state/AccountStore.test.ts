import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_STORAGE_KEY, AccountStore, PROFILE_SAVE_DELAY_MS, reconcile, type AccountPorts, type HttpAnswer } from './AccountStore';

const READY = { v: 1, status: 'ready', providers: ['apple', 'google'] };

/** A server with one account, and a phone. */
function setup(opts: { app?: boolean; stored?: string } = {}) {
  const items = new Map<string, string>(opts.stored ? [[ACCOUNT_STORAGE_KEY, opts.stored]] : []);
  const phone = { name: 'Guest', look: null as number | null, token: opts.app ? 'new' : null, adopted: 0 };
  const server = { options: READY as unknown, online: true, signedIn: true, account: { provider: 'apple', name: null as string | null, look: null as number | null } };
  const calls: string[] = [];
  let gate: Promise<void> | null = null;
  const ports: AccountPorts = {
    async request(method, path, body): Promise<HttpAnswer> {
      calls.push(`${method} ${path}${method === 'PATCH' ? ` ${JSON.stringify(body)}` : ''}`);
      const answer = ((): HttpAnswer => {
        if (path === '/api/auth/options') return { status: 200, body: server.options };
        if (!server.signedIn) return { status: 401, body: { error: 'NOT_SIGNED_IN' } };
        if (path === '/api/auth/signout') return { status: 204, body: null };
        if (method === 'DELETE') return { status: 200, body: { revocation: 'done' } };
        if (method === 'PATCH') Object.assign(server.account, body);
        return { status: 200, body: { account: { ...server.account } } };
      })();
      if (gate) await gate;
      if (!server.online) throw new Error('offline');
      return answer;
    },
    storage: { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v), removeItem: (k) => void items.delete(k) },
    settings: () => phone,
    adopt: (p) => {
      phone.adopted++;
      Object.assign(phone, p);
    },
    ...(opts.app && { hasToken: () => phone.token !== null, dropToken: () => void (phone.token = null) }),
  };
  const store = new AccountStore(ports);
  return { store, phone, server, calls, items, hold: (p: Promise<void> | null) => void (gate = p) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('reconcile', () => {
  it('this phone\'s change, then the account, then what this phone has', () => {
    const server = { name: 'Ana', look: null };
    expect(reconcile(server, { name: 'Guest', look: 3 }, [])).toEqual({ adopt: { name: 'Ana' }, upload: { look: 3 } });
    expect(reconcile(server, { name: 'Guest', look: 3 }, ['name'])).toEqual({ adopt: {}, upload: { name: 'Guest', look: 3 } });
    expect(reconcile(server, { name: 'Ana', look: null }, ['name'])).toEqual({ adopt: {}, upload: {} });
  });
});

describe('AccountStore', () => {
  it('has no sign-in with an older server, or when it is off', async () => {
    const s = setup();
    s.server.options = null;
    await s.store.refresh();
    expect(s.store.state).toEqual({ options: null, account: null, unsaved: false });
    s.server.options = { v: 1, status: 'off', providers: [] };
    await s.store.refresh();
    expect(s.calls).toEqual(['GET /api/auth/options', 'GET /api/auth/options']);
  });

  it('a new account gets the guest\'s name and character', async () => {
    const s = setup();
    s.phone.look = 4;
    expect(await s.store.signedIn(null)).toBe(true);
    expect(s.server.account).toMatchObject({ name: 'Guest', look: 4 });
    expect(s.store.state).toMatchObject({ account: { provider: 'apple' }, unsaved: false });
    expect(s.phone.adopted).toBe(0);
  });

  it('another phone gets what the account has', async () => {
    const s = setup({ app: true });
    s.server.account.name = 'Ana';
    s.server.account.look = 2;
    await s.store.signedIn({ provider: 'apple', name: 'Ana', look: 2 });
    expect(s.phone).toMatchObject({ name: 'Ana', look: 2, token: 'new' });
    expect(s.calls).toEqual([]);
  });

  it('saves a typed name once, and later when there was no connection', async () => {
    const s = setup();
    await s.store.signedIn(null);
    s.calls.length = 0;
    for (const name of ['K', 'Ki', 'Kim']) {
      s.phone.name = name;
      s.store.edited('name');
    }
    s.server.online = false;
    await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DELAY_MS);
    expect(s.calls).toEqual(['PATCH /api/account {"name":"Kim"}']);
    expect(s.store.state.unsaved).toBe(true);
    s.server.online = true;
    s.server.account.name = 'Old';
    await s.store.refresh();
    expect(s.server.account.name).toBe('Kim');
    expect(s.phone.name).toBe('Kim');
    expect(s.store.state.unsaved).toBe(false);
  });

  it('does not put an old name over one that is being typed', async () => {
    const s = setup();
    await s.store.signedIn(null);
    let open = (): void => undefined;
    s.hold(new Promise<void>((r) => (open = r)));
    const refresh = s.store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    s.hold(null);
    open();
    s.phone.name = 'Typed';
    s.store.edited('name');
    await refresh;
    expect(s.phone.name).toBe('Typed');
  });

  it('stays signed in without an answer and ends with a 401', async () => {
    const s = setup({ app: true, stored: '{"provider":"google","dirty":[]}' });
    s.server.online = false;
    await s.store.refresh();
    expect(s.store.state.account).toEqual({ provider: 'google' });
    s.server.online = true;
    s.server.signedIn = false;
    await s.store.refresh();
    expect(s.store.state.account).toBeNull();
    expect(s.phone.token).toBeNull();
    expect(s.items.size).toBe(0);
  });

  it('a 401 for the old token does not end a new sign-in', async () => {
    const s = setup({ app: true, stored: '{"provider":"google","dirty":[]}' });
    await s.store.refresh();
    s.server.signedIn = false;
    let open = (): void => undefined;
    s.hold(new Promise<void>((r) => (open = r)));
    const old = s.store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    await s.store.signedIn({ provider: 'apple', name: 'Guest', look: null });
    open();
    await old;
    expect(s.store.state.account).toEqual({ provider: 'apple' });
    expect(s.phone.token).toBe('new');
  });

  it('signs out: the web app needs the server, the phone apps do not', async () => {
    const web = setup();
    await web.store.signedIn(null);
    web.server.online = false;
    expect(await web.store.signOut()).toBe(false);
    expect(web.store.state.account).not.toBeNull();
    web.server.online = true;
    expect(await web.store.signOut()).toBe(true);
    expect(web.store.state.account).toBeNull();

    const app = setup({ app: true, stored: '{"provider":"apple","dirty":["name"]}' });
    app.server.online = false;
    expect(await app.store.signOut()).toBe(true);
    expect(app.phone).toMatchObject({ token: null, name: 'Guest' });
  });

  it('deletes the account', async () => {
    const s = setup();
    await s.store.signedIn(null);
    s.server.online = false;
    expect(await s.store.deleteAccount()).toBeNull();
    expect(s.store.state.account).not.toBeNull();
    s.server.online = true;
    expect(await s.store.deleteAccount()).toBe('done');
    expect(s.store.state.account).toBeNull();
    expect(s.phone.name).toBe('Guest');
  });

  it('guests and broken storage send nothing', async () => {
    const s = setup({ stored: '{"provider":"x"}' });
    s.store.edited('name');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.calls).toEqual([]);
    const noToken = setup({ app: true, stored: '{"provider":"apple","dirty":[]}' });
    noToken.phone.token = null;
    expect(new AccountStore({ request: () => Promise.reject(new Error()), storage: null, settings: () => noToken.phone, adopt: () => undefined }).state.account).toBeNull();
  });
});
