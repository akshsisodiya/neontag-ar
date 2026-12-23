# ADR-0021: The system back button is handled in-app with one history guard entry
- Status: Accepted; the relaunch fallback left open here is decided in ADR-0039
- Date: 2026-12-18
- Decided by: engineering (review + fix pass, finding GAME-1)

## Context
The app is a single page: the router swaps screens without history entries. On Android the back button /
back gesture therefore left the page at once — in an installed PWA (`display: fullscreen`) it closed the app
mid-match, without the Leave confirmation. The resume session lives in `sessionStorage` (per window, ADR-0006),
so a relaunched PWA could not rejoin: the player re-joined as a new player and the old slot stayed "Offline" for
60 s, counting towards the room limit. In a browser tab back also left a running match without asking.

## Decision
- `client/src/ui/historyGuard.ts` (`HistoryGuard`): while a room screen (lobby, game, results, calibrate) is
  shown or a sheet is open, exactly one guard entry (`history.state = { neontag: 'guard' }`) sits on top of the
  history. A back press pops it (`popstate`); the app handles the back itself and re-arms the guard if it is
  still needed. When the guard is no longer needed (back on Home with no sheet) it is removed with
  `history.back()`, so history does not grow and back on Home leaves the app as usual. A guard left over from
  before a reload is turned into a plain entry.
- What back means: close the newest sheet (`widgets.closeTopSheet()`); otherwise `Screen.onBack?()` (new
  optional member of the `Screen` contract in `client/src/types.ts`): lobby and results (after a match) ask
  "Leave the room?" (sheet), results go back to the lobby when it is open again, the game closes its confirm
  dialog / menu or asks "Leave the match?" (practice exits), the outfit scan goes back to where it came from.

## Alternatives considered
- Real routes in the URL (`pushState` per screen): screens depend on server state (room phase), so forward /
  back through arbitrary screens would need much more logic; not needed for a proof of concept.
- `beforeunload` prompt: unreliable on mobile and does not stop an installed PWA from closing.
- Keeping the resume session in `localStorage` as a relaunch fallback: still open (it supersedes part of
  ADR-0006 and lives in `client/src/state/`); the guard removes the most common way to lose the window.

## Consequences
- Accidental back gestures no longer close the app or leave a match without confirmation.
- Back on Home with nothing open still exits (Android) / goes to the previous page (browser).
- A reload while in a room leaves one extra same-URL history entry behind (harmless).
