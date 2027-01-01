// CONTRACT FILE: the database of the accounts (ADR-0059), PostgreSQL 14 or newer. The SQL is in the code because the server ships as one file.
// Only append. Never change a migration that is on main. Each runs in a transaction of its own together with its row in
// schema_migrations; the runner holds pg_advisory_lock(MIGRATION_LOCK) meanwhile. The previous server has to work with the new
// tables (deploy.sh can roll back), so a column is removed one release after the last use.

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATION_LOCK = 7_305_901;

export const MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    integer PRIMARY KEY,
  name       text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'accounts',
    sql: `
-- One account per Apple or Google identity. No email, no real name.
CREATE TABLE accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      text NOT NULL CHECK (provider IN ('apple', 'google')),
  subject       text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  name          text CHECK (char_length(name) BETWEEN 1 AND 16),
  look          smallint CHECK (look >= 0),
  -- Apple's refresh token, sealed (AES-256-GCM, key from AUTH_SECRET). Only used to withdraw the access when the account is deleted.
  apple_token   bytea,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject),
  CHECK (apple_token IS NULL OR provider = 'apple')
);

-- One row per signed-in browser or app.
CREATE TABLE sessions (
  token_hash    bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32), -- SHA-256; the token itself is never stored
  account_id    uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('web', 'app')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(), -- written at most once a day
  expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_account_idx ON sessions (account_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Accounts that are deleted already, while Apple could not be reached. A row lives until Apple answers, at most 30 days.
CREATE TABLE apple_revocations (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_hash  bytea NOT NULL, -- keyed hash: a person who signs in again cancels the old order
  token         bytea NOT NULL, -- sealed as in accounts.apple_token
  created_at    timestamptz NOT NULL DEFAULT now(),
  next_try_at   timestamptz NOT NULL DEFAULT now(),
  attempts      integer NOT NULL DEFAULT 0
);
CREATE INDEX apple_revocations_next_idx ON apple_revocations (next_try_at);
`,
  },
];
