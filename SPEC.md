# NeonTag AR — Technical Specification

Multiplayer augmented-reality laser tag for phones, played in a mobile browser (installable PWA).
Players in the same physical space point their phones at each other. On-device ML pose detection
finds people in the camera feed; each opponent gets a floating **name + health bar above their head**;
shots are drawn as **laser tracers, impacts and damage effects on the opponent's body**. Players join a
match with a short **room code** (or link / QR code).

This document is the contract between modules. Type-level contracts live in
`shared/constants.ts`, `shared/protocol.ts` and `client/src/types.ts` — implement them exactly.

---

## 1. Game flow

1. **Home** — enter a name (remembered), then **Create room**, **Join room** (4-character code), or
   **Practice** (solo, offline: every detected person becomes a training dummy). `/?room=ABCD` deep links
   pre-fill the join code.
2. **Lobby** — shows the big room code (tap to copy), Share button (Web Share API / copy link), a QR code of
   the join link, the player list (colour, name, host crown, ready tick, outfit swatch, team, connection),
   **Scan my outfit** (calibration), **Ready** toggle, the **match length** up front (issue #53: the host picks
   2 / 3 / 5 / 10 min — `SETTINGS_OPTIONS.durationSec`, default 5 — in one tap on a segmented picker, no Edit
   needed, sent as the existing `settings` message; guests see the chosen length in large type, read-only), the
   other host-only match settings behind **Edit** (mode FFA/Teams, kill limit, max health, respawn time; a
   read-only chip summary otherwise), host-only **Start** (needs ≥ 2 connected players) and kick buttons. The
   in-game HUD clock starts at the chosen length.
   Tip text: *"Wear different coloured tops. With 3+ players everyone should scan their outfit so the game
   can tell you apart."*
3. **Outfit scan (calibration)** — selfie camera by default (toggle: back camera, "let a friend scan you").
   Live mirrored preview with a skeleton guide; status prompts (step back / come closer / hold still /
   only one person please); progress ring; result swatch; **Save** uploads the signature (`signature` msg).
4. **Countdown** 3-2-1-GO (server phase `countdown`, 3 s), then **Game**:
   - Full-screen back camera. Overlay canvas draws for every detected person: name + health bar above the
     head (player/team colour; grey "?" when unidentified), shield bubble while spawn-protected,
     "ELIMINATED · 3s" when dead.
   - Centre crosshair; turns red with the target's name when on an enemy ("LOCKED · BOB"), green on allies.
   - Big **FIRE** button (hold for automatic weapons), **Reload**, **Weapon switch** (3 weapons), **Scope**
     (zoom; also improves long-range detection because only the zoomed region is analysed).
   - HUD: own health bar, ammo / magazine, weapon name, kills & deaths, match timer, team scores, kill feed,
     ping indicator, "Hit by ALEX −20" notices.
   - Shooting: muzzle flash + recoil on the first-person weapon, laser tracer to the crosshair, impact burst
     + glowing scorch mark that sticks to the body, floating damage number, hit marker; kill = body
     "de-rez" particle burst + "ELIMINATED". Opponents firing at you flash at *their* hands on your screen.
   - Getting hit: red vignette, screen shake, vibration, sound. At 0 HP: grey screen, "ELIMINATED by X",
     respawn countdown; then 3 s spawn protection.
5. **Results** — winner banner, standings (rank, name, K, D, accuracy, headshots), team score; host:
   **Back to lobby**; everyone: **Leave**.

Reconnect: a player who reloads the page or loses the network for < 60 s resumes their slot automatically.

---

## 2. Tech stack & constraints

- TypeScript (strict), no UI framework (plain DOM + CSS), Vite 8 for the client, Node ≥ 20 + `ws` server.
- Pose detection: `@mediapipe/tasks-vision` 1.4.0 `PoseLandmarker` (33 BlazePose landmarks, `numPoses`
  up to 4, VIDEO running mode), self-hosted model + WASM (`client/public/models`, `client/public/mediapipe/wasm`,
  fetched by `scripts/fetch-assets.mjs`). **No CDN at runtime.**
  - Run it in a **module Web Worker** with `FilesetResolver.forVisionTasks(<abs url of /mediapipe/wasm>, true)`
    (the `true` = ES-module loader; the classic loader fails in module workers). Verified working in headless
    Chromium (CPU ≈ 90 ms/frame on the test machine; phones with GPU ≈ 20–40 ms).
  - Try `delegate: 'GPU'` first, fall back to `'CPU'`. If the worker cannot start, fall back to running on the
    main thread (`useModule=false` loader via script tag, or `true` if that works).
  - Frames: draw the video (or the crop region) into a canvas no larger than `detectMaxSize` (640) on the longest
    side, `createImageBitmap(canvas)`, transfer to the worker. `regionOfInterest` is NOT supported by
    PoseLandmarker — cropping is done by us. `detectForVideo` timestamps must strictly increase.
- Target browsers: Android Chrome ≥ 100, iOS Safari ≥ 16.4 (module workers, OffscreenCanvas 2D). Camera needs
  a secure context (HTTPS or localhost).
- Sounds are synthesized with WebAudio (no audio files). Icons are generated PNGs.
- Performance rules (mobile): render loop at display rate via `requestAnimationFrame`; never block it on
  detection; avoid per-frame allocations in hot paths where easy; **no `shadowBlur`** in per-frame drawing
  (use cached glow sprites / additive `'lighter'` compositing); canvas DPR capped at 2.
- Security: render user-provided strings (names) with `textContent` only; server validates every message.

---

## 3. Layout & module ownership

```
shared/constants.ts      CONTRACT (weapons, limits, colours, settings, descriptor layout)
shared/protocol.ts       CONTRACT (all WebSocket messages)
shared/rules.ts          server agent   pure rules shared by server + client
server/**                server agent   game server, static hosting, tests
client/src/types.ts      CONTRACT (all client module interfaces)
client/src/ar/**         vision agent   camera, worker pipeline, descriptor, tracker, identity, viewport, body model, calibration
client/src/fx/**         fx agent       canvas overlay renderer, particles, first-person weapon, screen effects
client/src/audio/**      fx agent       WebAudio SFX + haptics
client/src/net/**        app agent      WebSocket connection
client/src/state/**      app agent      RoomStore
client/src/ui/**         app agent      dom helpers, styles, Home/Lobby/Results screens   (except the two below)
client/src/ui/screens/GameScreen.ts       game agent
client/src/ui/screens/CalibrateScreen.ts  game agent
client/src/game/**       game agent     GameController, WeaponState, PracticeAuthority, HUD
client/src/main.ts, client/index.html, client/public/(manifest, sw.js, icons)   app agent
client/dev/**            each agent its own harness page: vision.html, fx.html (dev only, not shipped)
scripts/make-test-video.py  fixtures: e2e/fixtures/{solo_landscape,solo_red_landscape,duo_landscape,empty_room}.{png,y4m}, person.png
e2e/**                   integration (Playwright)
```

Fixed module entry points (other modules import exactly these names):

