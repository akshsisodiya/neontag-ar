# ADR-0017: Room abuse limits that work without client IPs
- Status: Accepted; the limits per address it left open are in ADR-0046
- Date: 2026-12-18
- Decided by: engineering

## Context
A review found that anyone could lock every user out of creating rooms (finding SRV-1). `create` only checked
`MAX_ROOMS` (5000). A room whose only player disconnected kept its slot for the reconnect grace (60 s), so a
script that opens a socket, sends `create` and closes it about 85 times per second kept all 5000 slots
taken. Every real `create` then got `SERVER_FULL`. The per-connection message bucket does not help, because
each create uses a new connection.

A second finding (SRV-5): a kicked player could rejoin at once on the same connection.

The server does not know the real client IP yet: behind a hosting proxy every client shares the proxy's address
(`TRUST_PROXY` is still on the deployment checklist). Per-IP limits, the proper fix for both, are not
possible yet.

## Decision
- **Short TTL for lonely rooms.** A room that never had a second player is deleted `LONELY_ROOM_TTL_MS`
  (30 s) after its creator disconnected, instead of `EMPTY_ROOM_TTL_MS` (120 s, or the 60 s player grace). The
  creator's later `resume` gets `SESSION_EXPIRED`. Once a second player has joined, the room keeps the normal
  rules, even if that player leaves again.
- **Server-wide create bucket.** `create` takes a token from one bucket shared by every connection
  (`ROOM_CREATE_RATE_PER_SEC` = 10/s, burst `ROOM_CREATE_BURST` = 50). An empty bucket answers
  `RATE_LIMITED` ("Too many new rooms right now"), not `SERVER_FULL`. With both limits a create-then-close
  flood can hold at most about 10 × 30 + 50 = 350 rooms.
- **Logging.** `SERVER_FULL` and an empty create bucket log a warning, at most once per 10 s.
- **Kick ban per connection.** A room remembers the connections whose player the host kicked and refuses
  their `join` to that room with `INVALID_STATE` ("The host removed you from this room"). Other rooms stay
  open to them. No new error code: adding one to `ErrorCode` would change the protocol contract and every
  exhaustive `switch` over it in the client.

## Alternatives considered
- **Per-IP create window and per-IP connection cap** (5 creates/min, N sockets): the right tool, but useless
  until the real client IP is known behind the proxy. It stays a follow-up together with `TRUST_PROXY`.
- **Only the global bucket:** it caps the churn variant at 10 × 60 s = 600 rooms, but a lonely room would still
  hold its slot for a minute. The short TTL costs little.
- **A 10-15 s lonely TTL:** a host who switches apps to share the link can lose the socket for that long, and
  the room would be gone when friends try to join. 30 s is a compromise.
- **A new `KICKED` error code:** clearer for the client, but a contract change (protocol, client error texts,
  SPEC). The message text already says what happened.

## Consequences
- A host who is alone and offline for more than 30 s loses the room and must create a new one.
- During a create flood, real users get `RATE_LIMITED` for new rooms. Existing rooms and joins keep working,
  and the flood can no longer fill `MAX_ROOMS`.
- Not covered yet, until per-IP limits exist: an attacker who holds thousands of idle open sockets, each with
  one room, still fills `MAX_ROOMS` slowly (10 per second). A kicked player can still rejoin after a reload,
  because that is a new connection.
- The client still pre-fills Home's join field after a kick (`client/src/main.ts`, reason `kicked`). That should
  change on the client side.
