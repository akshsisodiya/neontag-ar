// Where the resume session {code, playerId, token} is kept (SPEC §7.1, ADR-0039):
//  - sessionStorage: this window's copy; survives a reload.
//  - localStorage: the relaunch copy with the time the server was last heard; lets an installed app that was
//    closed or killed take its slot back within the reconnect grace period.
// A window holds a Web Lock for its slot while it is in a room. The browser frees it when the window goes away, however
// that happens, so another window can tell a slot that is still in use from one that was left behind.

import { RECONNECT_GRACE_MS } from '../../../shared/constants';
import { isValidRoomCode } from '../../../shared/rules';

export const SESSION_STORAGE_KEY = 'neontag.session';
/** The relaunch copy (localStorage). */
export const RELAUNCH_STORAGE_KEY = 'neontag.session.last';

export interface StoredSession {
  code: string;
  playerId: string;
  token: string;
}

export interface RelaunchSession extends StoredSession {
  /** When this device last heard from the server while in the room (Date.now()). */
  lastConnectedAt: number;
}

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function defaultSessionStorage(): KeyValueStorage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    // Storage blocked (privacy mode, sandboxed iframe).
    return null;
  }
}

export function defaultRelaunchStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function isShortString(x: unknown, max: number): x is string {
  return typeof x === 'string' && x.length > 0 && x.length <= max;
}

function readRecord(storage: KeyValueStorage | null, key: string): Record<string, unknown> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseSession(v: Record<string, unknown> | null): StoredSession | null {
  if (!v) return null;
  const { code, playerId, token } = v;
  if (typeof code !== 'string' || !isValidRoomCode(code)) return null;
  if (!isShortString(playerId, 128) || !isShortString(token, 512)) return null;
  return { code, playerId, token };
}

function write(storage: KeyValueStorage | null, key: string, value: StoredSession): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Quota / blocked storage: resuming later will not work, everything else does.
  }
}

function remove(storage: KeyValueStorage | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Storage unavailable: nothing stored either.
  }
}

export function sameSlot(a: StoredSession, b: StoredSession): boolean {
  return a.code === b.code && a.playerId === b.playerId;
}

/** Reads and validates this window's session (null when missing or malformed). */
export function readSession(storage: KeyValueStorage | null): StoredSession | null {
  return parseSession(readRecord(storage, SESSION_STORAGE_KEY));
}

export function writeSession(storage: KeyValueStorage | null, session: StoredSession): void {
  write(storage, SESSION_STORAGE_KEY, session);
}

export function removeSession(storage: KeyValueStorage | null): void {
  remove(storage, SESSION_STORAGE_KEY);
}

/** The relaunch copy while the server can still hold the slot. A copy that is too old or unreadable is deleted. */
export function readRelaunch(storage: KeyValueStorage | null, now: number): StoredSession | null {
  const v = readRecord(storage, RELAUNCH_STORAGE_KEY);
  const session = parseSession(v);
  const at = v?.lastConnectedAt;
  // A time in the future (the clock was set back) says nothing about the age, unless it is only a little off.
  if (session && typeof at === 'number' && Math.abs(now - at) < RECONNECT_GRACE_MS) return session;
  remove(storage, RELAUNCH_STORAGE_KEY);
  return null;
}

export function writeRelaunch(storage: KeyValueStorage | null, session: StoredSession, lastConnectedAt: number): void {
  const value: RelaunchSession = { ...session, lastConnectedAt };
  write(storage, RELAUNCH_STORAGE_KEY, value);
}

/** Deletes the relaunch copy, unless another window has stored its own slot there. */
export function removeRelaunch(storage: KeyValueStorage | null, session: StoredSession): void {
  const stored = parseSession(readRecord(storage, RELAUNCH_STORAGE_KEY));
  if (!stored || sameSlot(stored, session)) remove(storage, RELAUNCH_STORAGE_KEY);
}

// -------------------------------------------------------------------------------------------------------------
// One window per slot
// -------------------------------------------------------------------------------------------------------------

/** 'busy': another window of this browser holds the slot. 'unsupported': it cannot be told. */
export type SlotClaim = 'held' | 'busy' | 'unsupported';

export interface SlotLock {
  /** Takes the lock of a slot, waiting up to `waitMs` for it; gives up any other slot this window holds. */
  claim(session: StoredSession, waitMs: number): Promise<SlotClaim>;
  release(): void;
}

type LockRequester = Pick<LockManager, 'request'>;

export class WebSlotLock implements SlotLock {
  private key: string | null = null;
  private current: Promise<SlotClaim> | null = null;
  private letGo: (() => void) | null = null;

  constructor(private readonly locks: LockRequester) {}

  claim(session: StoredSession, waitMs: number): Promise<SlotClaim> {
    const key = `${SESSION_STORAGE_KEY}:${session.code}:${session.playerId}`;
    if (this.key === key && this.current) return this.current;
    this.release();
    this.key = key;
    const abort = new AbortController();
    let free = (): void => undefined;
    const done = new Promise<void>((resolve) => (free = resolve));
    const mine = (): void => {
      abort.abort();
      free();
    };
    this.letGo = mine;
    const claim = new Promise<SlotClaim>((resolve) => {
      let granted = false;
      const timer = setTimeout(() => abort.abort(), waitMs);
      const fail = (err: unknown): void => {
        clearTimeout(timer);
        if (granted) return;
        const waited = abort.signal.aborted;
        // Not held: a later claim of the same slot asks again.
        if (this.letGo === mine) this.release();
        resolve(waited ? 'busy' : 'unsupported');
        if (!waited) console.warn('[neontag] slot lock failed', err);
      };
      try {
        this.locks
          .request(key, { signal: abort.signal }, () => {
            granted = true;
            clearTimeout(timer);
            resolve('held');
            return done;
          })
          .catch(fail);
      } catch (err) {
        fail(err);
      }
    });
    if (this.letGo === mine) this.current = claim;
    return claim;
  }

  release(): void {
    const letGo = this.letGo;
    this.key = null;
    this.current = null;
    this.letGo = null;
    letGo?.();
  }
}

/** Null where the browser has no Web Locks (or the page is not a secure context). */
export function defaultSlotLock(): SlotLock | null {
  try {
    return typeof navigator !== 'undefined' && navigator.locks ? new WebSlotLock(navigator.locks) : null;
  } catch {
    return null;
  }
}
