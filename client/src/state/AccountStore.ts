// What the app knows about the player's account (ADR-0059). Shared by the web app and the phone apps: no browser API, everything comes
// through AccountPorts. CONTRACT FILE for the builders of both.
//
// - Nothing here can hold up the game. Without an answer the last known state stays, and the local settings always count.
// - The name and the character live in LocalSettings as before. The account is a copy that follows the player to another phone.

import {
  ACCOUNT_PATH,
  OPTIONS_PATH,
  SIGN_OUT_PATH,
  isAuthProvider,
  parseAccount,
  parseAuthOptions,
  parseDeleteResponse,
  type AccountProfile,
  type AuthOptions,
  type AuthProvider,
  type ProfilePatch,
  type Revocation,
  type SavedProfile,
} from '../../../shared/account';
import type { LocalSettings } from '../types';
import type { KeyValueStorage } from './roomSession';

export const ACCOUNT_STORAGE_KEY = 'neontag.account';
/** Typing a name makes one request, not sixteen. */
export const PROFILE_SAVE_DELAY_MS = 1500;

export interface HttpAnswer {
  status: number;
  /** Parsed JSON; null when the answer is not JSON (an older server sends its start page). */
  body: unknown;
}

export interface AccountPorts {
  /**
   * One request to the game server, with the cookie (web) or the bearer token (apps). Rejects when there is no answer within about 10 s.
   * Web: fetch() in its default mode 'cors'; with 'same-origin' the browser sends `Origin: null` because of our referrer policy.
   */
  request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: object): Promise<HttpAnswer>;
  storage: KeyValueStorage | null;
  settings(): Pick<LocalSettings, 'name' | 'look'>;
  /** Writes what the account has into the local settings and shows it. Must not call AccountStore.edited(). */
  adopt(patch: Partial<Pick<LocalSettings, 'name' | 'look'>>): void;
  /** Apps: is there a token for this server? Leave out on the web, where only the server can see the cookie. */
  hasToken?(): boolean;
  /** Apps: delete the token on this phone. */
  dropToken?(): void;
}

export interface AccountState {
  /** null: not asked yet, no answer, or an older server. */
  options: AuthOptions | null;
  /** The signed-in account as far as known, also while the server does not answer. null: guest. */
  account: { provider: AuthProvider } | null;
  /** A change of name or character is not in the account yet. */
  unsaved: boolean;
}

type Field = keyof SavedProfile;
const FIELDS: readonly Field[] = ['name', 'look'];

interface Stored {
  provider: AuthProvider;
  dirty: Field[];
}

function readStored(storage: KeyValueStorage | null): Stored | null {
  try {
    const o = JSON.parse(storage?.getItem(ACCOUNT_STORAGE_KEY) ?? 'null') as Record<string, unknown> | null;
    if (!o || typeof o !== 'object' || !isAuthProvider(o.provider)) return null;
    const dirty = Array.isArray(o.dirty) ? o.dirty : [];
    return { provider: o.provider, dirty: FIELDS.filter((f) => dirty.includes(f)) };
  } catch {
    return null;
  }
}

/** The local settings in the account's terms. */
function localProfile(s: Pick<LocalSettings, 'name' | 'look'>): SavedProfile {
  return { name: s.name.trim() || null, look: s.look };
}

/**
 * Who wins: a change made on this phone that the account does not have yet, then the account, then (nothing saved there) this phone.
 * `dirty` is empty right after signing in: the account's name then replaces the guest's.
 */
export function reconcile(server: SavedProfile, local: SavedProfile, dirty: readonly Field[]): { adopt: ProfilePatch; upload: ProfilePatch } {
  const adopt: ProfilePatch = {};
  const upload: ProfilePatch = {};
  const one = <F extends Field>(f: F): void => {
    if (server[f] === local[f]) return;
    if (dirty.includes(f) || server[f] === null) upload[f] = local[f];
    else adopt[f] = server[f];
  };
  FIELDS.forEach(one);
  return { adopt, upload };
}

