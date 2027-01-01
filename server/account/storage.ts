// What the accounts need from a database. Two implementations: pgStorage.ts (real) and memoryStorage.ts (tests). One test file runs against both.
// Times are epoch ms and come from the caller, so one clock rules.

import type { AuthProvider, ProfilePatch, SavedProfile } from '../../shared/account';

export type SessionKind = 'web' | 'app';

export interface StoredAccount extends SavedProfile {
  id: string;
  provider: AuthProvider;
}

export interface Identity {
  provider: AuthProvider;
  subject: string;
  /** Apple: sealed refresh token, if there was one. */
  appleToken: Buffer | null;
  /** Apple: cancels open orders to withdraw the access. */
  subjectHash: Buffer | null;
}

export interface NewSession {
  tokenHash: Buffer;
  kind: SessionKind;
  expiresAt: number;
  /** Most sessions of one account; the least recently used go. */
  max: number;
}

export interface StoredSession {
  account: StoredAccount;
  lastUsedAt: number;
}

/** A deleted account whose access at Apple is still to be withdrawn. */
export interface RevocationOrder {
  id: string;
  /** Sealed. */
  token: Buffer;
  createdAt: number;
  attempts: number;
}

/** The database does not answer, or is too busy. Everything else that goes wrong is a mistake in the code. */
export class StorageUnavailable extends Error {
  override name = 'StorageUnavailable';
}

export interface AccountStorage {
  /** Does it answer, as far as known? Requests are refused at once while it does not. */
  readonly ready: boolean;
  /** Finds or makes the account. With `session` the browser is signed in in the same step and its old session ends. */
  signIn(who: Identity, now: number, session?: NewSession & { replaces: Buffer | null }): Promise<StoredAccount>;
  /** null: the account is gone. */
  addSession(accountId: string, session: NewSession, now: number): Promise<StoredAccount | null>;
  /** null: unknown, ended or of the other kind. */
  findSession(tokenHash: Buffer, kind: SessionKind, now: number): Promise<StoredSession | null>;
  touchSession(tokenHash: Buffer, now: number, expiresAt: number): Promise<void>;
  deleteSession(tokenHash: Buffer): Promise<void>;
  /** null: the account is gone. */
  updateProfile(accountId: string, patch: ProfilePatch): Promise<StoredAccount | null>;
  /**
   * Deletes the account with its sessions. An account with an Apple token leaves an order, due at `nextTryAt`, with one attempt counted.
   * false: it was gone already.
   */
  deleteAccount(accountId: string, subjectHash: (subject: string) => Buffer, now: number, nextTryAt: number): Promise<{ order: RevocationOrder | null } | false>;
  /** Apple's notices. Accounts made after `before` stay. Returns the id of the deleted account. */
  deleteBySubject(provider: AuthProvider, subject: string, before: number): Promise<string | null>;
  /** Takes up to `limit` orders that are due. They are due again at `nextTryAt(attempts)`, whatever happens to this server. */
  claimRevocations(now: number, limit: number, nextTryAt: (attempts: number) => number): Promise<RevocationOrder[]>;
  deleteRevocation(id: string): Promise<void>;
  deleteExpiredSessions(now: number): Promise<number>;
  close(): Promise<void>;
}
