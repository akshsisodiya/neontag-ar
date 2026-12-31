# ADR-0046: Limits per client address behind a proxy, and a close code for restarts
- Status: Accepted
- Date: 2026-12-29
- Decided by: engineering (#3, #5, #22); the product owner decided that the beta stays on Render's free plan and moves to Oracle Cloud later

## Context
ADR-0017 left two gaps because the server saw only the proxy's address: many idle sockets with one room each could fill `MAX_ROOMS`, and reconnecting reset the count of wrong
room codes. The danger of closing them is worse than the gaps: with a wrong setting everybody shares the proxy's address and normal players are locked out. In India mobile
operators also put thousands of customers behind one IPv4 address.

What was found out about Render (2026-12-29):
- `render.com/docs` could not be opened from the build environment; search results of Render's own articles were used. They say that all traffic to web services goes through
  Cloudflare, that a client controls the left end of `X-Forwarded-For`, and (guide "Host PocketBase on Render") that Cloudflare writes `CF-Connecting-IP` on every
  request and replaces what the caller sent. The number of hops in `X-Forwarded-For` is not documented there.
- Tried on the live server: answers carry `server: cloudflare`; a request with a forged `CF-Connecting-IP` is refused by Cloudflare (403, "error code: 1000"); forged
  `X-Forwarded-For` and `True-Client-IP` are let through.
- Not seen yet: that the header reaches our process. The check below shows it after the deploy.

## Decision
**Whose address** (`server/clientAddress.ts`)
- `TRUST_PROXY` (or `--trust-proxy`), off by default: the number of proxies in front, or their addresses / CIDRs (`private` = all private networks). The client is counted from the
  right end of `X-Forwarded-For`, never from the left. `CLIENT_IP_HEADER` names a header to read instead; there is no fallback from it.
- Render: `TRUST_PROXY=1`, `CLIENT_IP_HEADER=cf-connecting-ip`. Oracle: `TRUST_PROXY=1`, because Caddy is the only way in and writes `X-Forwarded-For` itself.
- **Every doubt ends in "unknown", and unknown is never limited:** header missing or not an address, chain too short, a private address, an address of Cloudflare in
  `X-Forwarded-For` (one proxy more than configured). An invalid setting is logged and ignored; the server starts.
- IPv4 counts as one address, IPv6 by its /64 (what one customer gets).

**Limits per address** (`server/addressLimits.ts`), in addition to those per connection and for the whole server

| Limit | Value | Over it |
|---|---|---|
| Players in rooms | 400 = 50 full rooms | `RATE_LIMITED` for `create` and `join`; `resume` always passes |
| Game sockets outside a room (home screen, reconnecting) | 400 | the oldest of them is cut and the new one accepted; an app that loses its socket this way reconnects by itself |
| Sockets of the movement test | 30 = 4 full tests | HTTP 429; does not count against the game |
| New rooms | 30 at once, then 30 per minute | `RATE_LIMITED`; does not use up the server-wide bucket |
| Wrong room codes in `join` | 120 at once, then 120 per minute | `RATE_LIMITED` for joins; `resume` and running matches go on |

- A game socket is never refused at the upgrade: whether it is a player coming back into a running match is known only after its `resume`. One cap for all sockets (the first
  version) let one person with 400 idle sockets keep such players out for good.
- A failed `resume` does not count per address: after a restart everybody on a Wi-Fi fails once.
- At most 20,000 addresses are remembered, idle ones are dropped every 10 s; when it is full, new addresses are not limited.
- Addresses are only in memory. Logs and `/healthz?client` show a short tag made with a secret that is new at every start.

**Checking a live server:** `npm run check:client-address -- <url>` asks `/healthz?client` with and without forged headers.

**Restarts:** the server closes game sockets with **1012** ("service restart", `CLOSE_SERVER_RESTART`) instead of 1001. No protocol change. The app says at once that the server is
updating; when the new server does not know the room, it goes Home and says that the server was updated (`onLeft('restarted')`), without the dead code in the join field.

## Alternatives considered
- **Hop count for Render:** not documented, and it may change. With one too few, players would share an address of the proxy.
- **The left-most address of `X-Forwarded-For`** (often recommended): anybody can write it.
- **5 rooms per minute (as #5 proposed):** too few for a school or an operator address.
- **Kick ban per address:** would remove the others on the same Wi-Fi. Stays per connection (#6).
- **Stop at an invalid `TRUST_PROXY`:** safer for the limits, but a typing mistake would take the game offline.
- **Close idle sockets after a time:** people wait on the home screen, and their app would reconnect in a loop.
- **Spare young sockets when cutting the oldest:** somebody who opens sockets quickly would have only young ones, and everybody else would be refused again.
- **Movement test: accept the socket, send an error, then close:** a clearer message, but the flood keeps costing a socket each.
- **A `restarting` message:** a protocol change for what a close code already says.
- **Go Home at the close, without waiting for the `resume`:** the server decides whether a room still exists; this stays right if rooms survive restarts one day.

## Consequences
- Somebody on the same operator address who floods can block new rooms and joins there for others. Running matches go on and players can come back
  into them, unless he keeps opening 400 sockets in the moment between a player's connect and `resume` (a fraction of a second).
- An attacker with many addresses is held only by the server-wide limits, as before.
- 13 addresses with 400 sockets in rooms of their own each can still fill 5000 rooms; before, one was enough.
- If Render stops sending the header, the limits per address go off and nothing else happens. Run the check after changes to the hosting.
- A CDN in front of Caddy on Oracle needs another `TRUST_PROXY`. IPv6 clients that Docker passes on with its own gateway address are unknown, so not limited.
- Apps from before this change treat 1012 like any lost connection: they reconnect and say that the player was away too long.
