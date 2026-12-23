# ADR-0039: A relaunched app takes its slot back; one window per slot
- Status: Accepted
- Date: 2026-12-23
- Decided by: engineering (#4)
- Supersedes: the `sessionStorage`-only part of ADR-0006; closes the open point in ADR-0021 (relaunch fallback).

## Context
The resume session `{code, playerId, token}` lived in `sessionStorage` only, which belongs to one window. An installed app
that was swiped away or killed by the phone came back as a new player, and the old slot stayed "Offline" for 60 s and counted
towards the room limit. A copy in `localStorage` is shared by all windows, and the server gives a slot to whoever
resumes last (`left`, reason `replaced`, to the other socket). So a second window must not take the slot of one that is playing.

## Decision
- **Two copies** (`client/src/state/roomSession.ts`): `sessionStorage['neontag.session']` for a reload, as before, and
  `localStorage['neontag.session.last']` with `lastConnectedAt`, the time the server was last heard while in the room. It is
  written on `welcome`, at most every 5 s with server messages, and when the page is hidden or closed.
- **At its first start** a window without its own copy uses the relaunch copy when it looks younger than the grace period plus
  60 s; an older or unreadable one is deleted. The extra time is needed because Chromium writes `localStorage` to disk up to about a
  minute late, so after a kill the stored time lags behind. The server decides: a slot it gave away is answered with
  `SESSION_EXPIRED`.
- A window that only reloads (`sessionStorage['neontag.started']`) does not use the relaunch copy: after an app update all
  windows reload at once, and one on Home could take the slot of the one in the room.
- **One window per slot:** a window in a room holds a Web Lock named after the slot. The browser frees it when the window
  is gone, also after a crash. Before any resume at start-up the window claims that lock, waiting up to 1.5 s for a page that is
  just closing (a new window shows a normal Home meanwhile). If another window keeps it, this one starts at Home with a short message and takes nothing over. That
  also covers a duplicated tab, which starts with a copy of `sessionStorage`.
- Without Web Locks a reload resumes as before and a relaunch does not.
- An invite link to another room wins: the relaunch copy is not used then, nor after a reload of that window.
- Leaving, being removed and `SESSION_EXPIRED` clear both copies; a window clears the relaunch copy only if it holds
  its own slot. `replaced` keeps it, because the slot lives on in another window.

## Alternatives considered
- A heartbeat in `localStorage`, or asking other windows over `BroadcastChannel`: timers stop in background tabs, so a playing
  window could look dead; a crash leaves a stale mark.
- Letting the newest window win: opening a link in a second tab would throw the player out of a running match.
- Asking the server whether the slot is connected: a protocol change, and it notices a dead phone late.

## Consequences
- The resume token stays in `localStorage` after the app is closed, until the next start. It is only good for that one slot,
  for as long as the server keeps it.
- Only the most recent room is remembered on a device with several windows.
- If the whole browser is killed within seconds of joining, the copy may not be on disk yet; then the player joins as a new one.
- On iPhone, the Home Screen app and Safari have separate storage: a match started in one is not resumed in the other.
