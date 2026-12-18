# ADR-0018: Throttle the room snapshots a single player can trigger
- Status: Accepted
- Date: 2026-12-18
- Decided by: engineering

## Context
Every name, ready, team or signature change (and every host settings change) broadcast a full `room`
snapshot to every connected player in the room. A snapshot with 8 players and their 56-value signatures is
about 5 KB. `signature` was broadcast even when unchanged and is accepted in every phase. One modified client
could therefore send 40 changes per second (the per-connection message limit) and make the server send about
200 KB/s to every peer, about 1.4 MB/s egress in total (finding SRV-2). Phones re-render the lobby or HUD for
each snapshot. Peers on slow links exceed the 1 MB send backlog and are terminated as slow consumers, in the
middle of a match, where the host cannot kick.

## Decision
- An unchanged signature + swatch (after the server's 4-decimal rounding) and an unchanged settings patch are
  not broadcast. Ready, team and name already broadcast only on change.
- A player's own name / ready / team / signature changes, and the host's settings changes, are applied at
  once. The snapshot is sent right away at most once per `PLAYER_UPDATE_INTERVAL_MS` (1 s) per player. A
  further change within that second marks the room as having a pending snapshot. `Room.tick` sends one
  snapshot once `PLAYER_UPDATE_INTERVAL_MS` has passed since the last snapshot, and that snapshot carries the
  latest state. Any other snapshot (join, kill, phase change, ...) also delivers it and clears the flag.
- `RoomManager.tick` ticks a room with a pending snapshot on the fast tick (`SERVER_TICK_MS`), not only on
  the 1 s idle tick, so a coalesced lobby change is at most about 1.1 s late.
- Structural snapshots (join, leave, kick, start, kill, respawn, phase change, welcome) are not throttled.

One player therefore triggers at most about two snapshots per second, whatever they send.

## Alternatives considered
- **Coalesce every snapshot per tick** (dirty flag flushed every 100 ms): bounds the rate per room and not per
  player, but it delays every structural update and changes the order of `shot` / `respawn` / `room` that
  clients rely on.
- **Drop changes that come too fast** (a cooldown with `RATE_LIMITED`): a real client that scans twice in a
  second would lose its latest signature, and peers would keep a stale one.
- **Delta messages instead of full snapshots:** less traffic per change, but a protocol change.

## Consequences
- A second change by the same player within a second reaches the others up to about 1.1 s later (for example
  a quick ready / unready double tap). The player's own snapshot is delayed too.
- No protocol change. Clients see fewer, never stale, snapshots.
