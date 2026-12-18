# Module report: App shell (main.ts, net, state, ui, PWA)

Final report returned by the module engineer at the end of the build (archived verbatim). Screenshot and scratch paths under /tmp refer to the build sandbox and no longer exist. The code and SPEC.md are the source of truth if they disagree.

## Summary

The app-shell module is finished and works end to end against the production build. A two-browser Playwright run covered every required check and passed: create and join, settings sync, ready toggles, kick and rejoin, reload resume, start, ending the match from the game menu, results on both browsers, back to lobby, plus the service worker and manifest. Typecheck is clean and all 560 tests pass. I started from scratch: no STATUS.md or files from earlier attempts existed.

What I built:
- **Connection** (client/src/net/Connection.ts): one WebSocket at a time with an injectable socket factory.
  - Reconnects with backoff from 0.5 s to 8 s with jitter. The backoff only resets after the socket has stayed open 4 s.
  - A socket still connecting after 10 s is dropped. An open socket that gets nothing back for 6 s after a ping is also dropped and replaced.
  - Pings every 2 s. Round-trip time is a moving average; clock offset is the median of the last 5 samples.
  - `send()` returns false unless the socket is open. Extras: `nudge()`, `clockOffsetMs`, `lastCloseCode`, `defaultSocketUrl()`.
- **RoomStore** (client/src/state/RoomStore.ts): applies every server message and never mutates a snapshot in place (patches create new room/player objects).
  - `welcome` and `room` replace the snapshot. `shot` and `respawn` patch it before their events fire.
  - The session is saved in sessionStorage `neontag.session` and `resume` is sent on every (re)open.
  - The session is cleared on `left`, on SESSION_EXPIRED, and on a local `leave()`. A local leave forgets the room immediately, even offline, so the app never resumes a room the player left.
  - Extras: `create`/`join` (queued until the socket opens and any resume finishes), `cancelRequest`, `leave`, `session`, `resuming`, `busy`, `onWelcome`, `onLeft`, `onError`.
- **Settings** (client/src/state/settings.ts): validated, stored in localStorage `neontag.settings`.
- **main.ts**: builds the AppContext.
  - Camera, Sfx, Haptics and one lazily created VisionPipeline using the model setting; `setModel` is called when the setting changes.
  - `saveSettings` mutates `ctx.settings` in place and applies mute, haptics and model changes.
  - Routing follows the room phase (rules in ui/routing.ts). On `left` it goes Home with a toast and pre-fills the room code for an easy rejoin. Server errors become friendly toasts.
  - After each welcome it uploads the saved outfit scan if the server has none for this player.
  - Also: audio unlock on the first gesture, a UI tap sound and haptic, reconnect nudges on `online` / `visibilitychange` / `pageshow`, deep link `?room=` (removed from the URL after use), and service worker registration only in production.
- **Screens**:
  - Home: callsign, Create, a 4-box code entry that normalises as you type, and Join, which turns magenta when the code is complete.
  - Home also has Practice and Scan outfit (shows the saved colour), plus a settings sheet: sound, vibration, left-handed, skeleton, Lite/Full model with a note.
  - Home's How to play section, install button from `beforeinstallprompt`, and a dismissible iOS "Share, then Add to Home Screen" hint (both hidden when already installed). A "Rejoining room… / Could not rejoin [Forget]" notice covers the resume states.
  - Lobby, top to bottom: room code (tap to copy), Copy link, Share (falls back to copying), QR code of the invite link as SVG, and a hint when the page is on localhost.
  - Lobby player rows: colour, initial, name, crown, YOU, team, outfit colour or "Scan needed", online dot, Ready or Host, and a host-only two-tap kick.
  - Lobby also has a warning when 3 or more players haven't scanned, an outfit card with Scan, the team switch in teams mode, and settings shown as chips. The host edits settings in a collapsible panel. Footer: Ready for guests, Start for the host (disabled with a reason, 2 s lock against double taps). A "Last match results" button appears once a match has finished.
  - Results: winner banner (you win / X wins / your team wins / draw) and team scores. The table shows rank, name, K, D, accuracy and headshots. Footer: Back to lobby for the host, "Waiting for X…" for guests, and Leave. A victory or defeat jingle plays once.
- **styles.css**: the SPEC design tokens, neon dark look (perspective grid, scanlines, corner brackets, glowing buttons), safe-area insets, a two-column lobby on desktop, a landscape-phone layout and reduced motion. All class names avoid the game's `nt-` prefix.
- **PWA**: manifest (fullscreen with standalone fallback, orientation any, maskable icon).
  - sw.js keeps a versioned shell cache and a separate model/WASM cache that survives updates.
  - Page loads try the network first (4 s timeout, then the cached copy, then an offline page). Build assets, icons, models and WASM come from the cache first. `/ws` and `/healthz` are never touched.
  - No `skipWaiting`, so an update takes over only after all tabs of the old version close.
  - Icons (neon crosshair) were generated with Pillow by a script in my scratch folder.

**Contract deviation:** the Home, Lobby and Results factories take a `ShellContext`, which extends AppContext. Only main.ts calls them, so nothing else is affected.