export class AccountStore {
  private options: AuthOptions | null = null;
  private stored: Stored | null;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Raised when the account changes: answers to older requests do not count any more. */
  private epoch = 0;
  private edits = 0;
  private refreshing: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly ports: AccountPorts) {
    this.stored = readStored(ports.storage);
    if (this.stored && ports.hasToken?.() === false) this.forget();
  }

  get state(): AccountState {
    const account = this.stored && this.options?.status !== 'off' ? { provider: this.stored.provider } : null;
    return { options: this.options, account, unsaved: account !== null && (this.stored?.dirty.length ?? 0) > 0 };
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.disposed = true;
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.listeners.clear();
  }

  /**
   * Asks the server what it offers and who is signed in. Call it when the game connection opens (the server is awake then) and, on the
   * web, when the page is shown again: an installed iPhone app may come back from Apple without a new page load. Never rejects.
   */
  refresh(): Promise<void> {
    this.refreshing ??= this.load().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** A sign-in has just worked. Apps: with the account of the exchange, after the token is stored. Web: null, the server is asked. */
  async signedIn(account: AccountProfile | null): Promise<boolean> {
    this.forget();
    if (account) {
      this.accept(account);
      void this.push();
      return true;
    }
    // A refresh that is under way may have been answered before the cookie was there.
    await this.refreshing;
    await this.refresh();
    return this.stored !== null;
  }

  /** The player changed the name or the character on this phone (already in the local settings). Guests: does nothing. */
  edited(...fields: Field[]): void {
    if (!this.stored) return;
    this.edits++;
    this.save({ ...this.stored, dirty: FIELDS.filter((f) => fields.includes(f) || this.stored?.dirty.includes(f)) });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.push();
    }, PROFILE_SAVE_DELAY_MS);
  }

  /** false: no answer. Then the web app is still signed in, because only the server can delete its cookie. Apps always succeed. */
  async signOut(): Promise<boolean> {
    let gone = false;
    try {
      const { status } = await this.ports.request('POST', SIGN_OUT_PATH, {});
      gone = status === 204 || status === 401;
    } catch {
      // No connection.
    }
    if (!gone && !this.ports.dropToken) return false;
    this.signedOut();
    return true;
  }

  /** null: not deleted, try again later. Afterwards the player is a guest; name and character stay on this phone. */
  async deleteAccount(): Promise<Revocation | null> {
    try {
      const answer = await this.ports.request('DELETE', ACCOUNT_PATH, { confirm: true });
      const done = answer.status === 200 ? parseDeleteResponse(answer.body) : null;
      if (answer.status === 401) this.signedOut();
      if (!done) return null;
      this.signedOut();
      return done.revocation;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async load(): Promise<void> {
    const epoch = this.epoch;
    try {
      const offer = await this.ports.request('GET', OPTIONS_PATH);
      if (this.disposed) return;
      // A busy or broken server says nothing about sign-in: what was known stays.
      if (offer.status === 429 || offer.status >= 500) return;
      this.options = offer.status === 200 ? parseAuthOptions(offer.body) : null;
      this.changed();
      if (this.options?.status !== 'ready' || this.ports.hasToken?.() === false) return;
      const edits = this.edits;
      const me = await this.ports.request('GET', ACCOUNT_PATH);
      // Signed in or out, or typed meanwhile: this answer is old.
      if (epoch !== this.epoch || edits !== this.edits) return;
      if (me.status === 401) {
        this.signedOut();
        return;
      }
      const account = me.status === 200 ? parseAccount(me.body) : null;
      if (!account) return;
      this.accept(account);
      await this.push();
    } catch {
      // No answer: what was known stays.
    }
  }

  /** Takes over what the account has; what it lacks or what was changed here stays marked for push(). */
  private accept(account: AccountProfile): void {
    const { adopt, upload } = reconcile(account, localProfile(this.ports.settings()), this.stored?.dirty ?? []);
    this.save({ provider: account.provider, dirty: FIELDS.filter((f) => f in upload) });
    const patch: Partial<Pick<LocalSettings, 'name' | 'look'>> = {};
    if (typeof adopt.name === 'string') patch.name = adopt.name;
    if (typeof adopt.look === 'number') patch.look = adopt.look;
    if (Object.keys(patch).length > 0) this.ports.adopt(patch);
  }

  private async push(): Promise<void> {
    const dirty = this.stored?.dirty ?? [];
    if (dirty.length === 0) return;
    const epoch = this.epoch;
    const edits = this.edits;
    const local = localProfile(this.ports.settings());
    const patch: ProfilePatch = {};
    if (dirty.includes('name')) patch.name = local.name;
    if (dirty.includes('look')) patch.look = local.look;
    try {
      const { status } = await this.ports.request('PATCH', ACCOUNT_PATH, patch);
      if (epoch !== this.epoch) return;
      if (status === 401) this.signedOut();
      // Changed again meanwhile: the running timer sends the newer value.
      else if (status === 200 && edits === this.edits && this.stored) this.save({ ...this.stored, dirty: [] });
    } catch {
      // Stays marked; the next refresh sends it.
    }
  }

  private save(next: Stored): void {
    this.stored = next;
    try {
      this.ports.storage?.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: known until the app is closed.
    }
    this.changed();
  }

  private signedOut(): void {
    this.ports.dropToken?.();
    this.forget();
  }

  private forget(): void {
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stored = null;
    try {
      this.ports.storage?.removeItem(ACCOUNT_STORAGE_KEY);
    } catch {
      // Storage blocked.
    }
    this.changed();
  }

  private changed(): void {
    for (const cb of [...this.listeners]) cb();
  }
}
