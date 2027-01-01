// Signing in on a phone (ADR-0059): the trip through the system's browser, the token, and the shared AccountStore with both.
//
// verifier and state are made here and kept as a secret, because Android may end the app while the browser is in front. The answer of the
// browser only counts with that state, and the code in it is worth nothing without the verifier.

import type { NeonTagSignInSpec } from '../../modules/neontag-native/src';
import {
  APP_SCHEME,
  AccountStore,
  EXCHANGE_PATH,
  accountView,
  isAuthProvider,
  isKey,
  offeredProviders,
  parseAppCallback,
  parseExchangeResponse,
  signInStart,
  type AccountPorts,
  type AccountView,
  type AuthProvider,
  type HttpAnswer,
  type KeyValueStorage,
  type SignInResult,
} from '../logic';
import { accountRequest } from './request';

export const PENDING_SECRET = 'neontag.signin';
export const TOKEN_SECRET = 'neontag.account.token';
/** The iPhone's Keychain outlives the app; the key-value store does not. */
export const INSTALLED_KEY = 'neontag.installed';
const PENDING_MS = 15 * 60_000;
/** Back in the app without an answer: after this long the buttons work again. */
export const RETURN_WAIT_MS = 2000;

interface Pending {
  server: string;
  provider: AuthProvider;
  verifier: string;
  state: string;
  at: number;
}

interface AccountDeps extends Pick<AccountPorts, 'settings' | 'adopt'> {
  native: NeonTagSignInSpec;
  storage: KeyValueStorage;
  /** `https://host`, where the token belongs. */
  server: string;
  client: 'ios' | 'android';
}

