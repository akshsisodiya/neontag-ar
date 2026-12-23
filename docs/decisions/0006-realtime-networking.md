# ADR-0006: One authoritative WebSocket server with in-memory rooms
- Status: Accepted; the resume token storage is superseded by ADR-0039
- Date: 2026-12-17
- Decided by: engineering

## Context
Players in the same room need shared, consistent state (health, kills, phase, timer) with low latency.
Rooms are short-lived (minutes).

## Decision
- One Node.js process serves the static app and a WebSocket endpoint at `/ws` on the same origin.
- JSON messages discriminated by a `t` field, with a protocol version check (`shared/protocol.ts`).
- Rooms live in memory: up to 8 players; 4-character codes from an unambiguous 32-symbol alphabet; full room
  snapshots on changes plus shot / respawn events; a 100 ms tick for timers.
- Reconnect: resume tokens kept in `sessionStorage`, 60 s grace period; host migration; kicking.
- Protection: per-connection message rate limit, message size limit, runtime validation of every message,
  join-failure limit, room cap.
- `server/Room.ts` is pure game logic with an injected clock (no timers inside), so it can be moved to another
  runtime later (for example Cloudflare Durable Objects).

## Alternatives considered
- WebRTC peer-to-peer: NAT traversal problems and no single authority.
- Hosted realtime databases (Firebase / Supabase): vendor lock-in; rule enforcement is harder.
- Socket.IO: unnecessary extra layer.

## Consequences
- Exactly one server instance (state in memory). Scaling needs routing by room (sticky by room code) or a
  per-room actor platform.
- A restart or deploy ends all matches.
- Simple to run anywhere that supports WebSockets.