| File | Export | Implements |
|---|---|---|
| `client/src/ar/Camera.ts` | `class Camera`, `class CameraError` (`code: CameraErrorCode`) | `CameraController` |
| `client/src/ar/VisionPipeline.ts` | `class VisionPipeline` (`constructor(opts?: Partial<VisionOptions>)`) | `VisionPipelineApi` |
| `client/src/ar/Tracker.ts` | `class Tracker` | `TrackerApi` |
| `client/src/ar/IdentityResolver.ts` | `class IdentityResolver` | `IdentityResolverApi` |
| `client/src/ar/Viewport.ts` | `class Viewport` | `ViewportApi` |
| `client/src/ar/BodyModel.ts` | `buildBody(landmarks, viewport): BodyShapes \| null`, `hitTestBody(body, p, tolerancePx): BodyHit \| null`, `anchorToScreen(body, anchor): Vec2`, `screenToAnchor(body, p): BodyAnchor` | — |
| `client/src/ar/descriptor.ts` | `computeDescriptor(img: {data, width, height}, landmarks): number[] \| null`, `descriptorDistance(a, b): number \| null`, `averageDescriptors(list): number[] \| null`, `descriptorSwatch(desc): string` | — |
| `client/src/ar/Calibration.ts` | `class Calibration` | `CalibrationApi` |
| `client/src/fx/FxEngine.ts` | `class FxEngine` (`constructor(canvas: HTMLCanvasElement)`) | `FxEngineApi` |
| `client/src/audio/Sfx.ts` | `class Sfx` | `SfxEngineApi` |
| `client/src/audio/Haptics.ts` | `class Haptics` | `HapticsApi` |
| `client/src/net/Connection.ts` | `class Connection` (`constructor(url: string)`) | `ConnectionApi` |
| `client/src/state/RoomStore.ts` | `class RoomStore` (`constructor(conn: ConnectionApi)`) | `RoomStoreApi` |
| `client/src/ui/screens/HomeScreen.ts` etc. | `createHomeScreen(ctx): Screen`, `createLobbyScreen(ctx)`, `createResultsScreen(ctx)` (`ctx: ShellContext` = `AppContext` + RoomStore + install manager + join-code state; only main.ts calls them) | `Screen` |
| `client/src/ui/screens/GameScreen.ts` | `createGameScreen(ctx, mode: 'online' \| 'practice'): Screen` | `Screen` |
| `client/src/ui/screens/CalibrateScreen.ts` | `createCalibrateScreen(ctx, returnTo: 'lobby' \| 'home'): Screen` | `Screen` |
| `shared/rules.ts` | see §4.4 | — |

`window.__neontag` (test/debug hook, set by main.ts and the game screen): `{ route: string, debug?: () => GameDebugState, calibration?: () => CalibrationDebugState }`
where the game screen provides
`GameDebugState = { phase, myHealth, alive, weapon, ammo, tracks: {id, playerId, confidence, aimed, x, y}[], lastShotSeq, hitsConfirmed, visionFps, inferenceMs, delegate, inWorker }`
(plus test extras such as `targets`, `kills`, `deaths`, `pendingShots`, `firingAllowed`; `phase` is `'practice'` in practice mode)
and the outfit-scan screen provides `calibration()` (`{ status, fraction, done, swatch, quality, samples, ... }`) while mounted.

---

## 4. Server (`server/**`, `shared/rules.ts`)

### 4.1 Process
- `server/index.ts`: env `PORT` (default 8787), `HOST` (0.0.0.0), `STATIC_DIR` (default `dist/client`
  relative to the project root), flag `--https` (or env `HTTPS=1`) → HTTPS using `TLS_CERT`/`TLS_KEY` files if set,
  otherwise an auto-generated self-signed cert (`selfsigned`, cached in `certs/`; SANs = localhost names,
  127.0.0.1, ::1 and the LAN **IPv4** addresses only — rotating IPv6 addresses would re-issue it), and print LAN URLs
  (`https://<lan-ip>:<port>`). Graceful shutdown on SIGINT/SIGTERM.
- Routes: `GET /healthz` → `{ ok: true, rooms, players, uptimeSec }`; `/ws` → WebSocket upgrade
  (`ws` `noServer`, `maxPayload: MAX_MESSAGE_BYTES`); everything else → static files from `STATIC_DIR`:
  correct MIME (`.wasm` application/wasm, `.task` application/octet-stream, `.webmanifest`
  application/manifest+json, `.mjs/.js` text/javascript ...), serve precompressed `.br` / `.gz` siblings when the
  client accepts them (`Vary: Accept-Encoding`), `Cache-Control: public, max-age=31536000, immutable` for
  `/assets/*`, `max-age=86400` for `/models/*` and `/mediapipe/*`, `no-cache` for HTML and `sw.js`; SPA
  fallback to `index.html` for extension-less GETs; path traversal safe; HEAD support; 404 otherwise.
  Headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `Permissions-Policy: camera=(self)`, `Cross-Origin-Opener-Policy: same-origin`.
- WebSocket keepalive: protocol-level ping every 15 s; terminate connections that miss a pong.