function parse(json: string | null): Record<string, unknown> {
  try {
    const o: unknown = JSON.parse(json ?? 'null');
    return typeof o === 'object' && o !== null ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What went wrong with the exchange, in the words of a sign-in. */
function exchangeProblem({ status, body }: HttpAnswer): SignInResult {
  if (status === 429) return 'busy';
  if (status >= 500) return 'unavailable';
  return typeof body === 'object' && body !== null && (body as { error?: unknown }).error === 'CODE_INVALID' ? 'expired' : 'failed';
}

export class Account {
  readonly store: AccountStore;
  /** With which button a sign-in is under way; then the buttons wait. */
  signingIn: AuthProvider | null = null;
  /** Told how each sign-in ended. */
  onResult: ((result: SignInResult, provider: AuthProvider) => void) | null = null;

  private readonly request: AccountPorts['request'];
  private pending: Pending | null;
  private token: string | null;
  private exchanging = false;
  private returnTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: AccountDeps) {
    const { native, storage, server } = deps;
    if (storage.getItem(INSTALLED_KEY) === null) {
      native.removeSecret(PENDING_SECRET);
      native.removeSecret(TOKEN_SECRET);
      storage.setItem(INSTALLED_KEY, '1');
    }
    this.pending = this.readPending();
    const secret = native.getSecret(TOKEN_SECRET);
    const saved = parse(secret);
    this.token = saved.server === server && isKey(saved.token) ? saved.token : null;
    // Of another server: it is never sent to this one.
    if (secret !== null && !this.token) native.removeSecret(TOKEN_SECRET);

    this.request = accountRequest(server, () => this.token);
    this.store = new AccountStore({
      request: this.request,
      storage,
      settings: deps.settings,
      adopt: (patch) => {
        deps.adopt(patch);
        this.changed();
      },
      hasToken: () => this.token !== null,
      dropToken: () => this.setToken(null),
    });
    this.store.subscribe(() => this.changed());
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.returnTimer) clearTimeout(this.returnTimer);
    this.store.dispose();
    this.listeners.clear();
  }

  /** What the screens show. `inRoom`: also on the way into one. */
  view(inRoom: boolean): AccountView {
    const view = accountView(this.store.state, inRoom);
    if (view.kind !== 'sign-in') return view;
    const providers = offeredProviders(this.store.state.options, this.deps.client);
    return providers.length > 0 ? { kind: 'sign-in', providers } : { kind: 'none' };
  }

  // --- the trip ----------------------------------------------------------------------------------------------

  async signIn(provider: AuthProvider): Promise<void> {
    if (this.signingIn) return;
    const { native, server, client } = this.deps;
    const verifier = native.randomKey();
    const state = native.randomKey();
    const challenge = native.challengeOf(verifier);
    if (![verifier, state, challenge].every(isKey)) {
      this.onResult?.('failed', provider);
      return;
    }
    const pending: Pending = { server, provider, verifier, state, at: Date.now() };
    this.pending = pending;
    // Not stored: it still works as long as the app is not ended.
    native.setSecret(PENDING_SECRET, JSON.stringify(pending));
    this.setSigningIn(provider);
    let url: string | null = null;
    let opened = true;
    try {
      url = await native.open(server + signInStart(provider, { client, challenge, state }), APP_SCHEME);
    } catch (e) {
      console.warn('The browser for signing in did not open', e);
      opened = false;
    }
    if (this.disposed || this.pending !== pending) return;
    // The browser is in front now; answer() or appReturned() goes on.
    if (opened && client === 'android' && !url) return;
    if (url && (await this.answer(url))) return;
    this.end(!opened || url ? 'failed' : 'cancelled', pending);
  }

  /** An answer may come: the app was ended while the browser was in front. */
  get expectsAnswer(): boolean {
    return this.pending !== null;
  }

  /** An address that the system gave to the app. False: not the answer to our sign-in. */
  async answer(url: string): Promise<boolean> {
    const pending = this.pending;
    if (!pending || this.disposed) return false;
    const answer = parseAppCallback(url, pending.state);
    if (!answer) return false;
    if (this.returnTimer) clearTimeout(this.returnTimer);
    // Each answer counts once.
    this.forgetPending();
    if (Date.now() - pending.at > PENDING_MS) {
      this.end('expired', pending);
      return true;
    }
    if (!answer.ok) {
      this.end(answer.problem, pending);
      return true;
    }
    this.exchanging = true;
    this.setSigningIn(pending.provider);
    const result = await this.exchange(answer.code, pending.verifier);
    this.exchanging = false;
    if (!this.disposed) this.end(result, pending);
    return true;
  }

  /** The app is in front again. */
  appReturned(): void {
    if (this.deps.client !== 'android' || !this.signingIn || this.exchanging) return;
    if (this.returnTimer) clearTimeout(this.returnTimer);
    // The answer comes right after this, if the player did not just close the browser. A late one still counts.
    this.returnTimer = setTimeout(() => {
      if (!this.exchanging) this.setSigningIn(null);
    }, RETURN_WAIT_MS);
  }

  private async exchange(code: string, verifier: string): Promise<SignInResult> {
    let answer: HttpAnswer;
    try {
      answer = await this.request('POST', EXCHANGE_PATH, { code, verifier });
    } catch {
      return 'unavailable';
    }
    const signedIn = answer.status === 200 ? parseExchangeResponse(answer.body) : null;
    if (!signedIn) return exchangeProblem(answer);
    // The app went to another server meanwhile.
    if (this.disposed) return 'failed';
    this.setToken(signedIn.token);
    await this.store.signedIn(signedIn.account);
    return 'ok';
  }

  private end(result: SignInResult, { provider }: Pending): void {
    this.forgetPending();
    this.setSigningIn(null);
    this.onResult?.(result, provider);
  }

  // --- secrets -----------------------------------------------------------------------------------------------

  private readPending(): Pending | null {
    const raw = this.deps.native.getSecret(PENDING_SECRET);
    if (raw === null) return null;
    const { server, provider, verifier, state, at } = parse(raw);
    const known = server === this.deps.server && isAuthProvider(provider) && isKey(verifier) && isKey(state) && typeof at === 'number';
    if (known && Math.abs(Date.now() - at) <= PENDING_MS) return { server, provider, verifier, state, at };
    this.deps.native.removeSecret(PENDING_SECRET);
    return null;
  }

  private forgetPending(): void {
    if (!this.pending) return;
    this.pending = null;
    this.deps.native.removeSecret(PENDING_SECRET);
  }

  /** Not stored: signed in until the app is closed. */
  private setToken(token: string | null): void {
    const { native, server } = this.deps;
    this.token = token;
    if (token) native.setSecret(TOKEN_SECRET, JSON.stringify({ server, token }));
    else native.removeSecret(TOKEN_SECRET);
  }

  private setSigningIn(provider: AuthProvider | null): void {
    this.signingIn = provider;
    this.changed();
  }

  private changed(): void {
    for (const cb of [...this.listeners]) cb();
  }
}
