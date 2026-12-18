# Design: accounts, friends and direct invites (phase 2)

- Status: **Proposed** (ADR-0013). Open decisions D5–D8 in `docs/STATUS.md` must be settled before building.
- Requirements: R8 persistent player info, R9 friends ("connections"), R10 invite friends directly into a
  room instead of sharing a code or URL (`docs/REQUIREMENTS.md`).
- Do not start implementation until the phase 1 build and review are finished.

## 1. Principles
- **Durable data in the database** (players, sessions, friendships, blocks, push subscriptions, optional
  match history). **Live state stays in memory** (rooms, matches, presence, pending invites): it lasts minutes
  and a restart ends rooms anyway (ADR-0006).
- Keep `server/Room.ts` free of database access. Accounts/friends live in a separate server module behind a
  small storage interface (in-memory implementation for unit tests, PostgreSQL for production).
- Privacy by default: minimal personal data; camera images and outfit scans are never stored; account
  deletion removes everything.

## 2. Identity (decision D5 — recommended: guest accounts)
- First launch: the player picks a display name → `POST /api/session` creates a player and a device session.
- The session token (32 random bytes, base64url) is sent as a cookie: `HttpOnly; Secure; SameSite=Lax;
  Path=/; Max-Age=1 year`. The database stores only SHA-256 of the token.
- The WebSocket upgrade carries the cookie; the server authenticates the socket at upgrade time. Because
  cookies authenticate sockets, the upgrade must check the `Origin` header against the site's own origin
  (prevents cross-site WebSocket hijacking).
- Each player gets an unguessable public **friend code**: 8 characters from the room-code alphabet
  (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, ≈ 10¹² combinations), shown as `XXXX-XXXX`.
- Later, optional "Secure your account": Google sign-in or a one-time email code, to log in on a new phone or
  after clearing browser data. Until then, losing browser storage loses the account.
- iOS: Safari and the Home Screen app have separate storage → playing in Safari and then installing creates
  two accounts. The app asks players to install first; a "move account" code can be added later.
- Existing room flow is unchanged: rooms still have per-room player ids and resume tokens.

## 3. Data model (PostgreSQL draft)
```sql
CREATE TABLE players (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name  text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 16),
  friend_code   char(8) NOT NULL UNIQUE,
  color         text,                          -- '#RRGGBB' preferred colour
  email         text UNIQUE,                   -- only if the account is secured with email
  google_sub    text UNIQUE,                   -- only if secured with Google
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz
);

CREATE TABLE sessions (                        -- one per signed-in device
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id     uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  token_hash    bytea NOT NULL UNIQUE,         -- sha256(token); the token itself is never stored
  device_label  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);

CREATE TABLE friendships (                     -- one row per pair, smaller uuid first
  player_low    uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  player_high   uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  requested_by  uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  status        text NOT NULL CHECK (status IN ('pending', 'accepted')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  accepted_at   timestamptz,
  PRIMARY KEY (player_low, player_high),
  CHECK (player_low < player_high)
);
CREATE INDEX friendships_high_idx ON friendships (player_high);

CREATE TABLE blocks (
  blocker_id    uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  blocked_id    uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE push_subscriptions (              -- one per device that allowed notifications
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id     uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_ok_at    timestamptz
);

-- Optional (decision D8): profile stats
CREATE TABLE match_results (
  match_id      uuid NOT NULL,
  player_id     uuid NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  ended_at      timestamptz NOT NULL,
  mode          text NOT NULL,
  rank          int NOT NULL,
  kills         int NOT NULL,
  deaths        int NOT NULL,
  shots         int NOT NULL,
  hits          int NOT NULL,
  PRIMARY KEY (match_id, player_id)
);
```
Migrations: numbered SQL files in `server/db/migrations/` applied at startup by a small runner (or a
migration tool), each in a transaction.

## 4. Friends
- Mutual: request → accept / decline; either side can remove; block hides the other player and stops
  requests and invites both ways.
- Ways to add:
  1. **After playing together (main path):** "Add friend" next to each player in the lobby and results
     screens. Room snapshots include each player's public friend code so the client can show "Friend" /
     "Requested" / "Add friend" states.
  2. **Friend code / QR / link** on the profile screen: `https://<host>/?addfriend=XXXXXXXX` opens the app
     and asks for confirmation.
- No search by name (prevents strangers from finding people).
- Limits: e.g. 20 friend requests per hour per player, 100 pending outgoing requests, 500 friends.

## 5. Presence and invites
- Presence (in memory): account id → open sockets + current room code + phase. Friends see
  online / in lobby / in match / offline; changes are pushed to online friends (debounced).