### 4.2 Rooms
- `create` → new room with a random unused code (`ROOM_CODE_LENGTH` chars of `ROOM_CODE_ALPHABET`,
  crypto RNG), creator = host. `join` → code is normalized (uppercase, trimmed); errors `ROOM_NOT_FOUND`,
  `ROOM_FULL` (`MAX_PLAYERS`). Joining is allowed in any phase; a player joining during `playing` spawns alive
  with full health and spawn protection. Protocol version mismatch (`v`) → `VERSION_MISMATCH`.
  Too many failed joins per connection → `RATE_LIMITED`. `create` also takes a token from one server-wide
  bucket (`ROOM_CREATE_RATE_PER_SEC`, `ROOM_CREATE_BURST`): empty → `RATE_LIMITED` (ADR-0017). A connection
  whose player was kicked from a room cannot `join` that room again → `INVALID_STATE` ("The host removed you
  from this room").
- Player ids and tokens: crypto-random (ids 10+ chars url-safe, tokens ≥ 128 bits). `welcome` carries them.
- Names: `sanitizeName` — strip control chars / zero-width chars, collapse whitespace, trim, max
  `MAX_NAME_LENGTH` code points; empty → `Player N`. Duplicate names in a room get a ` 2`, ` 3` suffix.
- Colours: first `PLAYER_COLORS` entry not used by another player in the room.
- Teams: in `teams` mode new players join the smaller team (tie → team 0). Switching the mode to teams
  auto-balances everyone; switching to FFA sets `team = null`. `team` message allowed in lobby only.
- Disconnect → `connected=false`, `ready=false`; the slot is kept `RECONNECT_GRACE_MS`, then the player is
  removed. `resume` with matching id+token re-attaches (old socket, if still open, gets `left{replaced}` and is
  closed). `leave` removes immediately. Host leaves/disconnects → host passes to the earliest-joined connected
  player (or earliest-joined at all). Room with no connected players for `EMPTY_ROOM_TTL_MS` → deleted; a room
  that never had a second player already after `LONELY_ROOM_TTL_MS` (ADR-0017).
  `MAX_ROOMS` → `SERVER_FULL` (logged as a warning, at most every 10 s).
- Every structural change broadcasts a `room` snapshot (to all connected players of that room). A player's own
  name / ready / team / signature change and the host's settings change broadcast only when something changed,
  and at most once per `PLAYER_UPDATE_INTERVAL_MS` per player right away; further changes are applied at once and
  sent in one coalesced snapshot by the next tick after that interval (ADR-0018).

### 4.3 Match
- `start` (host, lobby, ≥ `MIN_PLAYERS_TO_START` connected): teams auto-balanced if one team is empty;
  every player reset (health = maxHealth, alive, kills/deaths/shots/hits/headshots = 0, protectedUntil null,
  respawnAt null), `results = null`, phase `countdown`, `phaseEndsAt = now + COUNTDOWN_MS`.
- Tick (`SERVER_TICK_MS` interval while countdown/playing): countdown end → `playing`,
  `phaseEndsAt = now + durationSec*1000`; respawns due → alive, health = max, `protectedUntil = now +
  SPAWN_PROTECTION_MS`, broadcast `respawn` then `room`; playing time up → end(`time`).
  Remove expired disconnected players; if fewer than 2 players remain while playing → end(`not_enough_players`).
- `shot` handling (phase `playing` only, else ignored): shooter must be alive. Rate check per shooter
  (ADR-0019): token bucket `takeShotToken(bucket, weapon, now)` from `shared/rules.ts`, capacity `SHOT_BURST`
  shots of the weapon being fired, refilled with one shot per `WEAPONS[weapon].fireIntervalMs`. The bucket is
  kept in milliseconds of fire time (grows 1 ms per ms, capped at `SHOT_BURST * fireIntervalMs` of the weapon
  being fired; an accepted shot costs one `fireIntervalMs`), so switching weapons cannot raise the rate. Full
  when the player joins and at every match start; death / respawn do not touch it (it refills meanwhile).
  Rejected shots are dropped silently. Practice mode (`PracticeAuthority`) uses the same function.
  Accepted → `shots++`. If `hit` given: validate target (exists, not the shooter)
  — invalid → `blocked{unknown_target}`; target dead → `blocked{dead}`; disconnected → `blocked{disconnected}`;
  same team in teams mode → `blocked{friendly}`; `protectedUntil > now` → `blocked{protected}`. Otherwise
  `damage = WEAPONS[weapon].damage[zone]`, `health = max(0, health - damage)`, shooter `hits++`
  (`headshots++` if head). Health 0 → killed: target `alive=false`, `deaths++`, `respawnAt = now +
  respawnSec*1000`; shooter `kills++`; team score update; kill limit reached → end(`kill_limit`).
  Broadcast `shot` event (always, for accepted shots, including misses) — then a `room` snapshot if someone died.
  Anchor values are clamped to [-4, 4]; non-finite → null.
- End: phase `ended`, `phaseEndsAt = null`, `results` computed by `rankStandings` (+ winnerIds: all
  rank-1 players with ≥ 1 kill... if nobody scored, winnerIds = []), teams: winnerTeam = higher team score or
  null on draw. `lobby` (host) → phase `lobby`, everyone `ready=false`, results kept for display.
- `end` (host, playing/countdown) → end(`host_ended`).
- `settings` (host, lobby): each key must be a known key with a value from `SETTINGS_OPTIONS`.
- `signature`: array of exactly `DESCRIPTOR_LENGTH` finite numbers in [0, 1] (or null); swatch must match
  `^#[0-9a-fA-F]{6}$` (or null).
- Errors are sent only to the offending connection. Unknown / malformed messages → `BAD_REQUEST`
  (connection stays open). Messages from a connection not in a room (other than create/join/resume/ping)
  → `NOT_IN_ROOM`. Token bucket rate limit per connection (`MSG_RATE_PER_SEC`, `MSG_BURST`) → drop +
  occasional `RATE_LIMITED`.
- `ping` → `pong{id, clientTime, serverTime: Date.now()}` (works without a room).

### 4.4 `shared/rules.ts`
```ts
export function sanitizeName(raw: unknown, fallback: string): string
export function normalizeRoomCode(raw: string): string         // uppercase, strip non-alphabet chars, max length
export function isValidRoomCode(code: string): boolean
export function computeDamage(weapon: WeaponId, zone: HitZone): number
export interface ShotBucket { credit: number; at: number }      // banked fire time (ms) as of clock time `at`
export function createShotBucket(): ShotBucket                   // full bucket
export function resetShotBucket(bucket: ShotBucket): void        // refill to full (match start)
export function takeShotToken(bucket: ShotBucket, weapon: WeaponId, now: number, burst = SHOT_BURST): boolean
                                                                 // shot rate check (ADR-0019), mutates bucket
export function isValidSignature(sig: unknown): sig is number[]
export function isValidSettingsPatch(patch: unknown): patch is Partial<GameSettings>
export function rankStandings(players: PlayerState[]): Standing[]  // sort + ranks (ties share rank)
export function accuracy(shots: number, hits: number): number      // 0..1, 0 when no shots
export function clampAnchor(a: unknown): BodyAnchor | null
```

### 4.5 Tests (vitest)
Unit tests for rules + room/match logic with an injected clock (no real waiting), and integration tests that
start the real server on a random port and drive 2–3 `ws` clients through create → join → ready → start →
countdown → shots/hits/kill/respawn → end → lobby, reconnect/resume, host migration, kick, error cases,
static file serving (precompressed + MIME + SPA fallback + traversal).

---

## 5. Vision (`client/src/ar/**`)

### 5.1 Camera
`getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 },
frameRate: { ideal: 30 }, resizeMode: { ideal: 'none' } }, audio: false })` (`resizeMode: 'none'` stops Chrome from
cropping a portrait camera to the requested landscape aspect). The `<video>` has `playsinline`, `muted`, `autoplay`
attributes; `start()` resolves after `loadeddata` + `play()`. Switching facing stops the old tracks first.
**Fresh element per stream (ADR-0030, #49):** `video` is a getter and NOT stable for the app's lifetime. An element
that ever had a stream never gets a second one: `start()` first swaps it for a new `<video>` (same attributes,
`className` and inline style, put in the old one's place with `replaceWith` when it is in the DOM), then attaches
the stream. Screens append `camera.video` on mount and read it again wherever they use it after a `start()`
(GameController re-applies its zoom / mirror transform and moves VisionPipeline onto the new element — `start()`
with a different element restarts the loop; CalibrateScreen likewise). On `loadeddata` and the video `resize`
event the element sets an inline `object-fit: fill` for one animation frame, so Safari re-applies the stylesheet's
`cover` (it may paint a fresh stream as `contain` at first).
Maps DOMException names to `CameraErrorCode` (`NotAllowedError`→denied, `NotFoundError`/
`OverconstrainedError`→not_found, `NotReadableError`→in_use, missing `mediaDevices` / insecure context →
insecure_context / unsupported). Exposes intrinsic `videoWidth/Height`. Listens for track `ended` (iOS
backgrounding) — `active` becomes false.

### 5.2 VisionPipeline (+ `vision.worker.ts`)
- `init()`: create a module worker (`new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' })`),
  load the model (`/models/pose_landmarker_<lite|full>.task`, absolute URLs built from `location` by
  `visionAssets.ts` — the single list of runtime + model URLs and expected sizes, also used by the first-load
  prefetch, §7.5) with options
  `{ runningMode: 'VIDEO', numPoses: maxPoses, minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5,
  minTrackingConfidence: 0.5 }`. Report progress stages ('Loading AI runtime', 'Loading pose model',
  'Warming up'). GPU → CPU fallback; worker → main thread fallback. The default delegate setting `'auto'` goes straight
  to CPU when WebGL is a software renderer (SwiftShader / llvmpipe), where the GPU delegate is several times slower.
- Loop: whenever the worker is idle and the video has a new frame (`requestVideoFrameCallback` if available,
  else rAF + `currentTime` check), grab the current crop (`setCrop`, default full frame) into a canvas
  ≤ `detectMaxSize`, transfer an ImageBitmap with `captureTime`. One frame in flight at a time.
- Worker: run `detectForVideo(bitmap, ts)`; for each pose compute the outfit descriptor on the same bitmap
  (draw only the union rectangle of the regions the descriptors sample — `descriptorSampleBounds` — into an
  `OffscreenCanvas` 2D and `getImageData` it; ADR-0023); map landmarks from crop coords to full-frame
  normalized coords (`x = crop.x + x' * crop.w`, `y = crop.y + y' * crop.h`); `v = min(visibility, presence)`
  (missing → 1); close the bitmap; post results.
- `stats`: rolling fps, inferenceMs, latencyMs (now − captureTime at delivery).
- `stop()` stops the loop but keeps the model; `dispose()` terminates the worker.
- Tracking reset (ADR-0023): MediaPipe's tracking state is dropped (one blank frame) when the crop, the detector
  input size (rotation) or the scene changes; the pipeline flags the first frame after `start()` and any frame
  whose video `srcObject` or size changed (`resetTracking` in the frame message).
- Failures (ADR-0023): a frame not answered within `max(10 s, 20 × smoothed inference time)` marks the backend
  dead; dead backends (crashed / hung worker) are replaced at most 3 times per 60 s. Beyond that, or when a
  restart fails, `onError(cb)` listeners fire; screens show their "AR could not start" overlay (Retry → `init()`).

### 5.3 Outfit descriptor (`descriptor.ts`, pure, runs in worker and in unit tests)
- Sampling regions (landmarks in normalized coords of the image passed in; pixel = x*width, y*height):
  - Region 0 "shirt": bilinear patch between shoulders (LS, RS) and hips (LH, RH):
    `P(s,t) = lerp(lerp(LS,RS,s), lerp(LH,RH,s), t)` for s ∈ [0.2, 0.8], t ∈ [0.12, 0.6]. If hips are
    unreliable (v < 0.3) estimate them as shoulders + down × 1.3 × shoulderWidth (down ⟂ shoulder line,
    pointing away from the nose).
  - Region 1 "trousers": patch between hips (LH, RH) and knees (LK, RK) for s ∈ [0.15, 0.85],
    t ∈ [0.15, 0.6]; only if both knees have v ≥ 0.3, else the region is all zeros.
  - Sample a 9 × 9 grid of (s,t) per region, skipping pixels outside the image; average a 3 × 3 pixel
    neighbourhood per sample (scaled down for tiny people).
- Per sample, RGB → HSV (h ∈ [0,360), s,v ∈ [0,1]):
  - v < 0.2 → achromatic bin 0 ("black");
  - else s < 0.22 → achromatic bin 1 (v < 0.45), 2 (v < 0.75), 3 (otherwise);
  - else chromatic: saturation level `sl = s < 0.5 ? 0 : 1`; hue soft-assigned linearly to the two nearest of
    the 12 hue bin centres (`30°·k + 15°`), circular; bin index `sl * 12 + hueBin`.
  - Region layout: `[24 chromatic bins][4 achromatic bins]`; region 0 at offset 0, region 1 at offset 28.
- Each region L1-normalized; a region with < 12 valid samples is all zeros. `computeDescriptor` returns null
  if region 0 is empty or shoulders are unreliable (v < 0.5).
- `descriptorDistance(a, b)`: per region Hellinger `h = sqrt(max(0, 1 − Σ sqrt(aᵢ·bᵢ)))`; weights shirt 0.65,
  trousers 0.35; regions that are empty in either descriptor are skipped and weights renormalized; no common
  region → null. Range [0, 1].
- `averageDescriptors`: mean per bin, then per-region renormalization. `descriptorSwatch`: dominant colour of
  region 0 as `#RRGGBB` (chromatic mass > 0.35 → hue of the heaviest chromatic bin pair with s = 0.45/0.8,
  v = 0.85; else the heaviest achromatic bin → `#141414`, `#555555`, `#9a9a9a`, `#e6e6e6`).

### 5.4 Tracker
- Match detections to existing tracks greedily by cost = distance between shoulder midpoints divided by
  max(shoulder width, 0.04) (normalized coords, aspect-corrected using videoWidth/videoHeight), gated at cost
  < 1.5; plus a small penalty for scale change. Unmatched detections → new tracks (ids increasing from 1).
- Smoothing: One Euro filter per landmark coordinate (implement in `OneEuro.ts`; tuned so a still person's
  jitter is strongly reduced while a walking person lags < ~1 frame). Visibility smoothed with a simple EMA.
- Coasting: an unmatched track stays for 450 ms with `stale = true`; `alpha` fades from 1 to 0 over the last
  300 ms; then removed. A track is only *returned* by `tracks()` after it has been matched in ≥ 2 frames OR
  exists for ≥ 150 ms (suppresses one-frame false positives), except that the very first detection frame
  ever shows immediately.
- Descriptor: running average `0.8·old + 0.2·new` (per-region renormalized) when a new descriptor exists.

### 5.5 IdentityResolver
Given tracks and candidates (= the *other* players in the room, see §7.3):
- No candidates → all identities null.
- **One candidate**: if both the candidate's signature and the track's descriptor exist, assign when
  distance < 0.6 (confidence = 1 − d/0.6, min 0.3), otherwise null; if either is missing → assign with
  confidence 0.6. (Several tracks may then show the same player — fine.)
- **Several candidates**: per (track, candidate) keep an evidence EMA `e ← 0.8·e + 0.2·(1 − d)` (d =
  descriptor distance; candidates without signature contribute evidence 0.4). Each update, solve a
  one-to-one assignment maximizing total evidence (Hungarian, `Hungarian.ts`). Accept a pair when
  `e ≥ 0.45` and it beats the track's runner-up by ≥ 0.03 (runner-up = the best alternative assignment for that track,
  counting the evidence lost by moving another track out of the way); confidence = clamp((e − 0.35)/0.4, 0, 1).
  Elimination: if exactly one candidate has no signature and a track's best signed distance > 0.65, assign it
  that candidate with confidence 0.4.
- Hysteresis: an existing identity is replaced only after the new choice wins 3 consecutive updates
  (immediate when the current identity is null or no longer a candidate).
- Evidence for tracks that disappeared is dropped.

### 5.6 Viewport (`object-fit: cover` mapping)
`s0 = max(screenW/videoW, screenH/videoH)`, `ox = (screenW − videoW·s0)/2`, `oy = (screenH − videoH·s0)/2`,
centre `c = (screenW/2, screenH/2)`. `toScreen(p)`: `nx = mirror ? 1 − p.x : p.x`;
`b = (ox + nx·videoW·s0, oy + p.y·videoH·s0)`; `s = c + zoom·(b − c)`. `toVideo` is the exact inverse.
`visibleCrop()` = normalized bounds of the screen corners mapped to video coords, clamped to [0,1].
The game applies the same zoom to the `<video>` via CSS `transform: scale(zoom)` (origin centre), the
calibration screen mirrors the video via CSS `scaleX(-1)` and uses `mirror: true`.

### 5.7 BodyModel (screen space)
Built from smoothed landmarks mapped with the viewport. Requires both shoulders with v ≥ 0.2 (else null).
- `scale` = shoulder distance, robustified: `max(|LS−RS|, 0.45·|shoulderMid − hipMid|, 1.5·|LE−RE|, 10px)`
  (only reliable parts, v ≥ 0.3).
- `down` = unit(hipMid − shoulderMid) if hips reliable, else unit vector from nose to shoulderMid, else (0,1).
  `right = (down.y, −down.x)` (so `down = (0,1)` → `right = (1,0)`). `origin` = shoulderMid.
- Head: centre = earMid if both ears v ≥ 0.3, else nose, else origin − down·0.75·scale; radius =
  clamp(0.6·|LE−RE|, 0.26·scale, 0.5·scale) (0.36·scale when ears unreliable).
  `headTop = head.c − down·(head.r·1.35)`.
- Torso: quad [LS, RS, RH, LH] (hips estimated as shoulders + down·1.45·scale when unreliable), each vertex
  pushed 8 % of scale away from the quad centroid.
- Capsules: neck origin→head.c r = 0.2·scale (zone torso); upper arms r = 0.14·scale, forearms 0.12·scale
  (only segments whose both ends have v ≥ 0.3); thighs 0.19·scale, shins 0.14·scale. zone 'limb'.
- `hands` = wrists with v ≥ 0.3, else `[origin + down·0.9·scale]`.
- `hitTestBody(body, p, tol)`: inside-distance 0 / outside-distance to each shape; candidates with d ≤ tol;
  pick min d; ties (inside several) → head > torso > limb. Returns `{zone, point: p, anchor, distance}`.
- Anchor: `u = (p−origin)·right / scale`, `v = (p−origin)·down / scale`; inverse `anchorToScreen`. These are
  screen-relative. On the wire (shot claims, server echoes) anchors use camera-frame orientation (+u towards
  camera-frame +x = screen right when unmirrored): `wireAnchor(anchor, mirrored)` negates `u` for a mirrored
  (selfie) view, in both directions (ADR-0024).

### 5.8 Calibration
Consumes pipeline frames. Near-duplicate poses of one person are suppressed first (`suppressNearDuplicates`,
the Tracker's rule). Picks the pose with the largest shoulder width. Status: no pose → `no_person`;
a second pose with shoulder width > 60 % of the largest → `multiple_people`; shoulders v < 0.5 → `no_person`;
shoulder width (in units of the frame's shorter side) < 0.1 → `too_far`, > 0.75 → `too_close`; shoulder-mid moved > 0.04 since the previous
frame → `hold_still`; else `capturing` and the frame's descriptor is collected. 12 samples → `done`; result =
average, quality = clamp(1 − 2·mean distance to the average, 0, 1), swatch = `descriptorSwatch`.

### 5.9 Vision tests & harness
Vitest unit tests for Viewport (round trips, mirror, zoom, crop), BodyModel (shapes, hit zones, tolerance,
anchors round trip, rotated bodies), OneEuro, Tracker (id stability, coasting, fade, gating, new tracks),
Hungarian (rectangular, optimality), descriptor (synthetic images: red vs blue vs black shirts → distances
ordered correctly; region math; swatch), IdentityResolver (1/2/3 candidates, hysteresis, elimination,
missing signatures). Dev harness `client/dev/vision.html` (+ `.ts`): camera → pipeline → tracker →
identity → draws skeletons, track ids, identity labels on a canvas; verified with Playwright using the
fake camera fixtures (`duo_landscape.y4m` must yield 2 stable tracks; black-shirt vs red-shirt signatures
from `solo`/`duo` frames must be told apart).

### 5.10 Device pose & motion sensor (practice drones, ADR-0031)
`ar/devicePose.ts` (pure, allocation-free per frame, unit-tested): earth frame X = east, Y = north (arbitrary yaw for
the relative stream), Z = up; device frame x = right, y = top, z = out of the screen. `deviceorientation` α/β/γ →
`quatFromEuler` (R = Rz(α)·Rx(β)·Ry(γ)); `cameraBasis(q, screenAngle)` = back camera looking along device −z, screen
right = R·(cos θ, −sin θ, 0), screen up = R·(sin θ, cos θ, 0) for θ = `screen.orientation.angle` normalised to
0/90/180/270; `fixedBasis` = looking north, level. `focalPx(videoW, videoH, pxPerVideoPx, fov)` = (long side / 2) /
tan(fov / 2) × `Viewport.pxPerVideoPx` (cover scale × zoom); fov estimates along the frame's long side: 69° iPhone,
68° others (`?fov=` / `__neontag.setPracticeFov(deg)` override). `project` (pinhole; behind the camera when the
direction's forward component ≤ 0.05) / `unproject`, `dirFromAzEl` (az clockwise from north), `PoseBuffer` (32
timestamped quaternions, `sampleAt(t)` = nlerp of the neighbours; never smooth Euler angles: β ≈ 90° is their
singularity).
`ar/MotionSensor.ts` (`MotionSensorApi`, created once in `main.ts` as `ctx.motion`): `request()` calls
`DeviceOrientationEvent.requestPermission()` synchronously when it exists (call it as the first statement of a click
handler) and starts listening; `start()` / `stop()` / `clearSamples()`; `readPose(at, out)`; `screenAngle()`.
Listens to `deviceorientation` (relative; preferred) and uses `deviceorientationabsolute` only when relative events
have no α. State from the events: `active` (≥ 3 valid samples since listening (re)started, not stalled),
`pending` (listening, < 1.2 s or < 3 samples), `denied` (answer 'denied' and no samples), `unavailable` (no valid
samples — desktop / headless Chromium sends one all-null event — or a stall), `idle`. Browsers may send
`deviceorientation` only when an angle changes (Chromium: by ≥ 0.1°), so a still phone is silent: `devicemotion`
(a steady stream) is the heartbeat, and the stream counts as stalled only after 1 s with neither event; without any
`devicemotion` data since listening started, the last pose is kept (no stall from silence). `clearSamples()` /
`stop()` reset samples and heartbeat. The permission answer is advisory: events win.

---

## 6. Effects & audio (`client/src/fx/**`, `client/src/audio/**`)

Visual style: dark neon sci-fi. Additive glows (`globalCompositeOperation = 'lighter'`) with pre-rendered
radial-gradient sprites, crisp 1–2 px cores, colours from the player/team/weapon palette. Font stack:
`"Rajdhani", "Orbitron", "Segoe UI", system-ui, sans-serif`, uppercase, letter-spaced; numbers tabular.

`FxEngine` draws, in order, every frame:
1. Debug skeletons (if `showSkeleton`), then practice drones (`fx/drone.ts`, targets with `drone` set, ADR-0031):
   cached hull sprite per colour in two sizes (192 px; 512 px, built on first need, once the small one would be
   magnified more than 2×) (gunmetal hexagon, neon edge strips, glowing core ring, four arms), four rotor blur
   discs (flickering), engine glow under the hull and a pulsing core glow (red while aimed), all placed with
   `setTransform` (bank = tilt towards the direction of motion); warp-in = easeOutBack scale + ring; above 50 %
   damage a spark or smoke puff every 120 ms.
2. Per target: body hit flash (thick translucent glowing capsules along the limbs/torso in the attacker's colour,
   150 ms) ; scorch marks (glowing embers attached by anchor, fade 1.5 s); shield bubble when
   `label.protected` (hex-pattern translucent ellipse around head+torso, ripple when blocked).
3. Nameplates above `body.headTop`: name (white, outlined), health bar (pill, 2 px border in label colour,
   fill colour green→yellow→red by %, a white "damage ghost" segment that drains ~400 ms after a hit,
   segment ticks every 25 HP), small identity-confidence dots; size scaled by `clamp(body.scale/90, 0.6, 1.35)`;
   position smoothed. Dead: grey bar + "ELIMINATED · Ns". Unidentified: small grey "?" pill.
   Aimed target: brackets around the nameplate. Allies: green-tinted, no bracket. Dummies (practice): "DUMMY n";
   drones: "DRONE n".
4. Particles (sparks with gravity + drag, embers, ring shockwaves, de-rez pixels for kills), tracers
   (core line + glow, 90–160 ms, slight taper; rail = thick beam with spiral), floating damage numbers
   (rise + fade 800 ms; headshot = bigger, gold, "HEADSHOT"), opponent muzzle flashes at `body.hands`; kill stamp
   "ELIMINATED" ("DESTROYED" + an extra white ring for a drone). Then `hud.pointers`: an edge chevron (cached sprite
   per colour + glow, pulsing) for each active pointer to an off-screen drone.
5. Crosshair at screen centre (state colours: idle white, enemy red + "LOCKED", ally green, unknown grey,
   blocked blue), expanding on fire, hit marker "X" (white; red + larger on kill).
6. First-person weapon in the bottom-right corner (mirrored to the bottom-left when `hud.leftHanded`, matching the
   mirrored HUD buttons; slightly smaller on landscape screens): three distinct procedurally drawn sci-fi guns (pistol,
   rifle, rail) with emissive accent strips in the weapon accent colour; recoil kick, muzzle flash at the
   barrel tip, reload dip/rotate animation, switch lower/raise. Hidden when zoom > 1 (scope vignette instead:
   dark circular vignette with reticle ticks).
7. Screen effects: damage vignette (red radial edges, intensity by damage), shake (offset applied to the whole
   overlay drawing for 250 ms), low-health pulsing edges, death desaturation tint + "ELIMINATED",
   respawn white flash, spawn-protection cyan edge glow.

The local `fire()` must look great even when the network is slow: the predicted impact is drawn immediately;
`confirmHit()` adds the damage number + hit marker later. Effects bound to a trackId keep their last known
body if the track disappears (fade out).

Sfx (WebAudio, synthesized): blaster = short square/saw "pew" with fast pitch drop; rifle = shorter, lower
noisy pulse; rail = charged whoosh + crack; remote_shot = quieter filtered pew; hit = bright tick;
headshot = double tick; kill = descending synth arpeggio + noise burst; blocked = metallic ping; hurt = low
thump + noise; death = falling tone; respawn = rising shimmer; reload = mechanical clicks; empty = dry click;
switch = slide; countdown = beep; go = higher long beep; victory/defeat jingles; ui_tap; ui_join; scan_done.
Master gain + compressor; `unlock()` resumes the AudioContext (iOS). Haptics via `navigator.vibrate` (no-op
where unsupported).

Tests/harness: unit tests for pure helpers (colour ramps, easing, particle integration); dev harness
`client/dev/fx.html` rendering every effect over `client/dev/assets/solo_portrait.png` with synthetic body shapes,
with buttons/auto-play; verified by Playwright screenshots.

---

## 7. App shell & game (`client/src/main.ts`, `ui/**`, `net/**`, `state/**`, `game/**`)

### 7.1 Connection & store
- `Connection`: ws URL `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`; reconnect with
  exponential backoff (0.5 s → 8 s, jittered) until `close()`; ping every `PING_INTERVAL_MS` → RTT EMA and clock
  offset (`serverTime − (clientTime + rtt/2)`, median of last 5); `serverNow()`.
- `RoomStore`: applies `welcome`/`room` (replace snapshot), `shot` (patch target health / alive, shooter
  shots/hits — and, for instant HUD feedback, kills / deaths / respawnAt / protectedUntil; the server's next
  snapshot replaces them), `respawn` (patch), `left` (clear room), emits events. Session persistence: on `welcome` store
  `{code, playerId, token}` in `sessionStorage['neontag.session']`; whenever the connection (re)opens and a
  session exists, send `resume`; on `left`/`SESSION_EXPIRED` clear it.

### 7.2 Screens & routing
`main.ts` builds `AppContext` (lazy `ensureVision` creating one shared `VisionPipeline` with the user's model
setting), mounts screens into `#app`, follows room phase changes globally: entering `countdown`/`playing` →
`game(online)`; `ended` → `results`; back to `lobby` → `lobby`; `left` → `home` with a toast. Creates the
`OrientationGate` (rotate prompt + landscape lock, §7.7) before any screen and passes it as `ctx.orientation`. Registers the
service worker (production only) and, with it, the update check / banner and the first-load AR data download
(§7.5). `ensureVision` first waits for a running AR data download (forwarding its progress, never backwards) instead
of fetching the same files, and the download waits while the pipeline loads or switches models. Sets
`window.__neontag.route`.
System back button / gesture (ADR-0021): while a room screen (lobby, game, results, calibrate) is shown or a
sheet is open, one guard history entry keeps back inside the app (`ui/historyGuard.ts`). Back closes the newest
sheet, else calls the screen's optional `Screen.onBack()`: lobby / results → "Leave the room?" sheet (results go
to the lobby when it is open again); game → close confirm / menu, else "Leave the match?" (practice exits);
calibrate → back to where it came from. On Home with nothing open, back leaves the app as usual.
Lobby match length (issue #53, `LobbyScreen`): a `lobby-length` card shows the length up front. Host: a segmented
picker (`lobby-length-picker`, one option per `SETTINGS_OPTIONS.durationSec`, `durationLabel` text) that sends
`{t:'settings', settings:{durationSec}}` on one tap, disabled while offline. Host taps on any lobby setting show at
once, rule note included (`withPendingSettings` in `ui/format.ts`): an older snapshot does not flip a newer tap back,
a snapshot carrying the tapped value confirms it, and after 2.5 s without one (refused / ignored) the room's value is
shown again; a tap that cannot be sent (offline) is not shown. Arrow keys move the selection and focus with it.
Guests: the value in large type (`lobby-length-value`, a polite live region) + "Set by the host". The length is not
repeated in the Edit panel or in the settings chips (`settingsSummary` omits it); the rule note ("… or best after
N min") still names it. No protocol change; the HUD clock shows `durationSec` during the countdown and counts down
from `phaseEndsAt` once playing.

### 7.3 GameController (game screen)
- Mount: start back camera, `ensureVision` (progress overlay), `pipeline.start(video)`, wake lock, rAF loop.
- Each detection frame → `tracker.update`. Each render frame: `tracks = tracker.tracks(now)`;
  candidates = other players (`id !== me`), all of them (alive or not) — in teams mode allies are candidates too
  (so they can be labelled as allies); `identity.update(tracks, candidates)`; bodies via `buildBody`;
  aimed target = best `hitTestBody` at the screen centre with tolerance `WEAPONS[w].aimAssist · min(W, H)`
  (min distance; inside ties → larger `scale`); `fx.render(...)`; DOM HUD updated at ≤ 10 Hz.
- Firing (`WeaponState`, pure & unit-tested: ammo per weapon, fire interval, automatic hold, reload (manual
  or automatic when trying to fire empty), switch delay, no firing while dead/reloading/switching): on a shot,
  claim = aimed target with an enemy identity (alive, any confidence > 0) → `{targetId, zone, anchor}`, else null
  (friendly/unidentified → miss). `authority.sendShot(seq++, weapon, claim)`; `fx.fire(...)`; sfx; haptic.
- Server `shot` events: own (match `seq`) → `fx.confirmHit` / `fx.blocked` + sfx (hit/headshot/kill/blocked);
  others → if the shooter is visible as a track: `fx.remoteFire`; if the target is visible:
  `fx.remoteImpact`; if the target is me: `fx.damageTaken`, sfx `hurt`/`death`, haptic, "Hit by NAME −N".
  Kill feed (last 4, 5 s). Respawn of me → `fx.respawn()`.
- Scope: toggles zoom 1 ↔ `WEAPONS[w].zoom` (also resets on weapon switch / death), sets CSS transform,
  viewport zoom and `pipeline.setCrop(viewport.visibleCrop())` (full frame when zoom = 1).
- Practice mode (`PracticeAuthority`): local simulation with the same damage rules and the same shot rate
  token bucket (`takeShotToken`, ADR-0019; `reset()` refills it); each visible track is a
  dummy (`playerId = 'dummy-<trackId>'`, name `DUMMY <n>`, 100 HP, respawn 3 s, no protection); emits the same
  ShotEvent/RespawnEvent shapes; HUD shows hits/kills instead of a timer.
- Practice drones (ADR-0031, `game/drones.ts`, `game/droneBody.ts`, `game/pointers.ts`): `DRONE_COUNT` = 3 virtual
  dummies (`PracticeAuthority.addVirtual`: `drone-<n>`, "DRONE n", 60 HP, `#FF7A1A`; never bound to tracks or
  forgotten; same damage, bucket, respawn and stats). Each frame after the person targets: camera basis = motion
  sensor pose 50 ms ago (`motion.state === 'active'`, back camera) else the fixed basis; `DroneField.update` follows
  the authority (dead → destroyed and removed; revived → relocated, `life + 1`, 450 ms warp-in) and switches frames
  keeping on-screen positions (`DroneView.basis`: each drone's direction goes through the previous camera basis to
  its screen point and back through the new one, `reframe()`, so roll and pitch do not move it; the patrol keeps
  its amplitudes, only clamped; a drone outside the on-screen area glides back in with a dash); each live drone is projected (size = 2·f·0.3 m / (distance 3.5–5.5 m · depth),
  clamped 16–480 px) and, when on screen, built into a synthetic body (core = head r 0.24 s, hull quad ±0.5 s ×
  ±0.28 s = torso, arms = limbs) with `trackId = 2^30 + slot·4096 + life` and `RenderTarget.drone` = {bank, warp,
  damage}; otherwise its `ScreenPointer` is placed on the screen edge (`edgePointer`). A drone is drawn from the
  start of its warp-in but hittable only from warp ≥ 0.6 (`isDroneHittable`; its body slot is null before). Drones
  are drawn in ascending size (nearest on top) and get aim layer 1 vs 0 for people, so on an inside-tie
  `pickAimedTarget(bodies, point, tol, layers)` gives the shot to the drone drawn over a person. Drone 1 starts at
  the crosshair; with sensors the others start at ±35° and respawn within ±70° of the view (≥ 14° apart); without
  sensors all patrol / dash inside 80 % of the view. Drone bases are spaced at least
  `droneSeparationDeg` = 1.1 × the sum of both drones' hit-shape half widths (≈ 14° at 4.5 m), at the start too
  (side drones move up / down on a narrow portrait view); patrols may still cross. A respawn that finds no spot
  clear of both people and drones prefers one clear of people. Speed ×(1 + 0.08 · kills), max ×2. Respawns avoid people in
  view. Hidden 250 ms after a screen rotation. Home's Practice button calls `ctx.motion.request()` first; the
  practice header shows `hud-motion` ("MOTION OFF · TAP TO ENABLE" when the permission still needs a tap, after
  1.5 s; "MOTION BLOCKED · …" when denied on a touch device; "TARGETS ARE AROUND YOU · TAP TO BRING THEM BACK" when
  every drone was off screen for 8 s with sensors) and `hud-recenter` (with sensors; also a menu item) which turns
  the group to the camera heading. Resume drops the sensor samples (the drones re-anchor when samples flow again).
  Tests: `window.__neontag.practiceOptions = { drones?, seed?, fov? }` before load (`drones: 0` = people only);
  debug adds `practiceMotion` ('pending' | 'motion' | 'fallback' | 'denied'), `motionState`, `fov`, `focal`,
  `heading`, `drones[]` (state, life, trackId, onScreen, pointer, x, y, size, az, el).
- Lifecycle: on `visibilitychange` hidden → pause loop and pipeline; no sounds / haptics while paused (main.ts
  also calls `Sfx.setBackground(hidden)`, which suspends the AudioContext on every screen); visible → clear
  queued effects, restart camera if its track ended, resume. Unmount stops everything except the shared pipeline
  model.
- Shot anchors are converted with `wireAnchor` when sending a claim and when reading echoed / remote anchors
  (ADR-0024).

### 7.4 Calibrate screen
Front camera (toggle back), mirrored preview, guide skeleton (own small canvas drawing), status text per
`CalibrationStatus`, progress ring; done → swatch + quality hint ("Good"/"Try better light") → Save
(`signature` message, or local storage only when not in a room) → navigate back; Retry; Cancel.

### 7.5 PWA
`manifest.webmanifest` (name "NeonTag AR", display fullscreen, orientation landscape (ADR-0033), theme `#070B14`, icons 192,
512, maskable 512, apple-touch-icon 180), `sw.js` (cache-first for `/models/`, `/mediapipe/`, `/assets/`, icons;
navigations to app routes — extension-less paths and `/index.html` — answered from the worker's own shell cache
`/`, see Updates below; versioned cache name — the production build stamps a hash of the build output into
`VERSION`, so each release installs a new worker and drops the previous shell cache; skip `/ws`). The model cache
is `neontag-models-${MODEL_VERSION}`, where the build stamps `MODEL_VERSION` = hash of the tasks-vision version and
the shipped `/mediapipe/` + `/models/` bytes: it survives ordinary releases and is replaced when the runtime or a
model changes. Install also precaches `PRECACHE` = every built JS/CSS file, including the lazily loaded vision
chunks (ADR-0022; helpers in `client/src/ui/swBuild.ts`); install fails (and the half-filled shell cache is
deleted) when `/`, a file it references or a `PRECACHE` file cannot be stored, so the browser retries at its next
update check (icons and the manifest are optional). iOS meta tags (`apple-mobile-web-app-capable`,
status bar style). Viewport meta `width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no`.

**First-load AR data (ADR-0027, `ar/assetPrefetch.ts`, `ar/visionAssets.ts`).** As soon as a service worker
controls the page (right away on later starts; after `clients.claim()` on the first visit), the page fetches every
file AR loads — `vision_wasm_module_internal.{js,wasm}` and the pose model of the current setting (~21 MB with Lite)
— through the worker, whose cache-first route stores them in `neontag-models-${MODEL_VERSION}`. The page reads the
bodies for byte progress (Content-Length when not compressed, else the expected sizes) and then checks with
`caches.match` that each file was stored. Files already cached are skipped, so a run after an eviction, a model
switch or an update that changed `MODEL_VERSION` fetches only what is missing. Failures (server asleep, offline,
HTTP error, HTML fallback, a request with no data for 30 s) retry after 3 s, 10 s and 30 s, then wait in `error`
for **Retry**, the `online` event, the app returning to the foreground or a slow retry every 90 s while visible.
A file the worker could not store ends in `error` with `errorKind: 'storage'` ("Not enough space") without
automatic retries. `paused` waits for a tap (Download): `pauseReason: 'ios-tab'` on iPhone / iPad browser tabs (a
Home Screen app on iOS has separate storage, so the data would download twice; the installed app downloads by
itself) or `'save-data'` (`navigator.connection.saveData`); `recheck()` shows `ready` without downloading when a
game cached everything meanwhile. Runtime: the module-worker files, or the main-thread fallback's
(`vision_wasm_internal.*`) when the last AR start used it (`localStorage['neontag.visionRuntime']`) or, before
any game, on iOS < 17 / without `OffscreenCanvas` (`chooseVisionRuntime`). The worker fetches `/models/` +
`/mediapipe/` cache misses with `cache: 'no-cache'`. Once ready, the page asks for `navigator.storage.persist()`.
Home shows the state right under its header (`home-assets`, `data-state` = checking / downloading / retrying /
error / paused / ready; a small chip when ready).

**Updates (ADR-0028, `ui/update.ts`, `ui/updateBanner.ts`; supersedes "no skipWaiting").** A new worker installs
and waits; it never activates by itself while an older version controls a page. The page calls
`registration.update()` when it starts, when it returns to the foreground (`visibilitychange`, at most once a
minute) and every 30 min while visible. A worker reaching `installed` while an older one is active is an update
(the first install is not). The banner "Update available" (`update-banner`, Update / Later) shows only when
reloading is safe: on Home, Lobby or Results and not in `countdown` / `playing` (`isUpdateSafe`); otherwise it
waits until the match ends. Update posts `{ type: 'SKIP_WAITING' }` to the waiting worker, which calls
`skipWaiting()`; the page reloads once on `controllerchange` (fallback reload after 6 s). Other open tabs see the
same `controllerchange` and reload at their next safe moment (a tab in a match keeps running, but its old caches
are gone, so a detector recovery during that match may fail). Later hides the banner until the app returns to the
foreground. Navigations are always answered from the controlling worker's own `neontag-shell-<VERSION>` `/`
(precached at install; cache-first), never network-first: the first open after a deploy (answered by the old
worker before its update check finds the new one) and every reload after Later keep running the old build, which
matches the old worker's caches, until Update. The network serves a navigation only when that shell is missing
(first visit before install finished, eviction) and is then stored under `/` only if still empty; offline with no
shell → an offline page. New versions are still found: `registration.update()` fetches `sw.js` itself (served
`Cache-Control: no-cache`, never through the fetch handler).
**Boot rescue (ADR-0032).** A small classic script inline in `index.html` (independent of the app bundle) watches a
page controlled by a worker: if the app has not booted (`window.__neontagBooted`, set by `main.ts` at the end of
`boot()`) 1.5 s after an `error` / `unhandledrejection`, or 6 s after the script ran (then every 30 s), it activates
a waiting worker (or calls `registration.update()` and activates the worker it installs) with the same
`SKIP_WAITING` message and reloads on `controllerchange`. A release that crashes before the update prompt can show
is therefore replaced by the next deploy at the player's next open (`pwa-update.spec.ts`).

**iPhone / iPad install sheet (ADR-0029, `ui/install.ts`, `ui/installSheet.ts`).** In a browser tab (not
standalone), Home shows an "Add to Home Screen" button and, on the first visit, opens an illustrated sheet by
itself (1.2 s after Home appears; not over a `?room=` link, nor while a room is joined or resumed — so never in a
match). Its steps (shown first; the illustration is hidden below 640 px of height) depend on the browser
(`iosInstallGuide`): Safari → Share (described by icon; behind "•••" in iOS 26's layout) → Add to Home Screen →
Add, plus a note and Copy link for link-preview browsers that look like Safari;
Chrome / Edge / Firefox on iOS 16.4+ → their share menu; in-app browsers (Instagram, Facebook, Google app, …, or
any web view without the `Safari/` token) and third-party browsers before 16.4 → open the page in Safari (Copy
link). Dismissing the sheet that opened by itself stores `{ dismissedAt, count }` in
`localStorage['neontag.iosInstallPrompt']`: it opens by itself again after 3 days, at most 3 times; the Home button
stays. Android / desktop Chrome keep the `beforeinstallprompt` "Install app" button.

### 7.6 Design tokens (CSS variables)
`--bg #070B14`, `--panel rgba(12,20,38,0.78)`, `--panel-border rgba(0,229,255,0.28)`, `--accent #00E5FF`,
`--accent-2 #FF2BD6`, `--good #3DFF8B`, `--warn #FFB300`, `--bad #FF3B5C`, `--text #E8F6FF`, `--muted #7F90AD`;
radius 14px; buttons ≥ 48 px tall with neon border + glow on press; safe-area insets respected.

### 7.7 Landscape only (ADR-0033, `ui/orientation.ts`)
The whole app (Home, Lobby, Results, outfit scan, game) is laid out for a phone held sideways; landscape is the main
layout (`@media (orientation: landscape)`: two-column Home / Lobby (≥ 640 px wide: invite, outfit, settings, tips |
match length, players — the length card in view without scrolling; one column: landscape phones (< 640 px) put the
length card first, compact in one row, above the invite so it is tapped without scrolling, then the players;
portrait desktop windows: match length and players right after the invite) / Results, sheets ≤ 640 px wide; ≤ 500 px tall: compact
headers, buttons, banners, toasts, sheet actions kept at the bottom of the panel, a two-column in-game menu, the scan
panel in the bottom-right corner — narrower below 720 px wide, clear of the framing guide; the canvas "ELIMINATED"
title sized by min(10 % of the width, 12 % of the height)). Portrait rules remain for desktop windows. Checked at 568×320, 667×375, 740×360, 844×390.
- **Lock (Android).** The manifest locks the installed app (`orientation: landscape`). In a tab, a click on a
  button with `data-lock-landscape` (`button(…, { lockLandscape: true })`: Create, Join, Return, Practice, Scan,
  Ready, Start, Back to lobby) runs `OrientationGate.requestLandscape()` in the capture phase of the gesture:
  `landscapeLockPlan()` → `'fullscreen-lock'` (`requestFullscreen({ navigationUI: 'hide' })`, then
  `screen.orientation.lock('landscape')`), `'lock'` (already fullscreen / installed) or `'none'` (desktop, iOS, no
  lock API, no fullscreen). The room-code field's Enter / Go key calls it too before joining. Failures are ignored.
- **Rotate prompt.** `needsRotatePrompt()`: a handheld device (`isHandheld`: iOS / iPadOS, Android, or touch with
  a coarse, non-hovering primary pointer) whose viewport is portrait (height > width), unless
  `screen.orientation.type` is landscape (split screen / Slide Over). While a text field has focus (soft keyboard:
  the viewport can be wider than tall in portrait), a screen type that was landscape when typing started and is
  portrait now also counts as portrait (`ViewState.editingFrom`). Then `rotate-prompt` (z-index above sheets,
  toasts and the update banner; opaque) shows "Turn your phone sideways" — on iOS plus `rotate-ios-hint` (turn off
  Portrait Orientation Lock in Control Center), on Android with a usable lock plus `rotate-lock` ("Play in
  landscape", hidden after a refusal). Re-evaluated on `resize`, `orientationchange`, `screen.orientation` change,
  the portrait media query and `fullscreenchange`. Never on desktop.
- **While shown** (`AppContext.orientation.blocked`, `<html data-rotate="prompt">`): `#app` is `inert`, the focused
  element is blurred; the game releases its triggers and ignores fire input (`firingAllowed` false, debug
  `inputBlocked`), but nothing else stops: camera, detection, match clock, connection and room session continue.
  The outfit scan holds (pipeline and sampling stopped, debug `calibration().paused`) and starts a fresh scan once
  the prompt hides.

---

## 8. Testing
- `npm test` (vitest): all unit + integration tests must pass. `npm run typecheck` must be clean.
- `npm run build` must succeed. Agents verify browser behaviour with Playwright (preinstalled Chromium; launch
  args `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream
  --use-file-for-fake-video-capture=<fixture.y4m>`; context permission `camera`), served over http://localhost
  (secure context). Use `deviceScaleFactor: 1` screenshots for self-checks.
- E2E (`e2e/*.spec.ts`, Playwright Test): host + guest browsers, create/join by code, start, the shooter sees the
  opponent's nameplate over the fake-camera person, fires, the guest's health drops, kill + respawn; practice
  mode smoke test; practice drones in an empty room (`practice-drones.spec.ts`, fixture `empty_room.y4m`, simulated
  iOS permission + synthetic `deviceorientation` events: fallback, granted / world lock / scope / the other landscape / a portrait round trip, denied,
  late grant via the chip, people next to drones, ADR-0031); camera element lifecycle — a fresh `<video>` per stream across scan (selfie → back → selfie flip:
  mirrored only for the selfie camera) → practice → practice → background / health-check restarts, filling the stage
  (`camera.spec.ts`, ADR-0030); PWA: manifest / offline shell (`pwa.spec.ts`), and AR data on first load, the update
  prompt after a simulated deploy (the old build keeps running until Update), the boot rescue of a release that
  crashes on start (ADR-0032) and the iPhone install sheet (`pwa-update.spec.ts`); landscape only (ADR-0033,
  `rotate.spec.ts`): the rotate prompt on a portrait Android phone (with the lock button) and iPhone (with the
  Control Center hint), none in landscape or in a portrait desktop window, a portrait moment in a lobby (room and
  session kept), in practice (the automatic rifle's held trigger released and not resuming by itself, no input, the
  game keeps running, input back afterwards), in a running online match (same player, socket open, health kept,
  the host hits the guest afterwards) and during the outfit scan (held, then a fresh scan), joining with the
  keyboard's Go key (fullscreen requested), and the 568×320 layout (no sideways overflow, main actions on screen). All flows run in landscape phone viewports
  (844×390) with landscape camera fixtures (1280×720: `solo_landscape`, `solo_red_landscape`, `duo_landscape`,
  `empty_room`).
