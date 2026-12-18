# Module report: Gameplay (client/src/game, Game/Calibrate screens)

Final report returned by the module engineer at the end of the build (archived verbatim). Screenshot and scratch paths under /tmp refer to the build sandbox and no longer exist. The code and SPEC.md are the source of truth if they disagree.

## Summary

I finished the gameplay module from SPEC §7.3 and §7.4. Practice mode, online mode and the outfit scan all work in the browser: nameplates and health bars sit over the people, firing, hits, kills and respawns work, and there were no console errors in any run.

What this attempt did:
- **Reviewed the attempt-2 files.** WeaponState, PracticeAuthority, targeting, signatureStore, hudFormat, dom, overlays, Hud and GameController were complete. The targeting rules match the SPEC: a shot only claims an aimed enemy or dummy that is alive with confidence > 0; allies, unidentified and dead people are misses.
- **Fixed the one typecheck error** in GameController: its subscription wrapper only accepted one-argument callbacks; it now accepts any.
- **Created `GameScreen.ts` first**, so the app shell's imports resolve. It is a thin wrapper around GameController and loads `game.css`.
- **Wrote `CalibrateScreen.ts`:**
  - Selfie camera by default, with a "Back camera" toggle so a friend can scan you. Mirrored preview.
  - A dashed outline shows where to stand; the live skeleton is drawn only when a detection arrives, not every display frame.
  - Status prompt, progress ring, then the colour swatch with a quality hint, and Save / Rescan / Cancel.
  - Loading and camera-error screens with Retry. Pauses when the page is hidden and restarts the camera if needed.
  - Save stores the signature locally and, when in a room, sends the `signature` message, then goes back to `returnTo`.
  - While mounted it exposes `window.__neontag.calibration()` for tests.
- **Wrote `game.css`:**
  - All rules are scoped under the two screen roots, using the SPEC 7.6 colour variables with fallbacks.
  - Respects notch/safe-area insets, works in portrait and landscape (compact controls on short screens), all controls at least 56 px.
  - Left-handed mirroring; text selection, long-press menus and double-tap zoom are blocked on the play area.
  - `color-mix()` is only used where supported (Chrome 100–110 lack it).
  - Honours reduced-motion settings.
- **Fixes made after looking at screenshots:**
  - The kill feed sat on top of nameplates; it now sits just under the top bar and moves down while the connection banner shows.
  - The shield timer wrapped inside the health panel; it is now a badge under it.
  - The health panel width adapts so the match timer never touches it.
  - The countdown now sits above the crosshair.
  - Kill feed and hit notices are cleared when a new match starts.
  - Button contrast on bright scenes, error-card button text, and the scan-screen title width.
  - The screen roots' z-index was lowered from 10 to 1 so app toasts stay visible.
- **Wrote the harness, `client/dev/game.html` + `game.ts`:**
  - Real Camera, VisionPipeline, Sfx and Haptics.
  - An in-memory fake connection, room store and server that apply the SPEC §4.3 shot, block, kill, respawn, phase and end rules, with me, BOB and optionally CARA.
  - `window.__game` helpers include `hitMe`, `shoot`, `kill`, `respawn`, `setPhase`, `end`, `setConnection`, `setSignature`, `sent`, `room`, `mount` and `unmount`; `routes` and `toasts` record navigations and toasts.
  - URL options: `?screen=calibrate|game`, `mode=practice|online`, `players=1|2`, `phase`, `teams=1`, `host=0`, `left=1`, `skeleton=1`, `latency`, `bobsig=1`.

## Files

- client/src/ui/screens/GameScreen.ts
- client/src/ui/screens/CalibrateScreen.ts
- client/src/ui/game.css
- client/dev/game.html
- client/dev/game.ts
- client/src/game/GameController.ts
- client/src/game/Hud.ts
- client/src/game/overlays.ts
- client/src/game/dom.ts
- client/src/game/hudFormat.ts
- client/src/game/hudFormat.test.ts
- client/src/game/WeaponState.ts
- client/src/game/WeaponState.test.ts
- client/src/game/PracticeAuthority.ts
- client/src/game/PracticeAuthority.test.ts
- client/src/game/targeting.ts
- client/src/game/targeting.test.ts
- client/src/game/signatureStore.ts
- client/src/game/signatureStore.test.ts

## Tests

- `npx vitest run client/src/game`: 5 test files, 48 of 48 tests passed, 0 failed.
- `npx tsc -p tsconfig.json --noEmit`: no output at all, so 0 errors in my files and in the whole project (including the app-shell files that existed at the time). Re-run after the last edits.
- The new code (screens, CSS, harness, HUD) needs a browser, so it was checked with Playwright rather than unit tests.

## Verification

**Setup:** Vite dev server on port 5184 (started with --bypass-lock). Playwright Chromium with the fake camera, deviceScaleFactor 1. Scripts are in /tmp/claude-0/s/732397977369/scratchpad/game/. I viewed every screenshot I relied on, mostly as contact sheets. Every run had 0 console errors and 0 page errors.

