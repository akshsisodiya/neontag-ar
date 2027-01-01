// Accounts in PostgreSQL (ADR-0059). Runs beside the game server and never holds it up: connects, brings the tables up to date, and while the
// database is away every request is refused at once.

import type { Client, ClientConfig, Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { AuthProvider, ProfilePatch } from '../../shared/account';
import type { Logger } from '../RoomManager';
import { MIGRATIONS, MIGRATIONS_TABLE, MIGRATION_LOCK, type Migration } from './migrations';
import { StorageUnavailable, type AccountStorage, type Identity, type NewSession, type RevocationOrder, type SessionKind, type StoredAccount, type StoredSession } from './storage';

const MAX_CONNECTIONS = 5;
const CONNECT_TIMEOUT_MS = 3000;
const STATEMENT_TIMEOUT_MS = 5000;
/** A migration may wait for another server that is at it, and may take long itself. */
const MIGRATION_TIMEOUT_MS = 120_000;
/** Callers waiting for a connection or an answer. */
const MAX_WAITING = 100;
const CHECK_INTERVAL_MS = 15_000;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 60_000;

/** SQLSTATE classes and codes that mean "no database now": connection, operator shut it down, out of connections / disk, login, read only. */
const GONE = /^(08|57P|53|28|3D|25006)/;
const SOCKET_GONE = /^(ECONN|EPIPE|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOENT|EACCES)/;
const MESSAGE_GONE = /^(Connection terminated|Client has encountered a connection error|The server does not support SSL|Query read timeout)/;
/** Slow or locked, or every connection is in use: refuse this request, the next check decides about the rest. */
const BUSY = /^(57014|55P03|40P01|40001)$/;
const MESSAGE_BUSY = /^timeout exceeded when trying to connect/;

const codeOf = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? '');
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isGone = (e: unknown): boolean => GONE.test(codeOf(e)) || SOCKET_GONE.test(codeOf(e)) || MESSAGE_GONE.test(messageOf(e));
const isBusy = (e: unknown): boolean => BUSY.test(codeOf(e)) || MESSAGE_BUSY.test(messageOf(e));
/** For the log. PostgreSQL's `detail` is left out: it repeats stored values. */
const describe = (e: unknown): string => [codeOf(e), messageOf(e)].filter(Boolean).join(' ');

