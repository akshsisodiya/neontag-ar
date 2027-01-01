// Accounts in memory: only for tests (DATABASE_URL=memory: with the test hooks).

import { randomUUID } from 'node:crypto';
import type { AuthProvider, ProfilePatch } from '../../shared/account';
import type { AccountStorage, Identity, NewSession, RevocationOrder, SessionKind, StoredAccount, StoredSession } from './storage';

interface Account extends StoredAccount {
  subject: string;
  appleToken: Buffer | null;
  createdAt: number;
}
interface Session {
  accountId: string;
  kind: SessionKind;
  lastUsedAt: number;
  expiresAt: number;
}

const visible = ({ id, provider, name, look }: Account): StoredAccount => ({ id, provider, name, look });

export class MemoryStorage implements AccountStorage {
  readonly ready = true;
  private readonly accounts = new Map<string, Account>();
  private readonly sessions = new Map<string, Session>();
  private orders: Array<RevocationOrder & { subjectHash: string; nextTryAt: number }> = [];
  private nextOrder = 1;

  async signIn(who: Identity, now: number, session?: NewSession & { replaces: Buffer | null }): Promise<StoredAccount> {
    let a = this.bySubject(who.provider, who.subject);
    if (!a) {
      a = { id: randomUUID(), provider: who.provider, subject: who.subject, name: null, look: null, appleToken: null, createdAt: now };
      this.accounts.set(a.id, a);
    }
    a.appleToken = who.appleToken ?? a.appleToken;
    const hash = who.subjectHash?.toString('hex');
    this.orders = this.orders.filter((o) => o.subjectHash !== hash);
    if (session) {
      if (session.replaces) await this.deleteSession(session.replaces);
      await this.addSession(a.id, session, now);
    }
    return visible(a);
  }

  async addSession(accountId: string, session: NewSession, now: number): Promise<StoredAccount | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    const key = session.tokenHash.toString('hex');
    this.sessions.set(key, { accountId, kind: session.kind, lastUsedAt: now, expiresAt: session.expiresAt });
    const others = [...this.sessions].filter(([k, s]) => s.accountId === accountId && k !== key).sort((x, y) => y[1].lastUsedAt - x[1].lastUsedAt);
    for (const [k] of others.slice(session.max - 1)) this.sessions.delete(k);
    return visible(a);
  }

  async findSession(tokenHash: Buffer, kind: SessionKind, now: number): Promise<StoredSession | null> {
    const s = this.sessions.get(tokenHash.toString('hex'));
    const a = s && s.kind === kind && s.expiresAt > now ? this.accounts.get(s.accountId) : undefined;
    return s && a ? { account: visible(a), lastUsedAt: s.lastUsedAt } : null;
  }

  async touchSession(tokenHash: Buffer, now: number, expiresAt: number): Promise<void> {
    const s = this.sessions.get(tokenHash.toString('hex'));
    if (s) Object.assign(s, { lastUsedAt: now, expiresAt });
  }

  async deleteSession(tokenHash: Buffer): Promise<void> {
    this.sessions.delete(tokenHash.toString('hex'));
  }

  async updateProfile(accountId: string, patch: ProfilePatch): Promise<StoredAccount | null> {
    const a = this.accounts.get(accountId);
    if (!a) return null;
    if (patch.name !== undefined) a.name = patch.name;
    if (patch.look !== undefined) a.look = patch.look;
    return visible(a);
  }

  async deleteAccount(accountId: string, subjectHash: (subject: string) => Buffer, now: number, nextTryAt: number): Promise<{ order: RevocationOrder | null } | false> {
    const a = this.accounts.get(accountId);
    if (!a) return false;
    this.remove(a);
    if (!a.appleToken) return { order: null };
    const order = { id: String(this.nextOrder++), token: a.appleToken, createdAt: now, attempts: 1 };
    this.orders.push({ ...order, subjectHash: subjectHash(a.subject).toString('hex'), nextTryAt });
    return { order };
  }

  async deleteBySubject(provider: AuthProvider, subject: string, before: number): Promise<string | null> {
    const a = this.bySubject(provider, subject);
    if (!a || a.createdAt > before) return null;
    this.remove(a);
    return a.id;
  }

  async claimRevocations(now: number, limit: number, nextTryAt: (attempts: number) => number): Promise<RevocationOrder[]> {
    const due = this.orders.filter((o) => o.nextTryAt <= now).sort((a, b) => a.nextTryAt - b.nextTryAt).slice(0, limit);
    for (const o of due) o.nextTryAt = nextTryAt(++o.attempts);
    return due.map(({ id, token, createdAt, attempts }) => ({ id, token, createdAt, attempts }));
  }

  async deleteRevocation(id: string): Promise<void> {
    this.orders = this.orders.filter((o) => o.id !== id);
  }

  async deleteExpiredSessions(now: number): Promise<number> {
    const dead = [...this.sessions].filter(([, s]) => s.expiresAt <= now);
    for (const [k] of dead) this.sessions.delete(k);
    return dead.length;
  }

  async close(): Promise<void> {}

  private bySubject(provider: AuthProvider, subject: string): Account | undefined {
    return [...this.accounts.values()].find((a) => a.provider === provider && a.subject === subject);
  }

  private remove(a: Account): void {
    this.accounts.delete(a.id);
    for (const [k, s] of this.sessions) if (s.accountId === a.id) this.sessions.delete(k);
  }
}