## Files

- client/index.html
- client/src/main.ts
- client/src/net/Connection.ts
- client/src/net/Connection.test.ts
- client/src/state/RoomStore.ts
- client/src/state/RoomStore.test.ts
- client/src/state/settings.ts
- client/src/ui/dom.ts
- client/src/ui/widgets.ts
- client/src/ui/toast.ts
- client/src/ui/router.ts
- client/src/ui/routing.ts
- client/src/ui/routing.test.ts
- client/src/ui/errors.ts
- client/src/ui/install.ts
- client/src/ui/qr.ts
- client/src/ui/format.ts
- client/src/ui/format.test.ts
- client/src/ui/shell.ts
- client/src/ui/styles.css
- client/src/ui/screens/HomeScreen.ts
- client/src/ui/screens/LobbyScreen.ts
- client/src/ui/screens/ResultsScreen.ts
- client/public/manifest.webmanifest
- client/public/sw.js
- client/public/robots.txt
- client/public/icons/icon-192.png
- client/public/icons/icon-512.png
- client/public/icons/icon-maskable-512.png
- client/public/icons/apple-touch-icon.png
- client/public/icons/favicon-32.png

## Tests

- `npx vitest run client/src/net client/src/state client/src/ui`: 4 files, 54/54 passed.
  - Connection.test.ts, 18 tests: mock socket, backoff and jitter, 8 s cap, connect during backoff, `close()`, connect and pong timeouts, ping round-trip average and median clock offset, garbage messages, failing listeners.
  - RoomStore.test.ts, 20 tests: welcome/room/shot/respawn patches, session save and auto-resume, SESSION_EXPIRED, left kicked/replaced, local and offline leave, queued create/join, a Connection + store reconnect case, and settings parsing.
  - routing.test.ts and format.test.ts, 16 tests: phase routing, labels, start-block reason, scan warning, winner banner, QR geometry, iOS detection, code normalisation.
- `npx vitest run` (whole project): 39 files, 560/560 passed.
- `npx tsc -p tsconfig.json --noEmit`: no errors in the whole project.
- `npm run build`: succeeded (client built and precompressed, server 71.4 KB).

## Verification

Production build served by `PORT=8790 node dist/server/index.mjs`, two separate Chromium browsers with the solo_portrait.y4m fake camera at 390x844. Script: /tmp/claude-0/s/732397977369/scratchpad/app/verify.mjs. Final run: ALL CHECKS PASSED, no page errors.

Checks it made:
- `__neontag.route` is `home` at start. The host creates a room and Start is disabled with one player.
- The guest opens `/?room=<code lowercase>`: the code is pre-filled and normalised, Join has focus, and the query is removed from the URL. Typing "o0-" + code + "zz" normalises to the code.
- Both lobbies list Alice,Bob. Start is enabled for the host; the guest has no Start and no kick buttons.
- Host sets Teams, 2 min, 5 kills; the guest's summary shows them. The team switch is visible and the host sees the guest change team.
- Ready → not ready → ready shows on the host.
- Guest reload resumes the same player id, and the host still sees 2 players.
- Kick: the first tap arms it, the second kicks. The guest goes Home with "The host removed you from room X", its session is cleared and the code is pre-filled. Start is disabled again; the guest rejoins.
- Host starts and both reach the game route. The host ends the match via hud-menu → menu-end → confirm-ok and both show Results. The guest sees "Waiting for Alice…" and no Back button; the table has 2 rows. Back to lobby takes both to the lobby, where "Last match results" shows.
- Service worker: ready resolves, active and controlling the page. The shell cache holds /, the manifest, icons and the main JS, CSS and vision worker chunk. The model cache holds pose_landmarker_lite.task and the WASM module files, cached from the vision worker. The manifest is fullscreen with a maskable icon.

Second script, /tmp/claude-0/s/732397977369/scratchpad/app/extra.mjs, PASSED:
- Install button appears on a synthetic beforeinstallprompt and hides after use.
- The settings sheet saves the model and left-handed choices to localStorage, closes on Escape, and the settings survive a reload.
- With an iPhone user agent the install hint shows, can be dismissed, and stays dismissed after reload.
- Desktop lobby screenshot at 1280x800.

Dev server smoke test on :5183 (`--bypass-lock`): Home renders, the deep link pre-fills AB2C, no service worker is registered in dev, no page errors.

Screenshots (all viewed in /tmp/claude-0/s/732397977369/scratchpad/app/shots/):
- home_full.png, home_deeplink.png, home_kicked.png, home_settings.png, home_ios.png
- lobby_host.png, lobby_guest.png, lobby_host_settings.png, lobby_desktop.png
- results_host.png, results_guest.png
- game_host.png (game screen, not my module)

Changes made after looking at them:
- The lobby was reordered so the players list sits right under the code and QR instead of below the settings.
- The outfit card was made one row with an inline Scan button.
- Host settings now collapse behind Edit/Done.
- Empty code boxes show a placeholder dot, and Join turns magenta once the code is complete.
- On Results, Back to lobby now takes a full-width row (it was wrapping onto two lines).
- The icon's highlight line was centred inside the neon ring.