- Invite flow (all in memory; invites expire after 10 minutes or when the room's match ends):
  1. In the lobby the host opens **Invite friends** (online friends first) and taps Invite.
  2. Server checks: accepted friendship, no block, room exists and is not full, invite rate limit.
  3. Delivery:
     - friend online → WebSocket message → banner "Alex invited you to a match — Join / Decline";
     - otherwise → Web Push to each of the friend's subscriptions (TTL 600 s, high urgency). The service
       worker shows the notification; tapping opens `/?room=CODE&invite=ID`. Dead subscriptions (HTTP 404 /
       410) are deleted.
  4. Join uses the normal join flow with the code; room limits and kicking still apply. The host sees
     accepted / declined / expired.
- Web Push needs a VAPID key pair (server secret, environment variable or OCI Vault) and the `web-push`
  library. Support: Android Chrome / Firefox and desktop browsers; iPhone and iPad only for Home Screen apps
  on iOS 16.4+, with permission requested from a user tap. Without push, offline friends fall back to
  "share the link".

## 6. Interfaces (sketch — finalize in SPEC + contracts before building)
HTTP (JSON, same origin, cookie-authenticated, Origin-checked for state changes):
- `POST /api/session` (create guest or refresh), `GET /api/me`, `PATCH /api/me` (name, colour),
  `DELETE /api/me` (delete account)
- `GET /api/friends` (friends + pending requests + presence snapshot)
- `POST /api/friends/requests` `{friendCode}` or `{roomPlayerId}`; `POST /api/friends/requests/:id/accept`
  / `decline`; `DELETE /api/friends/:playerId`
- `POST /api/blocks` `{playerId}`, `DELETE /api/blocks/:playerId`
- `POST /api/push/subscriptions` (Push API subscription JSON), `DELETE /api/push/subscriptions`
WebSocket additions (protocol version 2):
- client → server: `invite {friendId}`, `invite_reply {inviteId, accept}`
- server → client: `presence {friendId, status}`, `friend_request {...}`, `friend_update {...}`,
  `invite {inviteId, from:{name,color}, roomCode, expiresAt}`, `invite_status {inviteId, status}`
- `PlayerState` gains `friendCode` (public handle).

## 7. Database hosting (decision D6)
| Option | Pros | Cons |
|---|---|---|
| **PostgreSQL in Docker on the game VM** (recommended) | $0; portable to any host; same setup for laptops and CI | We run backups: nightly `pg_dump` to OCI Object Storage (Always Free 20 GB) using the VM's own identity (instance principal, no stored keys) |
| OCI MySQL HeatWave Always Free (managed) | $0; Oracle handles backups and patching; survives VM loss | One per tenancy, home region only, 50 GB, no SLA; more network setup; MySQL instead of PostgreSQL |
| OCI Autonomous Database Always Free | Managed, $0 | Stops after 7 days without activity and can be deleted after 90 days stopped; Oracle-specific SQL — not recommended |

Data volume is tiny (thousands of players ≈ a few MB). If hosting is Render instead of OCI, use a managed
PostgreSQL there.

## 8. Security and privacy
- Hashed session tokens; HttpOnly cookies; Origin checks on the WebSocket upgrade and state-changing
  requests; per-account and per-IP rate limits (needs the real client IP behind the proxy, see
  `docs/deployment.md`).
- Friend codes are public handles but unguessable; no enumeration endpoints.
- "Delete my account" deletes the player row and everything that references it (cascade).
- Stored personal data: display name, friend code, optional email, friendships, push endpoints.

## 9. Testing plan
- Unit: friendship state machine, invite expiry and rate limits, presence fan-out, token hashing, Origin
  check.
- Integration: server with a real PostgreSQL (CI service container) — sessions, friends, blocks, deletion.
- E2E (Playwright, multiple browsers): A and B play a match → A adds B from Results → B accepts → A creates a
  room → invites B → B sees the banner → joins. Push delivery verified with a mocked push service.

## 10. Build order
1. Settle D5–D8 → update `SPEC.md`, `shared/protocol.ts` (v2), `client/src/types.ts`; ADR-0013 → Accepted.
2. Server: database module + migrations, sessions, friends, blocks, presence, invites, push.
3. Client: profile and friends screens, lobby invite panel, invite banner, "Add friend" in lobby / results,
   notification permission prompt, `?addfriend=` deep link, service-worker push handling.
4. Deployment: database container + backups (or HeatWave), VAPID secret, Origin configuration.
5. Tests as above; update `docs/STATUS.md`, `docs/HISTORY.md`.