/** Brings the tables up to date. Safe with several servers at once. Returns the versions applied now. */
export async function migrate(client: Pick<Client, 'query'>, migrations: readonly Migration[] = MIGRATIONS): Promise<number[]> {
  await client.query(`SELECT pg_advisory_lock(${MIGRATION_LOCK})`);
  try {
    await client.query(MIGRATIONS_TABLE);
    const done = new Set((await client.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    const applied: number[] = [];
    for (const m of migrations) {
      if (done.has(m.version)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
      applied.push(m.version);
    }
    return applied;
  } finally {
    // A lost connection gives the lock back as well.
    await client.query(`SELECT pg_advisory_unlock(${MIGRATION_LOCK})`).catch(() => undefined);
  }
}

interface AccountRow extends QueryResultRow {
  id: string;
  provider: AuthProvider;
  name: string | null;
  look: number | null;
}
const COLUMNS = 'a.id, a.provider, a.name, a.look';
const account = ({ id, provider, name, look }: AccountRow): StoredAccount => ({ id, provider, name, look });

type Db = Pick<PoolClient, 'query'>;

export class PgStorage implements AccountStorage {
  private pool: Pool | null = null;
  private migrated = false;
  private up = false;
  private closed = false;
  private timer: NodeJS.Timeout | null = null;
  private retryMs = FIRST_RETRY_MS;
  private lastProblem = '';
  private waiting = 0;

  constructor(
    private readonly url: string,
    private readonly log: Logger,
    /** Called every time the database becomes reachable. */
    private readonly onReady: () => void = () => undefined,
  ) {
    void this.check();
  }

  get ready(): boolean {
    return this.up;
  }

  // --- connection ------------------------------------------------------------------------------------------------

  private config(timeout: number): ClientConfig {
    return {
      connectionString: this.url,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: timeout,
      // For a connection that died without a word: then the database cannot tell us.
      query_timeout: timeout + 500,
      keepAlive: true,
      application_name: 'light-ops',
    };
  }

  /** Runs for as long as the server: asks whether the database is there, soon again when it is not. */
  private async check(): Promise<void> {
    this.timer = null;
    try {
      if (!this.migrated) await this.prepare();
      else await this.pool!.query('SELECT 1');
      if (this.closed) return;
      if (!this.up) {
        this.up = true;
        this.lastProblem = '';
        this.retryMs = FIRST_RETRY_MS;
        this.log.info('Accounts: database ready');
        this.onReady();
      }
    } catch (e) {
      // Every connection in use is no reason to refuse everybody; a dead database shows itself in those requests.
      if (!(this.up && isBusy(e))) this.lost(e);
    }
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.timer) return;
    let delay = CHECK_INTERVAL_MS;
    if (!this.up) {
      delay = this.retryMs;
      this.retryMs = Math.min(this.retryMs * 2, this.migrated ? CHECK_INTERVAL_MS : MAX_RETRY_MS);
    }
    this.timer = setTimeout(() => void this.check(), delay);
    this.timer.unref();
  }

  private async prepare(): Promise<void> {
    // Loaded only here: a server without accounts never touches the package.
    const { default: pg } = await import('pg');
    const client = new pg.Client(this.config(MIGRATION_TIMEOUT_MS));
    client.on('error', () => undefined); // the running query fails with it
    try {
      await client.connect();
      const applied = await migrate(client);
      if (applied.length > 0) this.log.info(`Accounts: database tables brought to version ${applied.at(-1)}`);
    } finally {
      await client.end().catch(() => undefined);
    }
    if (this.closed) return;
    if (!this.pool) {
      this.pool = new pg.Pool({ ...this.config(STATEMENT_TIMEOUT_MS), max: MAX_CONNECTIONS, idleTimeoutMillis: 60_000 });
      // An idle connection was cut. Without a listener this would end the process.
      this.pool.on('error', (e) => this.lost(e));
    }
    this.migrated = true;
  }

  private lost(e: unknown): void {
    if (this.closed) return;
    const problem = describe(e);
    if (this.up || problem !== this.lastProblem) this.log.warn(`Accounts: no database, sign-in waits, the game goes on (${problem})`);
    this.lastProblem = problem;
    if (!this.up) return;
    this.up = false;
    this.retryMs = FIRST_RETRY_MS;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.schedule();
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.up = false;
    if (this.timer) clearTimeout(this.timer);
    // end() waits for running queries; a dead connection must not hold up the shutdown.
    await Promise.race([this.pool?.end(), new Promise((r) => setTimeout(r, 1000).unref())]);
  }

  private async guarded<T>(work: (pool: Pool) => Promise<T>): Promise<T> {
    if (!this.up || !this.pool) throw new StorageUnavailable('no database');
    if (this.waiting >= MAX_WAITING) throw new StorageUnavailable('too many requests are waiting for the database');
    this.waiting++;
    try {
      return await work(this.pool);
    } catch (e) {
      if (isGone(e)) this.lost(e);
      if (isGone(e) || isBusy(e)) throw new StorageUnavailable(describe(e));
      throw new Error(`database: ${describe(e)}`);
    } finally {
      this.waiting--;
    }
  }

  private one<R extends QueryResultRow>(sql: string, values: unknown[]): Promise<QueryResult<R>> {
    return this.guarded((pool) => pool.query<R>(sql, values));
  }

  private transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
    return this.guarded(async (pool) => {
      const client = await pool.connect();
      const ignore = (): void => undefined; // the running query fails with it
      client.on('error', ignore);
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        client.off('error', ignore);
        client.release();
        return result;
      } catch (e) {
        // Closing the connection undoes everything, also when it does not answer any more.
        client.release(true);
        throw e;
      }
    });
  }

  // --- accounts --------------------------------------------------------------------------------------------------

  signIn(who: Identity, now: number, session?: NewSession & { replaces: Buffer | null }): Promise<StoredAccount> {
    return this.transaction(async (db) => {
      // The row stays locked until the end: a deletion at the same time comes before or after, never in between.
      const { rows } = await db.query<AccountRow>(
        `INSERT INTO accounts AS a (provider, subject, apple_token, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider, subject) DO UPDATE SET apple_token = COALESCE(EXCLUDED.apple_token, a.apple_token)
         RETURNING ${COLUMNS}`,
        [who.provider, who.subject, who.appleToken, new Date(now)],
      );
      const found = account(rows[0]!);
      if (who.subjectHash) await db.query('DELETE FROM apple_revocations WHERE subject_hash = $1', [who.subjectHash]);
      if (session) {
        if (session.replaces) await db.query('DELETE FROM sessions WHERE token_hash = $1', [session.replaces]);
        await this.insertSession(db, found.id, session, now);
      }
      return found;
    });
  }

  addSession(accountId: string, session: NewSession, now: number): Promise<StoredAccount | null> {
    return this.transaction(async (db) => {
      const { rows } = await db.query<AccountRow>(`SELECT ${COLUMNS} FROM accounts a WHERE a.id = $1 FOR UPDATE`, [accountId]);
      if (!rows[0]) return null;
      await this.insertSession(db, accountId, session, now);
      return account(rows[0]);
    });
  }

  /** The caller holds the lock on the account, so two sign-ins cannot both see nine sessions. */
  private async insertSession(db: Db, accountId: string, s: NewSession, now: number): Promise<void> {
    await db.query('INSERT INTO sessions (token_hash, account_id, kind, created_at, last_used_at, expires_at) VALUES ($1, $2, $3, $4, $4, $5)', [
      s.tokenHash, accountId, s.kind, new Date(now), new Date(s.expiresAt),
    ]);
    await db.query(
      `DELETE FROM sessions WHERE token_hash IN (
         SELECT token_hash FROM sessions WHERE account_id = $1 AND token_hash <> $2 ORDER BY last_used_at DESC, created_at DESC OFFSET $3)`,
      [accountId, s.tokenHash, s.max - 1],
    );
  }

  async findSession(tokenHash: Buffer, kind: SessionKind, now: number): Promise<StoredSession | null> {
    const { rows } = await this.one<AccountRow & { last_used_at: Date }>(
      `SELECT ${COLUMNS}, s.last_used_at FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1 AND s.kind = $2 AND s.expires_at > $3`,
      [tokenHash, kind, new Date(now)],
    );
    return rows[0] ? { account: account(rows[0]), lastUsedAt: rows[0].last_used_at.getTime() } : null;
  }

  async touchSession(tokenHash: Buffer, now: number, expiresAt: number): Promise<void> {
    await this.one('UPDATE sessions SET last_used_at = $2, expires_at = $3 WHERE token_hash = $1', [tokenHash, new Date(now), new Date(expiresAt)]);
  }

  async deleteSession(tokenHash: Buffer): Promise<void> {
    await this.one('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async updateProfile(accountId: string, patch: ProfilePatch): Promise<StoredAccount | null> {
    const { rows } = await this.one<AccountRow>(
      `UPDATE accounts a SET name = CASE WHEN $2 THEN $3 ELSE a.name END, look = CASE WHEN $4 THEN $5::smallint ELSE a.look END WHERE a.id = $1 RETURNING ${COLUMNS}`,
      [accountId, patch.name !== undefined, patch.name ?? null, patch.look !== undefined, patch.look ?? null],
    );
    return rows[0] ? account(rows[0]) : null;
  }

  deleteAccount(accountId: string, subjectHash: (subject: string) => Buffer, now: number, nextTryAt: number): Promise<{ order: RevocationOrder | null } | false> {
    return this.transaction(async (db) => {
      const { rows } = await db.query<{ subject: string; apple_token: Buffer | null }>('DELETE FROM accounts WHERE id = $1 RETURNING subject, apple_token', [accountId]);
      const gone = rows[0];
      if (!gone) return false;
      if (!gone.apple_token) return { order: null };
      const order = await db.query<{ id: string }>(
        'INSERT INTO apple_revocations (subject_hash, token, created_at, next_try_at, attempts) VALUES ($1, $2, $3, $4, 1) RETURNING id',
        [subjectHash(gone.subject), gone.apple_token, new Date(now), new Date(nextTryAt)],
      );
      return { order: { id: order.rows[0]!.id, token: gone.apple_token, createdAt: now, attempts: 1 } };
    });
  }

  async deleteBySubject(provider: AuthProvider, subject: string, before: number): Promise<string | null> {
    const { rows } = await this.one<{ id: string }>('DELETE FROM accounts WHERE provider = $1 AND subject = $2 AND created_at <= $3 RETURNING id', [
      provider, subject, new Date(before),
    ]);
    return rows[0]?.id ?? null;
  }

  claimRevocations(now: number, limit: number, nextTryAt: (attempts: number) => number): Promise<RevocationOrder[]> {
    return this.transaction(async (db) => {
      const { rows } = await db.query<{ id: string; token: Buffer; created_at: Date; attempts: number }>(
        `UPDATE apple_revocations SET attempts = attempts + 1
         WHERE id IN (SELECT id FROM apple_revocations WHERE next_try_at <= $1 ORDER BY next_try_at LIMIT $2 FOR UPDATE SKIP LOCKED)
         RETURNING id, token, created_at, attempts`,
        [new Date(now), limit],
      );
      for (const r of rows) await db.query('UPDATE apple_revocations SET next_try_at = $2 WHERE id = $1', [r.id, new Date(nextTryAt(r.attempts))]);
      return rows.map((r) => ({ id: r.id, token: r.token, createdAt: r.created_at.getTime(), attempts: r.attempts }));
    });
  }

  async deleteRevocation(id: string): Promise<void> {
    await this.one('DELETE FROM apple_revocations WHERE id = $1', [id]);
  }

  async deleteExpiredSessions(now: number): Promise<number> {
    const { rowCount } = await this.one(
      'DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at <= $1 FOR UPDATE SKIP LOCKED)',
      [new Date(now)],
    );
    return rowCount ?? 0;
  }
}