**1. Practice mode** (solo_portrait, 390x844): passes.
- A "DUMMY 1" nameplate with health bar and aim brackets sits above the head; the dummy is aimed and "LOCKED · DUMMY 1" shows.
- Delegate CPU, in a worker, about 15 detection fps.
- One real pointer press on FIRE takes the dummy from 100 to 80 HP; the damage number and confirmed hit appear.
- Five presses: kill, de-rez burst, "ELIMINATED" stamp, nameplate "ELIMINATED · 3s", crosshair "DOWN". Respawn at 100 HP after 3 s.
- Switching to the rifle and holding FIRE for 1 s fired 10 shots.
- Emptying the magazine starts an automatic reload: amber FIRE labelled RELOAD and a progress bar, back to 30/30 afterwards.
- Screenshots: /tmp/claude-0/s/732397977369/scratchpad/game/shots/p1-practice-idle.png through p6-practice-reload.png.

**2. Online mode** (fake store, one opponent): passes.
- The person is labelled BOB (enemy, confidence 0.6).
- My FIRE press sends `shot` seq 1 with a torso hit; the fake server lowers BOB to 80 and the hit is confirmed.
- `__game.hitMe(30)`: red/pink damage edges, HUD HP 70, notice "HIT BY BOB −30".
- Countdown: "3 / GET READY", firing locked, then "GO! / FIGHT".
- Death overlay: "ELIMINATED" with "BY BOB · RESPAWN IN 5" and a progress bar. Respawn brings HP back to 100 with a shield and the cyan spawn-protection glow.
- Connection-lost banner appears and firing is blocked while it shows.
- The menu works: sound, vibration, left-handed, skeleton, host-only "End match for everyone", "Leave match".
- Leave: after confirming, `{t:'leave'}` is sent and the app goes home. Afterwards `__neontag.debug` is removed, the camera and pipeline are stopped, and the DOM is empty.
- `window.__neontag.debug()` values are sane: phase, myHealth, alive, weapon, ammo, tracks with ids, playerId, confidence, aimed and x/y, lastShotSeq, hitsConfirmed, visionFps 15, inferenceMs about 49, delegate CPU, inWorker true. The extras (myId, targets with names and health, pendingShots 0, renderErrors 0, …) are also present.
- Screenshots: /tmp/claude-0/s/732397977369/scratchpad/game/shots/o1-online-bob.png through o9-confirm.png. These are from before the layout fixes; the fixed versions are x1-countdown.png, x2-respawn-feed.png, f1-countdown.png and f3-ended.png.

**3. Outfit scan:** passes.
- solo_portrait gives swatch #141414, "Good scan", 12 samples, 56-value signature. solo_red_portrait gives #d9302b.
- Each scan took about 1.9 s.
- Save sends the `signature` message, writes localStorage 'neontag.signature', shows the "Outfit saved" toast, goes back to the lobby and unmounts cleanly.
- Screenshots: /tmp/claude-0/s/732397977369/scratchpad/game/shots/c1-scanning-black.png (mirrored preview, skeleton on the body, ring at 42%), c2-done-black.png, f5-calibrate.png (title fixed).

**4. Landscape 844x390:** passes.
- Teams mode on the duo fixture with the two scanned signatures: left person is BOB (enemy, confidence 1, blue team plate), right person is CARA (ally, confidence 1, green plate).
- Nobody is under the crosshair, so the shot is correctly sent as a miss.
- Practice in landscape shows DUMMY 1 and DUMMY 2.
- Screenshots: /tmp/claude-0/s/732397977369/scratchpad/game/shots/l1-landscape-teams.png and f4-landscape-practice.png.

**5. Robustness:**
- Loading overlay during start-up ("Warming up · 80%"): r1-loading.png.
- Camera denied (getUserMedia made to reject with NotAllowedError, iPhone user agent): help card with iOS steps first, then Android (r2-camera-denied.png). Retry recovers and the dummy appears.
- Page hidden: 0 frames drawn and the pipeline stops. Page shown again: the stopped camera restarts, the pipeline runs and BOB is re-identified.
- Leak check across mount and unmount: window listeners go 16 → 21 → 16, document listeners 0 → 1 → 0, and 0 animation-frame calls per second after unmount.
- Scope: zoom ×1.5 with the reticle, BOB still aimed, a torso hit is confirmed (f2-scope.png).
- Host "End match" sends `end`; the screen shows MATCH OVER, zoom resets and firing is disabled.
- Left-handed mode mirrors the controls (x3-left-handed.png).

**Cleanup:** my Vite server (PIDs 1201, 1202, 1215, 1216) is stopped, port 5184 no longer answers, and no browsers are left running.

## Integration notes

**Imports (SPEC §3):**
- `createGameScreen(ctx, 'online'|'practice')` from `ui/screens/GameScreen`.
- `createCalibrateScreen(ctx, 'lobby'|'home')` from `ui/screens/CalibrateScreen`.
- `saveSignature(result)`, `loadSavedSignature()` (returns `{signature, swatch}` or null; localStorage key 'neontag.signature') from `game/signatureStore`. HomeScreen already imports `loadSavedSignature`.
- Both screens import `ui/game.css` themselves; main.ts does not need to.