The final screenshots look like a finished neon sci-fi game UI. The game server (PID 3523) and the dev server (PID 4393) were stopped; all Playwright browsers closed.

## Integration notes

- **Wiring in main.ts:**
  - `InstallManager` is created first (catches `beforeinstallprompt` early).
  - Then settings, Connection(`defaultSocketUrl()`), RoomStore, Camera, Sfx, Haptics and the Toaster.
  - The one context object is a `ShellContext`; the game and calibration screens receive it as a plain AppContext.
- **`ctx.conn` is a thin wrapper around the Connection:** `send({t:'leave'})` goes through `store.leave()`. That forgets the session and room at once, so no resume happens later, and fires onLeft('left'), which goes Home and toasts "You left room X". GameController's own navigate-home afterwards does nothing.
- **Global routing** (`phaseNavigation` in ui/routing.ts):
  - Only a phase change or a welcome navigates. countdown/playing → game(online); ended → results; lobby → lobby.
  - Someone on calibrate(lobby) is not pulled away when the phase becomes lobby.
  - Navigating to lobby, results or online game without a room goes Home instead.
- **Debug hook:** `window.__neontag.route` is always written on the current object, so it keeps working after GameController replaces `__neontag` with a copy. Route names are home, lobby, calibrate, game, results.
- **Listener order:** store and connection listeners run in registration order, and a listener removed during an emit is skipped. The store notifies change listeners first, then welcome listeners.
- **Settings:** `saveSettings` sanitises the patch, mutates `ctx.settings` in place, saves it, and applies `sfx.setMuted`, `haptics.setEnabled` and `pipeline.setModel`. GameController calling setMuted/setEnabled itself as well is harmless.
- **Test ids for e2e:**
  - Screens: screen-home, screen-lobby, screen-results.
  - Shared: conn-status (`data-state`), toasts / toast.
  - Home:
    - Main: home-name, home-create, home-code (one invisible input drawn as 4 boxes; `fill()` works), home-join, home-practice, home-scan.
    - Settings: home-settings, settings-sheet, settings-model, settings-sound, settings-haptics, settings-lefthanded, settings-skeleton, sheet-close.
    - Rejoin and install: home-return, home-install, home-ios-hint, home-ios-hint-close, home-howto.
  - Lobby:
    - Invite: lobby-code, lobby-copy, lobby-share, lobby-localhost-hint.
    - Players: lobby-count, lobby-players; each row is lobby-player with `data-player-id` and classes is-me / is-ready / is-offline; inside a row: lobby-player-name, lobby-player-ready, lobby-kick (tap twice).
    - Actions: lobby-ready, lobby-start, lobby-leave, lobby-scan, lobby-team (`[data-value=0|1]`), lobby-results, lobby-scan-warning.
    - Settings: lobby-settings, lobby-settings-edit (host: opens the controls), lobby-setting-<key> `[data-value=…]`, lobby-settings-summary.
  - Results: results-banner, results-title, results-teams, results-table, results-row, results-back, results-leave, results-waiting.
- **Service worker:**
  - Caches: `neontag-shell-v1` (bump `VERSION` in sw.js to drop old shell entries) and `neontag-models-v1` (survives app updates).
  - No `skipWaiting`, so a new version takes over only after all old tabs close.
  - Registered only when `import.meta.env.PROD`.
- **Icons:** generated by `python3 -I /tmp/claude-0/s/732397977369/scratchpad/app/make_icons.py client/public/icons` (Pillow).

## Issues and limitations

- Contract deviation: createHomeScreen, createLobbyScreen and createResultsScreen take ShellContext (AppContext plus the concrete RoomStore, InstallManager and a small join-code state) instead of a plain AppContext. Only main.ts calls them; GameScreen and CalibrateScreen still get an AppContext.
- RoomStore's shot patch goes a little beyond the SPEC minimum (target health/alive, shooter shots/hits): it also updates kills, deaths, respawnAt (shot time + respawnSec) and protectedUntil, so the HUD changes straight away. The full snapshot the server sends right after a kill replaces all of it, so nothing is double-counted.
- vite.config.ts (not mine) always proxies /ws and /healthz to port 8787, so a dev server on any other port can only play against a game server on 8787. My game-flow checks therefore ran on the production build at :8790; the dev server on :5183 got only a smoke test.
- The SPEC fonts (Rajdhani, Orbitron) are not bundled because there is no runtime CDN, so text falls back to Segoe UI / system-ui. Bundling them would need font files added to the project.
- The install button was tested only with a synthetic beforeinstallprompt event; a real Android Chrome install prompt cannot be triggered in headless Chromium. iOS is detected from the user agent (iPhone/iPad/iPod, or a Mac user agent with touch for iPadOS).
- The shell cache keeps earlier builds' hashed assets until VERSION in sw.js is bumped. Growth per release is bounded, but release builds should bump it.
- On localhost the QR code and invite link point to localhost, which other phones cannot use. The lobby shows a hint about this (use the server's Network URL); the server's /healthz does not report the LAN URL, so the page cannot show it.

