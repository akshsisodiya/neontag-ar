# ADR-0013: Accounts, friends, direct invites and a database
- Status: Partly superseded by ADR-0059 (2027-01-01: optional sign-in with Apple and Google instead of guest accounts; PostgreSQL decided). Friends and invites: still proposed, D7 open
- Date: 2026-12-18
- Decided by: product owner (requirement accepted; design choices pending)

## Context
Requirement R8–R10: persistent player info, friends ("connections"), and inviting friends directly into a
room instead of sharing a code or link. This needs durable storage, which the proof of concept does not have.

## Proposed decision (full design: `docs/design/accounts-friends-invites.md`)
- Durable data in a database: players, device sessions, friendships, blocks, push subscriptions, optional
  match history. Live state (rooms, presence, pending invites) stays in server memory.
- Identity: automatic guest accounts (no sign-up) kept by a secure HttpOnly cookie; optional Google / email
  sign-in later to move devices.
- Friends: mutual requests (request → accept), added from the lobby / results screens after playing
  together, or by friend code / QR / link; blocking; no search by name.
- Invites: in-app banner over the WebSocket when the friend has the app open; Web Push notification when it
  is closed (iPhone: Home Screen app, iOS 16.4+); invites expire after 10 minutes or when the match ends.
- Database: PostgreSQL on the game VM with nightly backups to object storage (recommended), or Oracle's
  managed MySQL HeatWave Always Free.

## Alternatives considered
- Mandatory sign-in from day one: durable across devices, but adds friction and an identity provider.
- One-way "follow": invite spam risk.
- Oracle Autonomous Database Always Free: stops after 7 days without activity and uses Oracle-specific SQL.
- SQLite: simplest, but harder to move to managed hosting later.

## Consequences
- Protocol version bump, new screens, database migrations, backups, a Web Push key pair (secret).
- Cookie-authenticated WebSockets require an Origin check.
- Privacy: account deletion, minimal data; camera images and outfit scans are never stored.