**Wiring for main.ts:**
- Screens mount into the given root as a full-screen fixed layer with z-index 1. App toasts need a positive z-index (any value) to stay above the game.
- Each screen moves `ctx.camera.video` into its own stage and removes it on unmount; nothing else should hold the video element at the same time.
- On unmount: camera stopped, `pipeline.stop()` (never `dispose()`), crop reset to full frame, wake lock released, heartbeat sound stopped.
- `ensureVision(onProgress)` should pass the callback to `pipeline.init(onProgress)`; VisionPipeline supports several progress listeners. On failure the screens show a Retry button that calls `ensureVision` again.
- The game screen does not navigate when the phase changes; main.ts does. While the phase is 'ended' it shows "MATCH OVER" until the app moves to results.
- "Leave match" sends `{t:'leave'}`, then `navigate({name:'home'})`. If the app also navigates home when it receives `left`, that second navigation must be harmless.
- Practice: "Exit" and the menu's "Exit practice" navigate home.
- Sound is unlocked on the first pointerdown in the game; the lobby should already have unlocked it from the Start/Ready tap.
- The in-game menu calls `ctx.saveSettings` for muted, haptics, leftHanded and showSkeleton, plus `sfx.setMuted` / `haptics.setEnabled`. The game reads `ctx.settings` live.
- The calibrate screen sends `signature` only when Save is pressed while `ctx.store.room` exists. Re-uploading a saved signature after joining a room (via `loadSavedSignature`) is the lobby's job.

**Debug hooks:**
- While mounted, `window.__neontag.debug()` returns the SPEC GameDebugState plus extras: mode, myId, magazine, reloading, switching, zoom, shotsFired, pendingShots, kills, deaths, countdown, overlay, errorKind, firingAllowed, connection, frames, detections, renderErrors, screen, targets[] (name, relation, health, alive, protected, confidence, aimed, headTop, origin) and practice stats.
- `window.__neontag.calibration()` exists while the scan screen is mounted.
- Both keep other `__neontag` keys such as `route` and remove only their own key on unmount.

**Test ids for end-to-end tests:**
- Game: game-screen, hud-fire, hud-reload, hud-switch, hud-scope, hud-menu, hud-exit, hud-vitals, hud-weapon, hud-practice, hud-timer, hud-ping, hud-connection, hud-killfeed, hud-notices, hud-countdown, hud-center-msg, hud-death.
- Menus and overlays: menu, menu-<resume|sound|haptics|lefthand|skeleton|end|leave|exit>, confirm-ok, confirm-cancel, loading-overlay, error-overlay (data-kind e.g. camera:denied), error-retry, error-exit.
- Scan screen: calibrate-screen, cal-status, cal-panel, cal-result, cal-swatch, cal-quality, cal-save, cal-retry, cal-cancel, cal-flip.
- The action buttons react to pointerdown and FIRE uses pointer capture, so Playwright should use mouse down/up or touch on the element's centre.
- Desktop keys: Space/Enter fire (hold for automatic), R reload, Q switch, E/Z scope, Esc menu.

**Harness:** run `NO_HTTPS=1 npx vite --port 5184 --strictPort --bypass-lock`, then open `/dev/game.html?mode=practice|online&players=1|2&phase=playing|countdown&teams=1&left=1` or `?screen=calibrate&returnTo=lobby|home&room=0`.

## Issues and limitations

- Contract note: GameDebugState.phase is 'practice' in practice mode (it is not a server Phase). In practice mode myHealth is always 100 and alive is always true, because nothing shoots the player.
- window.__neontag gains a 'calibration' key while the scan screen is mounted. The SPEC lists only {route, debug?}; the extra key is additive and is removed on unmount.
- FX module (not mine, left as is): the damage vignette mixes in the attacker's colour, so a hit from a magenta player tints the whole screen pink even for 30 damage. The fx engineer reported this as deliberate.
- In headless Chromium without the permission UI, getUserMedia fails with NotSupportedError 'Not supported', which the Camera module maps to the 'unknown' code. The 'denied' help screen was therefore tested by injecting NotAllowedError. Real browsers should give NotAllowedError when the user denies access.
- Kill-feed rows are top-right under the top bar. If a person's head is at the very top of the frame, a row can briefly cover that nameplate for up to 5 s; the rows are small and semi-transparent.
- The first-person gun is always drawn bottom-right by the fx module (as the SPEC says). In left-handed mode the weapon panel and RELOAD/SWITCH therefore sit over the gun's grip. In landscape the gun covers part of the right half of the view, as the fx engineer reported.
- Not tested on real phones: iOS Safari / Android Chrome, the wake lock, vibration, the iOS camera track ending in the background, and safe-area insets. Only headless Chromium with software rendering was available. Hiding the page was simulated by overriding document.hidden and stopping the camera.
- The harness's FakeServer copies the server rules but is not the real server. End-to-end tests against the real server and Connection/RoomStore are left to the integration step.
- Not my file: client/index.html (app shell) does not exist yet, so Vite prints a dependency-scan warning. The harness works anyway.

