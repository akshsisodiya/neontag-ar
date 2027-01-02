# Light Ops — Technical Specification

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
2. **Lobby** (ADR-0056, §7.6.1) — all players stand together on one stage, you in front; labels say name, ready, offline, "Confirm by tap", "Scan needed". Room code (tap to copy), QR code of
   the join link, share, copy, invite sheet; **Scan outfit** (calibration), **Ready** toggle; the **match length** up front (issue #53: the host picks 2 / 3 / 5 / 10 min —
   `SETTINGS_OPTIONS.durationSec`, default 5 — in one tap; on small phones in the settings sheet); all host-only match settings in a sheet (length, place: Normal (private) / Public place,
   ADR-0044, ADR-0060, mode FFA/Teams, kill limit, max health, respawn time, bonus targets), which guests read as rules; host-only **Start** (needs ≥ 2 connected players); a tap on a player
   shows what the words mean, and lets the host remove them; a tap on yourself changes your character. The in-game HUD clock starts at the chosen length.
3. **Outfit scan (calibration)** — selfie camera by default (toggle: back camera, "let a friend scan you").
   Live mirrored preview with a skeleton guide. A guided turn: front, side, back, other side; one large instruction at a time (also step back / come closer / hold still /
   more light / only one person), a sound after each side. **Finish now** after the front; result swatch with the colours of top and legs; **Save** uploads the scan (`signature` msg).
4. **Countdown** 3-2-1-GO (server phase `countdown`, 3 s), then **Game**:
   - Full-screen back camera. Overlay canvas draws for every detected person: name + health bar above the
     head (player/team colour; lighter with "Anna?" for a guess; grey "?" when unidentified in a private place, nothing at all in a public one), shield bubble while spawn-protected,
     "ELIMINATED · 3s" when dead.
   - Centre crosshair; turns red with the target's name when on an enemy ("LOCKED · BOB"), green on allies.
   - Normal (private place, the default, ADR-0060): everybody who fits an opponent at all has a name and can be hit; a name that is only a guess says "Anna?".
   - Public place (ADR-0044): a person gets a name when they move like that player's phone or when the user picks it. A hollow ring instead of the cross = shots do not count.
   - **WHO?** / **NOT ANNA** beside the crosshair corrects names in both. FIRE always shoots and never answers a question.
   - Big **FIRE** button (hold for automatic weapons), **Reload**, **Weapon switch** (3 weapons), **Scope**
     (zoom; also improves long-range detection because only the zoomed region is analysed).
   - HUD: own health bar, ammo / magazine, weapon name, kills & deaths, match timer, team scores, kill feed,
     ping indicator, "Hit by ALEX −20" notices.
   - Shooting: muzzle flash + recoil on the first-person weapon, laser tracer to the crosshair, impact burst
     + hit mark (ring + dot) that sticks to the body, floating damage number, hit marker; kill = body
     "de-rez" particle burst + "ELIMINATED". Opponents firing at you flash at *their* hands on your screen.
   - Getting hit: red vignette, screen shake, vibration, sound. At 0 HP: grey screen, "ELIMINATED by X",
     respawn countdown; then 3 s spawn protection.
   - **Bonus targets** (ADR-0034, lobby toggle `bonuses`, default on): every player privately gets a bonus target
     about every 30–45 s (10 s to shoot it). Claiming it gives 25 points and a timed reward: the **Nova Cannon**
     (15 s or 6 charges), a **shield** (50 % of max health for 10 s, absorbs damage first) or a **heal**
     (+40 %). Death takes the rewards. With bonuses on the match ranks by **score = 100 per kill + 25 per bonus**
     and the kill limit is a **score limit** (killLimit × 100, e.g. "first to 1000 points"); with bonuses off,
     everything is ranked by kills as before.
5. **Results** — winner banner, standings (rank, name, K, D, accuracy, headshots; with bonuses: score and claims),
   team score; host: **Back to lobby**; everyone: **Leave**.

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
  (use small cached sprites; since the Graphite refresh (#57, ADR-0035) only normal `source-over` compositing);
  canvas DPR capped at 2.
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
client/src/game/**       game agent     GameController (browser shell), HUD, overlays; without DOM, shared with mobile/: MatchEngine (the match), matchPorts,
                         WeaponState, PracticeAuthority, hudView (HUD data), hudRows (kill feed and notices as data), arView (camera pose, projection), droneStage, bonusStage, cleanup
client/src/main.ts, client/index.html, client/public/(manifest, sw.js, icons)   app agent
assets/blender/**        art            scripted models and effects behind the sprites in client/src/assets/ (offline, ADR-0037)
client/dev/**            each agent its own harness page: vision.html, fx.html (dev only, not shipped)
client/motion-test/**    hidden movement test page, own build (vite.motion-test.config.ts), temporary (§4.6, ADR-0043); with it server/motionTest.ts,
                         shared/motionTest.ts (messages, recording format), scripts/motion-test/** (evaluation)
shared/motionMatch.ts    pure comparison of a person's body points with a phone's movement; used by the game (`client/src/ar/movement.ts`) and the test page
shared/motionWire.ts     movement batches as they go over the wire (types, checks, packing), game and test page
scripts/make-test-video.py  fixtures: e2e/fixtures/{solo_landscape,solo_red_landscape,duo_landscape,empty_room,solo_portrait}.{png,y4m}, crowd_landscape.y4m, person.png
e2e/**                   integration (Playwright)
scripts/release/**       Android releases: version, signing, verification, publishing (docs/release.md, ADR-0042)
mobile/**                native Android / iOS app (React Native, §9); reuses shared/ and the modules listed in mobile/src/logic/index.ts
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
| `client/src/ar/Calibration.ts` | `summarizeSamples` | `SignatureResult` |
| `client/src/game/scanGuide.ts` | `class ScanGuide`, `scanInstruction` | `ScanState` |
| `client/src/fx/FxEngine.ts` | `class FxEngine` (`constructor(canvas: HTMLCanvasElement, options?)`: canvas factory and pictures, given by the page and by the native app; `plain`: less to draw, for slow phones) | `FxEngineApi` |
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
  (`https://<lan-ip>:<port>`). Graceful shutdown on SIGINT/SIGTERM: game sockets are closed with `CLOSE_SERVER_RESTART` (1012).
- Client address (`server/clientAddress.ts`, ADR-0046): env `TRUST_PROXY` / flag `--trust-proxy` (off by default; hops, or addresses / CIDRs / `private`) and env
  `CLIENT_IP_HEADER`. Counted from the right of `X-Forwarded-For`, or read from that header. IPv4-mapped addresses are normalised, IPv6 is grouped by /64. Private, missing,
  invalid or (in `X-Forwarded-For`) Cloudflare addresses are "unknown". An invalid setting is logged and ignored.
- Routes: `GET /healthz` → `{ ok: true, rooms, players, uptimeSec, commit }`; `commit` is the full git commit from
  `RENDER_GIT_COMMIT` (set by Render), `null` when it is missing or not a commit id. The release workflow waits for it (ADR-0042).
  With `?client` also `client: { source: 'socket' | 'forwarded' | 'header' | 'unknown', group: string | null }`: how the caller is seen; `group` is a keyed hash, never the address.
  `/ws` → WebSocket upgrade (`ws` `noServer`, `maxPayload: MAX_MESSAGE_BYTES`); `/motion-test/ws` → relay of the movement test (§4.6); everything else → static files from `STATIC_DIR`:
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
  with full health and spawn protection. Protocol version (`v`, ADR-0034): any integer in
  [`MIN_PROTOCOL_VERSION`, `PROTOCOL_VERSION`] (today 1–3) is accepted and stored per player
  (`PlayerState.protocol`; `addPlayer(name, protocol)`, `reconnect(id, protocol)` — a resume may change it);
  anything else → `VERSION_MISMATCH` (message unchanged). Protocol-1 clients play without bonus targets; clients below 3 send and get no movement (§4.7).
  Too many failed joins per connection → `RATE_LIMITED`. Per client address (`server/addressLimits.ts`, ADR-0046; unknown = not limited): 400 players in rooms
  (`create` / `join` → `RATE_LIMITED`, `resume` always passes), 400 game sockets outside a room (over it the oldest of them is cut, a new socket is never refused), 30 movement test
  sockets (HTTP 429), 30 new rooms and 120 wrong `join` codes at once, refilled at 30 and 120 per minute (`RATE_LIMITED`); failed resumes do not count there. `create` also takes a token from one server-wide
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
  respawnSec*1000`; shooter `kills++`; team score update; kill limit reached → end(`kill_limit`) (with bonuses on:
  the score limit, and the extra steps of §4.3.1).
  Broadcast `shot` event (always, for accepted shots, including misses) — then a `room` snapshot if someone died.
  Anchor values are clamped to [-4, 4]; non-finite → null.
- End: phase `ended`, `phaseEndsAt = null`, `results` computed by `rankStandings` (+ winnerIds: all
  rank-1 players with a score > 0 — with bonuses off that is ≥ 1 kill; if nobody scored, winnerIds = []), teams:
  winnerTeam = higher team score (team points with bonuses, §4.3.1) or null on draw. `lobby` (host) → phase `lobby`, everyone `ready=false`, results kept for display.
- `end` (host, playing/countdown) → end(`host_ended`).
- `settings` (host, lobby): each key must be a known key with a value from `SETTINGS_OPTIONS` (including
  `bonuses: true | false`, default true; a room whose creator connects with protocol < `BONUS_PROTOCOL_VERSION`
  starts with `bonuses: false`, because that client's lobby has no bonuses control and shows kill-based rules).
- `signature`: array of exactly `DESCRIPTOR_LENGTH` finite numbers in [0, 1] (or null); swatch must match
  `^#[0-9a-fA-F]{6}$` (or null). Optional `outfit` (§5.3.1): null or `1:` + 96 base64 characters (`isValidOutfit`), else `BAD_REQUEST`. It belongs to the signature: a message
  without it (older app), or without a signature, sets `PlayerState.outfit` to null. An older server sends no `outfit` at all. No new protocol number.
- Errors are sent only to the offending connection. Unknown / malformed messages → `BAD_REQUEST`
  (connection stays open). Messages from a connection not in a room (other than create/join/resume/ping)
  → `NOT_IN_ROOM`. Token bucket rate limit per connection (`MSG_RATE_PER_SEC`, `MSG_BURST`) → drop +
  occasional `RATE_LIMITED`.
- `ping` → `pong{id, clientTime, serverTime: Date.now()}` (works without a room).

#### 4.3.1 Bonus targets, rewards and score (ADR-0034)
Only when `settings.bonuses`. A player is **eligible** while: phase `playing`, `protocol >= BONUS_PROTOCOL_VERSION`
(2), connected, alive. Server state per player: `bonus {id, spawnedAt, expiresAt} | null` (ids from a per-room
counter, not secret), `nextBonusAt | null`, `bonusEarliestAt`; public: `bonusPoints`, `bonusClaims`,
`shield {hp, max, until} | null`, `special {weapon, until, charges} | null`. Randomness is injected
(`RoomOptions.random`, default `Math.random`).
- **`start`** additionally resets bonusPoints / bonusClaims / shield / special and the schedule (next delay kind
  'first'); `teamPoints = [0, 0]` in a teams match with bonuses, else null.
- **Tick** (phase `playing`), per player, in this order: (1) the respawn step — a respawn sets
  `bonusEarliestAt = now + BONUS_AFTER_RESPAWN_MS`; (2) reward expiry — `special` when `now > until +
  BONUS_CLAIM_GRACE_MS`, `shield` when `now >= until` → null + `reward_end{kind, expired}` to every v2 player;
  (3) bonus expiry — `now > expiresAt + BONUS_CLAIM_GRACE_MS` → `bonus_end{expired}` to the owner, next one in
  `bonusDelay('next')`; (4) scheduling — eligible, no bonus, nothing scheduled → `nextBonusAt = now +
  bonusDelay(kind)` (kind 'first' after the match start, 'next' for a mid-match joiner or after a protocol
  change; afterwards always 'next'); (5) spawn — eligible, no bonus, `now >= nextBonusAt`, `now >=
  bonusEarliestAt` and more than `BONUS_NO_SPAWN_LAST_MS` of the match left → new bonus (`expiresAt = now +
  BONUS_LIFETIME_MS`), `bonus_spawn{id, at, expiresAt}` to the **owner only**. Then the match timer / expiry of
  disconnected players as before. Bonus and reward messages never trigger snapshots.
- **Delays** (`shared/bonus.ts bonusDelay`): 'first' U(`BONUS_FIRST_MIN_MS`, `BONUS_FIRST_MAX_MS`), 'next'
  U(`BONUS_INTERVAL_MIN_MS`, `BONUS_INTERVAL_MAX_MS`), × crowd (`min(1.3, 1 + 0.05 × (connected − 2))`) ×
  catch-up (`1 + 0.15 × (1 − 2 × standing)`, standing 0 = leading … 1 = last, `standingFraction`).
- **`shot`**, in order: (1) phase `playing`, shooter alive, `isAnyWeaponId`; (2) a bonus weapon must be held:
  `special.weapon === weapon`, `charges > 0`, `now <= until + BONUS_CLAIM_GRACE_MS` — else dropped **before** the
  rate check (no token); (3) `takeShotToken` (claims and bonus weapons share the bucket); (4) `shots++`; a bonus
  weapon uses a charge, the last one → special null + `reward_end{weapon, depleted}`; (5) hit resolution as
  above with `computeDamage` over `AnyWeaponId`; after the spawn-protection check a shield with `now <
  shield.until` absorbs first (`absorbDamage`): `hit.damage` = damage that reached health, `hit.shielded` =
  absorbed, `hit.shield` = shield HP left (both absent without a shield); 0 left → shield null +
  `reward_end{shield, depleted}`. On a kill the victim's shield and special are cleared **without**
  `reward_end` (implied by `hit.killed`), and an active bonus is withdrawn: `bonus_end{withdrawn}` to the victim
  (after the shot event), `nextBonusAt = respawnAt + BONUS_AFTER_RESPAWN_MS + bonusDelay('next')`; team points
  +100. (6) Claim: `bonus` set (validation guarantees `hit === null`) and the shooter eligible →
  `claimCheck(bonus, id, now)`: 'ok' → reward (rolled with `rewardWeights` + `rollReward`, or the test hook):
  weapon → `special = {nova, now + durationMs, charges}`, shield → `{hp = max = round(0.5 × maxHealth), until =
  now + SHIELD_MS}` (replaces), heal → `applyHeal`; `bonusPoints += BONUS_POINTS`, `bonusClaims++`, `hits++`,
  team points +25; bonus null; next in `bonusDelay('next')`. 'expired' → `bonus_end{expired}` + reschedule.
  'too_early' / 'unknown' → nothing. (7) Broadcasts: the `shot` event (to v2 players as is; when the weapon is a
  bonus weapon, v1 players get a copy with `weapon: legacyAs` in a second send), the victim's
  `bonus_end{withdrawn}`, queued `reward_end`s (v2), `bonus_claimed{playerId, id, reward, points, bonusPoints,
  at}` (v2); then `limitReached` → end(`kill_limit`), else a kill → `room`, else after a claim with a v1 player
  connected → a throttled player-update snapshot.
- **Score and limit:** `playerScore = KILL_POINTS × kills + bonusPoints` ranks the standings. With bonuses on,
  `limitReached` is a score limit of `killLimit × KILL_POINTS` (FFA: the player's score; teams: team points), and
  a claim can end the match (`EndReason` stays 'kill_limit'). With bonuses off: kills / team kills as before.
- **`disconnect`:** an active bonus is withdrawn silently (nobody to tell), next in `bonusDelay('next')`; reward
  clocks keep running. **`reconnect`:** `bonusEarliestAt = now + BONUS_AFTER_RESUME_MS`; an active bonus (socket
  replaced without a disconnect) is withdrawn silently; a protocol change clears the schedule (next kind 'next'),
  and a downgrade below `BONUS_PROTOCOL_VERSION` also clears the player's shield and bonus weapon (that client can
  neither show nor use them; the welcome / room snapshots that follow show it to everyone).
  `sendWelcome` re-sends `bonus_spawn` after `welcome` if a bonus is still active (duplicate resume of the same
  connection).
- **End / lobby:** `end()` computes the results (`bonuses`, `teamPoints`) first, then clears every bonus
  (`bonus_end{match_end}` to v2 owners), shield, special and schedule, then broadcasts `room`. `lobby` clears them
  again and sets `teamPoints = null`. Host migration has no effect on bonuses.
- **v1 players:** never scheduled, never sent `bonus_*` / `reward_end`; can be damaged through shields (they see
  `hit.damage`, the health that was lost).
- **Test hooks** (`server/config.ts`): only with `NEONTAG_TEST_HOOKS=1` (startup warning; never in production):
  `BONUS_FIRST_MS` / `BONUS_INTERVAL_MS` (fixed 'first' / 'next' delays, clamped to 500–60 000 ms) and
  `BONUS_FORCE_REWARD` (weapon | shield | heal, or a comma-separated list such as `weapon,shield` cycled per player
  claim: the n-th claim of a match gets entry n mod length) → `RoomOptions.bonusConfig`. Invalid values are config
  errors.

### 4.4 `shared/rules.ts`
```ts
export function sanitizeName(raw: unknown, fallback: string): string
export function normalizeRoomCode(raw: string): string         // uppercase, strip non-alphabet chars, max length
export function isValidRoomCode(code: string): boolean
export function isBonusWeaponId(x: unknown): x is BonusWeaponId
export function isAnyWeaponId(x: unknown): x is AnyWeaponId
export function weaponDef(id: AnyWeaponId): AnyWeaponDef      // use instead of WEAPONS[id] for ids from shot events
export function computeDamage(weapon: AnyWeaponId, zone: HitZone): number
export interface ShotBucket { credit: number; at: number }      // banked fire time (ms) as of clock time `at`
export function createShotBucket(): ShotBucket                   // full bucket
export function resetShotBucket(bucket: ShotBucket): void        // refill to full (match start)
export function takeShotToken(bucket: ShotBucket, weapon: AnyWeaponId, now: number, burst = SHOT_BURST): boolean
                                                                 // shot rate check (ADR-0019), mutates bucket
export function isValidSignature(sig: unknown): sig is number[]
export function isValidSettingsPatch(patch: unknown): patch is Partial<GameSettings>
export function playerScore(p: Pick<PlayerState, 'kills' | 'bonusPoints'>): number  // 100 × kills + bonusPoints
export function rankStandings(players: PlayerState[]): Standing[]  // score desc, deaths asc, hits desc, name, id;
                                                                   // equal score + deaths + hits share a rank
export function limitReached(settings, player, teamPoints, teamScores): boolean  // kill limit / score limit (§4.3.1)
export function computeResults(players, mode, reason, endedAt, teamScores, teamPoints = null, bonuses = false): MatchResults
                    // FFA winners: rank 1 with score > 0; teams: team points decide with bonuses, else team kills
export function accuracy(shots: number, hits: number): number      // 0..1, 0 when no shots
export function clampAnchor(a: unknown): BodyAnchor | null
```
`shared/bonus.ts` (pure, `rng: () => number` injected; used by the server and by practice mode):
```ts
export function bonusDelay(rng, kind: 'first' | 'next', connected: number, standing: number, practice = false): number
export function standingFraction(players, meId, mode, teamPoints = null): number   // 0 leading … 1 last, 0.5 unknown
export function rewardWeights({ health, maxHealth, standing, hasShield, hasSpecial, allowHeal }): Record<RewardKind, number>
export function rollReward(rng, weights): RewardKind                // 'shield' when every weight is 0
export function absorbDamage(shieldHp, damage): { shielded; toHealth; shieldLeft }
export function applyHeal(health, maxHealth): { amount; health }
export function shieldHpFor(maxHealth): number                      // 50 / 75 / 100
export function claimCheck(bonus | null, id, now): 'ok' | 'unknown' | 'too_early' | 'expired'
```

### 4.5 Tests (vitest)
Unit tests for rules + room/match logic with an injected clock (no real waiting), and integration tests that
start the real server on a random port and drive 2–3 `ws` clients through create → join → ready → start →
countdown → shots/hits/kill/respawn → end → lobby, reconnect/resume, host migration, kick, error cases,
static file serving (precompressed + MIME + SPA fallback + traversal). Bonus targets (`server/Room.bonus.test.ts`,
`shared/bonus.test.ts`, seeded random + fake clock): schedule bounds and gates, owner-only / v2-only delivery,
claim window and exploits (foreign / fake / duplicate / early / late / rate-limited / dead), nova charges, time,
its own rate (the shared bucket at 600 ms) and relay to v1 as 'rail', shield absorption / overflow / expiry /
protection precedence, death and disconnect withdrawal, the respawn gate with a schedule already due, a joiner's
'next' delay, the crowd and catch-up factors reaching the schedule, score limit, team points, end / lobby clearing,
protocol 1–2 acceptance (a v1 creator starts with bonuses off, a v1 resume loses shield and nova) and the
test-hook config.

### 4.6 Movement test relay (temporary, ADR-0043, `docs/motion-test.md`)
`/motion-test/ws` (`server/motionTest.ts`, messages in `shared/motionTest.ts`), apart from rooms and from `shared/protocol.ts`. One filming phone (`host` →
`hosting {code, key, phones}`), up to 6 player phones (`join` → `joined {slot, name, key}`). The key takes a place back after a reconnect or in a new tab
(kept in `localStorage`); a place that has sent movement is never given to somebody else. `motion` batches (turn, tilt, roll, compass in tenths of a degree; 16 readings and 4 batches per second) go to the filming phone
only; `rec` tells the phones that they are recorded; `ping` / `pong` as in the game. Limits: `MT_*` constants; a socket with 256 KB unsent data is cut off. Close codes 4100 ended, 4101 opened
elsewhere, 4102 refused: the page does not reconnect. Nothing is stored or logged. The page is `/motion-test/index.html` (build: ADR-0043); its live
comparison and the evaluation use `shared/motionMatch.ts`.

### 4.7 Phone movement in a public place (ADR-0044)
- `GameSettings.place`: `'public'` | `'private'` (default since ADR-0060), a host setting like the others.
- Client → server `motion {t0, s, compass, clockErr, screen}` (`MotionBatch`, `shared/motionWire.ts`): readings every `MOTION_SAMPLE_MS` = 60 ms, a batch every
  `MOTION_BATCH_MS` = 250 ms, times on the server clock. Accepted only in a public place during `countdown` / `playing`; too many (`MOTION_MSG_RATE`), too old or
  from the future: dropped without an error.
- Server → clients with protocol ≥ 3 `motions {from: {id, ...batch}[]}` every 250 ms, everybody else's batches (teammates too), oldest first; the same id can occur
  twice. Skipped, not queued, for a client that does not keep up. Batches exist only until the next `motions`: never stored or logged.
- `ready {ready, motion?}`: in the lobby `motion` tells whether the phone's sensors deliver; may be repeated with the same `ready`, also by the host. Outside the lobby a
  `ready` with `motion` is ignored without an error (it can cross the Start).
- `name {name, look?}` (any phase): the new name (sanitised, unique; empty keeps the old one) and the lobby character, a whole number from 0 to `LOOK_COUNT` - 1, else `BAD_REQUEST`.
  `PlayerState.look`: the first character nobody in the room has, given on joining; absent = a server from before ADR-0056 (it ignores the field in `name`).
- `PlayerState.motion`: `'ok' | 'none'`, kept between matches. During a public match the batches decide: `'ok'` after 3, `'none'` after 5 s of silence.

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
- `stats`: rolling fps, inferenceMs (pose model, detector and closer look together), latencyMs (now − captureTime at delivery), `finder`.
- **Person detector** (ADR-0062; `finderEngine.ts`, rules in `personFinder.ts`, pure). After 5 analysed pictures the engine loads `/models/efficientdet_lite0_int8_v1.tflite` outside its queue and creates an `ObjectDetector` (CPU, IMAGE,
  score ≥ 0.3, only `person`) and a second `PoseLandmarker` (IMAGE, 2 poses, confidences 0.2) between two pictures. Any failure: `console.info` / `warn`, and the pose model goes on alone. `VisionOptions.finder: false` leaves it out (movement test page).
  Per picture: pose model → `FinderPace.next()` → tiles (320 × 320) → `look(boxes, skeletons)` → `nextCrop()` (256 × 256, black outside the picture) → `takeCrop()` → `finish()` → outfits of readable people → `FinderPace.add()`. A zoom change moves the known people, a new scene forgets them.
  Only people found in this picture are handed on (the tracker holds the others). Parts of somebody cut off at the seam of the two tiles are joined. A box that was only a part is not used for reading clothes unless the whole box could follow it.
  `DetectedPose.box` (0..1 of the camera picture); `cropped`: skeleton from the closer look; `guessed`: body made from the box, visibility 0.6 at shoulders and hips, 0 elsewhere. `Track.foundBy` = skeleton / crop / box. At most 8 people.
  `cropped` and `guessed` are not used by the outfit scan, `guessed` not by the movement comparison. `stats.finder` = `{ every: 0..3 (0 = off), poseMs, detectorMs (per tile), cropMs }`, null while not loaded.
- `stop()` stops the loop but keeps the model; `dispose()` terminates the worker.
- Tracking reset (ADR-0023): MediaPipe's tracking state is dropped (one blank frame) when the crop, the detector
  input size (rotation) or the scene changes; the pipeline flags the first frame after `start()` and any frame
  whose video `srcObject` or size changed (`resetTracking` in the frame message).
- Failures (ADR-0023): a frame not answered within `max(10 s, 20 × smoothed inference time)` marks the backend
  dead; dead backends (crashed / hung worker) are replaced at most 3 times per 60 s. Beyond that, or when a
  restart fails, `onError(cb)` listeners fire; screens show their "AR could not start" overlay (Retry → `init()`).
  A backend that dies after the person detector was due to load is replaced by one without it, also for later pipelines of the same page (ADR-0062).

### 5.3 Outfit descriptor (`descriptor.ts`, pure, runs in worker and in unit tests)
- Sampling regions (landmarks in normalized coords of the image passed in; pixel = x*width, y*height):
  - Region 0 "shirt": bilinear patch between shoulders (LS, RS) and hips (LH, RH):
    `P(s,t) = lerp(lerp(LS,RS,s), lerp(LH,RH,s), t)` for s ∈ [0.2, 0.8], t ∈ [0.12, 0.6]. If hips are
    unreliable (v < 0.3) estimate them as shoulders + down × 1.3 × shoulderWidth (down ⟂ shoulder line,
    pointing away from the nose). When the torso's centre line leaves the picture at t < 0.5 (the camera frames the
    face), the grid covers s ∈ [0.06, 0.94], t from 0.04 to where the picture ends (at least 0.05, else null). This is
    a **partial** view (`isPartialView`, `DetectedPose.descriptorPartial`, never sent to the server).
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
  if region 0 is empty, shoulders are unreliable (v < 0.5), or the body is squeezed into a face: nose and both ears
  v ≥ 0.5, and nose to shoulder line < 0.4 shoulder widths.
- `descriptorDistance(a, b)`: per region Hellinger `h = sqrt(max(0, 1 − Σ sqrt(aᵢ·bᵢ)))`; result
  `sqrt((0.65·h_shirt² + 0.35·h_trousers²) / Σ weights)`; trousers empty in either descriptor are skipped; no shirt in
  both → null. Range [0, 1].
- `averageDescriptors`: mean per bin, then per-region renormalization. `descriptorSwatch`: dominant colour of
  region 0 as `#RRGGBB` (chromatic mass > 0.35 → hue of the heaviest chromatic bin pair with s = 0.45/0.8,
  v = 0.85; else the heaviest achromatic bin → `#141414`, `#555555`, `#9a9a9a`, `#e6e6e6`).

### 5.3.1 Outfit description (`outfit.ts`, twin `cpp/neontag_outfit.cpp`, ADR-0061)
- 72 bytes (`OUTFIT_BYTES`): areas chest, belly, waist, arms, thighs, shins; per area 3 × (red, green, blue, share of 255). An area that was not read is all zero. Text: `1:` + base64.
- `describeOutfit(image, landmarks)`, only where §5.3 gives a descriptor; `descriptorPartial` and `descriptorSeq` hold for both. `outfitSampleBounds` = the part of the picture it needs. `outfit.cases.json` has known results for both twins.
- `OutfitScan.compare(OutfitView)` = distance in the best of 25 lights, null with fewer than two common areas. `OutfitView.compare` = for two people seen in the same light. `mergeOutfits`, `blendOutfit` (in place).
- `pictureLight` = `DetectedPose.light`, 0..1: the brightness that a fifth of the picture around the person reaches.
- **One scale** (`clothes.ts`): two outfits are compared by this description when both have one, else by §5.3. Fit = 7.6 · (0.47 − d) new, 5 · (0.66 − d) old. `toOldScale` turns a new distance into the old one with the same fit, so all limits
  in §5.4 and §5.5 and the distances in the report hold for both. The result can be above 1. New distances and what they mean: 0.38 look-alike (1 stranger in 10), 0.47 neutral, 0.60 no name, 0.67 a name goes.
- Known limits: uniforms; very different light (the same person is often beyond 0.60); a scan of other clothes is worse than with §5.3. Numbers: ADR-0061.

### 5.4 Tracker
- Match detections to existing tracks greedily by cost = distance between shoulder midpoints divided by
  max(shoulder width, 0.04) (normalized coords, aspect-corrected using videoWidth/videoHeight), gated at cost
  < 1.5; plus a small penalty for scale change. Among matches within the gate, 0.6 · outfit distance is added to the
  cost (full with full, partial with partial views), so people who cross paths keep their track. Two full views with
  distance > 0.7 never match when the person would have moved > 0.5 body sizes. Unmatched detections → new tracks (ids increasing from 1).
- Smoothing: One Euro filter per landmark coordinate (implement in `OneEuro.ts`; tuned so a still person's
  jitter is strongly reduced while a walking person lags < ~1 frame). Visibility smoothed with a simple EMA.
- Coasting: an unmatched track stays for 1 s with `stale = true`; `alpha` fades from 1 to 0 over the last
  300 ms; then removed. A track is only *returned* by `tracks()` after it has been matched in ≥ 2 frames OR
  exists for ≥ 150 ms (suppresses one-frame false positives), except that the very first detection frame
  ever shows immediately.
- Descriptor: running average `0.8·old + 0.2·new` (per-region renormalized) when a new descriptor exists, the newer description likewise. Outfits of tracks and detections are compared in the same light; only before the veto at 0.7 in every light. The first full view
  replaces partial ones; a partial view never alters a full one. `descriptorPartial`, `descriptorSeq` (+1 per view used).

### 5.5 IdentityResolver
Given tracks and candidates (= the *other* players in the room, see §7.3). No candidates → all identities null. State advances once per new detection. A player labels at most one person.

**Private place** (the default, `BestFit.ts`, ADR-0060, `docs/design/recognition.md`): the best fitting person in view gets the name.
- **Fit** = 5 · (0.66 − d), −6..9, `d` = outfit distance to the scan (or to the outfit seen at a `pick`, whichever is nearer); half of a positive fit for a partial view. With one opponent a person without
  outfit, or an opponent without scan, fits −0.9. Nobody below −1 (d 0.86; 0.60 between two newer descriptions, §5.3.1) gets a name; for the only opponent −3 (`aloneFloor`; 0.86 between two newer ones), when no two different people were in view together for 10 s. +1.5 for a track that begins within 1.5 body widths (size ratio ≤ 1.7) of where the name was lost ≤ 2.5 s ago.
- **Assign**: all pairs, best first. A named person leads by 0.5 when their outfit was compared. Two pictures in a row give or move a name, one where it was lost. Undetected people keep a name but get none; a track
  born after the holder was last seen, where the holder was, takes over. Second poses on a named person get none (`same_place`), unless both full views differ by more than 0.5: two players in line.
- **Candidates**: `ally` (teams) needs a fit of 0.8 (or the place where the name was lost), because shots at a teammate do not count. An enemy is not named on a person whom a free teammate fits better by 0.5 (and at least −1): no name, WHO?. `away` (no connection) comes after everybody else for new names and does not count for "one opponent";
  a name already given stays.
- **Comparing** (`spread.ts`): at most 12 outfit distances per update; the person's own name and unknown pairs first, the others in turn in the next updates.
- **Release**: fit 0.5 below the limit (−1.5, alone −3.5; teammates 0.3) in 4 pictures in a row, full views only.
- **Sure** (`identity.sure`): full view, fit ≥ 0.8 and 0.5 better than for any other player (0.4 slack once sure), or picked. Confidence: picked 1, sure 0.8, guess 0.4.
- `pick(trackId, playerId)`: the user says who it is. Moves the name at once, holds until the person is lost, keeps the outfit as second reference until a new scan, `dismiss`, `reset()`, or until the user says that somebody in that outfit is another player. `dismiss(trackId, playerId)`: the
  name does not come back to this person until they are lost or picked. `forgetPeople()` keeps the picked outfits, `reset()` nothing.
- `fit(trackId)` = `{playerId, fit, sure, reason}`, `describe(trackId)` = `PersonIdentity` (reason, limit, distances), `countsFor(trackId)` = the player whom a shot hits. Reasons: `NameReason` in `types.ts`.

**Public place** (ADR-0036, ADR-0044, ADR-0060). A **lock** binds one player and one track.
A *reading* is a new outfit view (`descriptorSeq` changed), `d` its outfit distance to a player.
- **Bystanders around**: more people than opponents were in view at once (duplicate poses count once) in the last 10 s.
- **Limit**: 0.5; 0.6 with one opponent and no bystanders around.
- **Acquire**: 3 consecutive readings (partial views count) of a non-stale track with d ≤ limit, 0.05 better than to any
  other player and 0.05 better than any other person in view is to this player (people / players already locked by outfit
  elsewhere and duplicate poses are left out). An outfit not seen for 10 detections is outdated: it no longer counts
  among the other people, and its holder only blocks someone who fits worse by > 0.15. It takes 6 readings when the player is locked by outfit to another track or
  the track already has another name; never while the player's outfit-locked track is stale.
- **Release**: d > 0.7 on 4 consecutive full views (2 for a carried or assumed lock); partial views and frames without an
  outfit never count. That track gets the name again only by outfit.
- **Carry-over**: a track without name and without full view takes the name of a stale or lost track (not an assumed one)
  if it first appeared ≤ 1.5 s after that one was last seen, within 1.5 body widths, size ratio ≤ 1.6, if it is by far (half the
  distance) the nearest such track for that player and that player by far the nearest lost one for the track.
- **Learned outfit**: after 10 full views under a lock, an unscanned player's outfit is kept locally and used like a scan;
  forgotten after 10 s without that person, on a scan, or on `reset()`.
- **Confidence**: outfit 1 − d (min 0.3), carried 0.5, assumed 0.4. A re-scan or leaving clears the player's lock.

A lock is only a **candidate**; `update` publishes a name after a confirmation. A shot at a candidate by outfit (or carried from one) counts without a name: `countsFor`.
- **Movement** (`setMovement(MovementEvidence)`, `movement.ts`): evidence = log likelihood ratio that this person holds that player's phone, over the last 8 s plus a
  part of what came before. Confirmed at 5, adjusted by the outfit distance (6.5 without outfit evidence), with a lead of 1 over other people and other players.
- **Pick**: `pick(trackId, playerId)` gives any player's name to any person, and keeps the outfit as second reference: whoever fits it later gets the name back as picked. `candidate(trackId)` = the
  suggested player; `confirmByTap` = `pick` for the candidate only; `dismiss(trackId, playerId)` = neither name nor suggestion until this person is lost or meets somebody; also takes a name back.
- Nobody is **assumed**. The only opponent can be suggested while no outfit is seen, or be confirmed by clearer movement. Opponents without a scan are suggested for people
  who are clearly none of the others: by movement (lead 2), else in their order; a dismissed one makes room for the next.
- **Moving a tap**: while a player is named by tap, somebody else is suggested as them after 3 readings that fit the scan at least as well, or with movement ≥ 5 and 2 better.
- **Learn** only from a name that lasted 5 s (by movement: with evidence still ≥ 5). Forgotten when the name is dismissed or contradicted, and 2 s after it is gone.
- **Losing it**: the rules above; movement evidence falls to −0.5 or fits somebody else in view better by 2 (names by movement only); two people meet so closely that
  they may have been mixed up: one of them not detected in ≥ 2 pictures and > 150 ms (nobody detected: 400 ms), or practically at the same place. Evidence is halved, and at most 3.5
  is left when their outfits do not tell them apart; the name stays only with ≥ 5. A tap is lost only with the track, by such a meeting, by ✕ or by another tap.
- Hidden hands are no contradiction: `compareMotion` takes no penalty below 0 for a block without a visible wrist.
- A change of place forgets everybody. No movement data = everything works by tap.

### 5.6 Viewport (`object-fit: cover` mapping)
`s0 = max(screenW/videoW, screenH/videoH)`, `ox = (screenW − videoW·s0)/2`, `oy = (screenH − videoH·s0)/2`,
centre `c = (screenW/2, screenH/2)`. `toScreen(p)`: `nx = mirror ? 1 − p.x : p.x`;
`b = (ox + nx·videoW·s0, oy + p.y·videoH·s0)`; `s = c + zoom·(b − c)`. `toVideo` is the exact inverse.
`visibleCrop()` = normalized bounds of the screen corners mapped to video coords, clamped to [0,1].
The game applies the same zoom to the `<video>` via CSS `transform: scale(zoom)` (origin centre), the
calibration screen mirrors the video via CSS `scaleX(-1)` and uses `mirror: true`.

### 5.7 BodyModel (screen space)
Built from smoothed landmarks mapped with the viewport. Requires both shoulders with v ≥ 0.2, or the
nose and one ear with v ≥ 0.5 (face close-up; the predicted shoulder positions are used), else null.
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

### 5.8 Outfit scan
**Guided scan** (`game/scanGuide.ts`, no DOM): `ScanGuide.add(frame)` → `ScanState`; front, side, back, other side, 3 pictures each, ≥ 200 ms apart; `canFinish` after the front; `done`; `complete` = pictures of all sides; `sides` = finished ones; `result()`.
- **Person**: near-duplicate poses are suppressed first (`suppressNearDuplicates`, the Tracker's rule). Before the first picture the largest person, by shoulders to hips; then who stands within 0.7 torso lengths and 1.4 x the size of the place before. After 0.4 s without them
  the clothes decide (distance ≤ 0.52, old scale, to all sides so far); else `other_person`: no pictures until a front fits, and after 2.5 s of another front (not of somebody smaller in the background) the scan begins again.
- **Problems**, and after how long they are accepted: `no_person`, `other_person`, `several_people` (> 60 % of the torso length; 8 s), `shoulder_hidden` (from the side), `too_far` (torso < 0.12 of the shorter side), `too_close`, `hold_still` (> 0.8 torso lengths a second; 6 s),
  `too_dark` (light < 0.235; 4 s), `legs_hidden` (4 s). Missing for < 0.4 s does not start the wait again. Front for back, left for right, half turned count after 2.5 s, a side for the back after 8 s. A side (not the front) that is shown but not readable is left out after 8 s.
- **Result** (`summarizeSamples`): the old signature is the average of the front pictures; quality = clamp(1 − 2·mean distance to it, 0, 1); `outfit` = the newer descriptions of all sides joined. `weak` = `dark`, `shaky` or `legs` when a third of the pictures or more were only accepted after
  waiting; the quality is then at most 0.5 and `qualityHint` says why. `unsaved(hasScan)` = what is kept when the match starts before Save: all four sides and not weak, or anything for a player without a scan. `scanInstruction(state)` = the text for the player.

**Look-alikes** (`game/lookAlikes.ts`): `LookAlikeFinder.find(players)` = pairs of players with distance < 0.38 (0.5 where one of them has only the old numbers).

### 5.9 Vision tests & harness
Vitest unit tests for Viewport (round trips, mirror, zoom, crop), BodyModel (shapes, hit zones, tolerance,
anchors round trip, rotated bodies), OneEuro, Tracker (id stability, coasting, fade, gating, new tracks),
descriptor (synthetic images: red vs blue vs black shirts → distances
ordered correctly; region math; swatch), IdentityResolver (crowds, look-alikes, missed frames,
face only, no scan). Dev harness `client/dev/vision.html` (+ `.ts`): camera → pipeline → tracker →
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
singularity), `pushQuat` for sensors that give a quaternion.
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
`askedByGame` (optional, native app, ADR-0050): the phone has no question of its own; `permission` is the player's answer about sharing and says nothing about the readings.

---

## 6. Effects & audio (`client/src/fx/**`, `client/src/audio/**`)

Visual style: Graphite (#57, ADR-0035), tactical minimal. Matte effects with normal (`source-over`) compositing
only, no glow and no `shadowBlur`; small cached sprites (rendered assets, below; vignette, text); crisp
1–2 px lines; colours from the muted player/team/weapon palette (`shared/constants.ts`) and the canvas tokens in
`fx/palette.ts`. Canvas text uses the bundled fonts: `'Inter Tight Variable'` (names, numbers) and
`'Inter Variable'` (captions), fallback `system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`; numbers
tabular. Cached text sprites are redrawn once the fonts have loaded (`fx.fontsLoaded()`, `document.fonts`
`loadingdone`).

**Rendered assets (#66, ADR-0037).** Guns, drones, crystal and effect sheets are WebP sprites rendered offline by
`assets/blender/` (its README is the guide). One asset = `client/src/assets/gfx/<id>.json` + `<id>.<layer>.webp`,
collected by glob in `fx/gfxFiles.ts` (the native app: `mobile/src/draw/pictures.ts`); ids `blaster`, `rifle`, `rail`, `nova`, `drone`, `crystal`, `fx`. Manifest numbers are
fractions of the reference size (`gunReferenceSize()` for guns); a manifest also holds the muzzle point, reload pose,
`cell` (where and when an energy cell leaves and locks in) and animation tracks.
- `main.ts` fetches and decodes them (`gfx.load()`) when Home is up and the browser is idle; failed images are retried after
  2 s and 8 s. The service worker precaches every `.webp` (§7.5).
- **Never required:** muzzle position, recoil and hit logic use the manifests, which are in the bundle. While pictures are
  still loading, no gun is drawn, and drones, crystal and effects use simple line art. A gun whose pictures failed once
  (`gfx.missed(id)`) is a plain barrel until they are there.
- Colours are multiplied in once per colour. `fx.prepare(color, droneColor?)` (called after `resize`) does this one picture
  per frame for the local player's shots and, in practice, the drones, so the first shot or drone does not wait for it.
- Memory: a gun's decoded images are freed once it is scaled for the screen and decoded again when the size changes (the
  old copy is drawn at the new size meanwhile); the drone's images are kept only in practice; `fx.releaseSprites()` at the end of a
  match frees everything tinted for its players. A gun that is decoded after the match began is raised into view.
- Failure after that (offline, decode error): the gun keeps its old copies, scaled down once if they are larger than needed,
  and `GunView` asks for the images again after 5, 15 and 45 s, then at the next size change. `gfx.failed(id)` tells that the
  store gave up; `gfx.request(id)` tries again. One download gives up after 30 s.
- Budget: 1.0 MB download for all sprites (`gfx.test.ts`); 40 MB for decoded images plus all overlay canvases in one match
  at 844x390, DPR 2 (`memory.test.ts`). The weapon panel's pictures are separate (`client/src/assets/hud/`, `game/weaponPictures.ts`).

`FxEngine` draws, in order, every frame:
1. Debug skeletons (if `showSkeleton`), then practice drones (`fx/drone.ts`, targets with `drone` set, ADR-0031): a
   rendered graphite quad with a gimballed sensor eye and smeared rotor blades. The drone colour (teal `#8FD3CA` in the
   eye while aimed) is multiplied into its neutral `tint` / `iris` layers once per colour and size; 6-7 `drawImage`
   calls each, placed with `setTransform` (bank = tilt towards the direction of motion); warp-in = easeOutBack scale +
   a thin ring; above 50 % damage a spark or smoke puff every 120 ms. Then the local bonus target (`hud.bonus`,
   `fx/bonus.ts` `BonusRenderer`, ADR-0034): a rendered sand-gold crystal in a slim graphite cradle, told apart from
   the drones by shape (no rotors), not only by colour. It repeats every 60 degrees: its frames are one sixth of a turn,
   drawn as two cross-faded pictures by `spin` plus the still cradle (half-size copies for small targets). A thin
   countdown ring (2 px on a dark underline, 2.5 px while aimed or claiming, pulsing at 1 Hz in the last 30 % of its
   life; reduced motion: no spin, a static lighter colour instead of the pulse). While it is aimed at, a small
   "◆ BONUS" tag stands above the ring, or beside it when there is no room below the top panels, or at its
   upper right and over the reticle while scoped
   (`placeBonusTag`); it never covers the crystal. Warp-in = easeOutBack scale + fade;
   expiry = shrinking and fading over 300 ms; claim = 10 sand shards + one ring wave (`fx.bonusClaimed`).
2. Per target: body hit flash (a brief matte tint of the attacker colour at about 16 %, normal blending, 150 ms);
   hit marks (a small scorched mark in the shooter colour attached by anchor, held then faded over 1.5 s; a miss
   leaves no mark, because nothing ties it to the wall when the phone turns). Shields (`fx/shield.ts`): one look for
   spawn protection (`label.protected`) and the bonus shield (`label.shield`, people only): small bevelled glass plates
   in a hex grid, as a segmented rim fitted to head, trunk and legs with nothing over the body; a hit lights up plates
   of the same grid running outwards (`fx.shieldHit`; 8 shards when it broke).
3. Nameplates above `body.headTop`: a dark translucent rounded panel with a hairline border; name in Inter Tight
   600, letter-spaced, after a player-colour dot (ally: green chevron; dummy: target ring; spawn protection: teal
   hexagon outline); a white 4 px health bar (near-white → sand → coral as it drops) with 1 px segment cuts every
   25 HP and a coral "damage ghost" that drains ~400 ms after a hit; small identity-confidence dots; a 1 px leader
   tick down to the head; size scaled by `clamp(body.scale/90, 0.6, 1.35)`;
   position smoothed. Parts of the HUD over the canvas (`setPanels()`, CSS px) push a plate beside the head, or below the panel when the head is behind it (`clearOfPanels` in `fx/plate.ts`, ADR-0058); beside a drone it clears the rotors. `hud.pointers` that would lie under such a part move out from under it (`clearPointer`). Dead: grey bar + "ELIMINATED · Ns". Unidentified: small grey "?" pill.
   Aimed target: thin accent corner brackets (about 50 % alpha) around the body's bounding box. Allies and drones (their eye turns teal): no bracket. Dummies (practice): "DUMMY n";
   drones: "DRONE n". Bonus marks (ADR-0034): a thin teal shield bar under the health bar (shield HP share, dimming as
   its time runs out) plus a line shield glyph (`label.shield`), and a "NOVA" tag on a small sand panel
   (`label.special`; sprite cached per plate).
4. Particles (matte, batched per colour: thin streaks, small squares and dots, thin rings), tracers (a rendered bolt in
   the shooter colour, 120-170 ms, already more than half of the way out in its first frame, drawn over the crosshair's caption; the rail draws a beam along the full line, violet like its muzzle burst at the gun and wholly in the
   shooter colour from half its length on), one impact burst per weapon that throws its
   spray back towards the shooter, floating damage numbers in Inter Tight 600
   (rise + fade 800 ms, but not into the target's nameplate; headshot = bigger, sand, "HEADSHOT"), opponent muzzle bursts at `body.hands`; an eliminated
   player's silhouette is hatched and dissolved by a line running over the body, clipped to it on the main canvas; kill stamp
   "ELIMINATED" on a small dark panel with a coral underline ("DESTROYED" + an extra ring for a drone). Then
   `hud.pointers`: a small dark round panel with a line chevron for each active pointer to an off-screen drone; a
   pointer with `kind: 'bonus'` is sand with a small diamond and a progress arc (`progress` = the bonus target's
   life left). The Nova Cannon's tracer and impact are sand whatever the player colour.
5. Crosshair at screen centre: a thin white gapped cross, a teal centre dot and a dashed ring in the state colour
   that closes in when locked (idle `#F1F3F4`, enemy `#8FD3CA` + "LOCKED · NAME" on a small dark panel under the cross, moved away from the player's own gun where it would be covered (`GunView.room()`), ally
   `#9FD39A`, unknown `#9AA3AA`, blocked `#8FD3CA` (the shield tone; blue is a team colour), bonus `#E2C48F`, whose tag belongs to the target, item 1), a hairline reload ring, thin hit
   marker "X" (white; sand for headshots; coral + larger on kill; a teal diamond when a bonus shield absorbed the whole hit — `confirmHit(hit, damage, killed, shielded)`).
6. First-person weapon in the bottom-right corner (mirrored to the bottom-left when `hud.leftHanded`, matching the
   mirrored HUD buttons; slightly smaller on landscape screens): four pre-rendered guns (pistol, rifle, rail, Nova
   Cannon), each a stack of layers scaled once for the screen (`fx/gun.ts`): matte graphite with one small detail in the
   weapon accent colour; a plain barrel while the pictures are missing for more than 0.6 s; the manifest's tracks move the parts (slide kick, energy-cell swap on reload); recoil kick, a
   short muzzle burst at the barrel tip that lights the gun for a moment (consecutive bursts lean to different sides of
   the shot, the rifle's most; the rail's follow the beam), reload dip (rifle and rail show the old and the new
   magazine whole beside the gun), switch lower/raise. Reduced motion:
   the parts keep still. No gun is drawn until its pictures are decoded. Hidden when zoom > 1 (scope vignette instead:
   graphite-tinted circular vignette with a hairline accent rim and reticle ticks).
7. Screen effects (all normal blending): a subtle coral damage vignette plus a short attacker-colour edge tint
   (intensity by damage), shake (offset applied to the whole overlay drawing for 250 ms), low-health edges, spawn
   protection: faint teal edges; respawn: soft fade plus one thin teal ring; death: graphite tint plus "ELIMINATED"
   in Inter Tight with a 1 px coral underline; while the local player has a bonus shield (`hud.shield` = its life
   0..1) a frame of the same shield plates along the screen edges (a quiet rim all around, more plates only where no HUD
   panel is), and a soft teal edge flash + light shake (no red) when it absorbs a hit
   (`fx.shieldTaken`).

The local `fire()` must look great even when the network is slow: the predicted impact is drawn immediately;
`confirmHit()` adds the damage number + hit marker later. Effects bound to a trackId keep their last known
body if the track disappears (fade out).

Sfx (WebAudio, synthesized): blaster = short square/saw "pew" with fast pitch drop; rifle = shorter, lower
noisy pulse; rail = charged whoosh + crack; remote_shot = quieter filtered pew; hit = bright tick;
headshot = double tick; kill = descending synth arpeggio + noise burst; blocked = metallic ping; hurt = low
thump + noise; death = falling tone; respawn = rising shimmer; reload = mechanical clicks; empty = dry click;
switch = slide; countdown = beep; go = higher long beep; victory/defeat jingles; ui_tap; ui_join; scan_done.
Bonus targets (ADR-0034), soft and short: shot_nova = deep round "thoom" with a gold shimmer; bonus_spawn = quiet
two-note chime (660 → 990 Hz); bonus_claim = glassy shatter + bell; bonus_fizzle = falling blip; shield_up = airy
swell; shield_hit = muted glass tap; shield_break = short crystalline crack; heal = two warm rising notes;
reward_end = soft blip down. Every sound has a visual cue and a text line in an aria-live region (the HUD notices).
Master gain + compressor; `unlock()` resumes the AudioContext (iOS). Haptics via `navigator.vibrate` (no-op
where unsupported); `bonus` (12 ms: spawn / claim) and `shield` (15 ms: a hit the shield absorbed).

Tests/harness: unit tests for pure helpers (colour ramps, easing, particle integration); dev harness
`client/dev/fx.html` rendering every effect over `client/dev/assets/solo_portrait.png` with synthetic body shapes,
with buttons/auto-play; verified by Playwright screenshots.

---

## 7. App shell & game (`client/src/main.ts`, `ui/**`, `net/**`, `state/**`, `game/**`)

### 7.1 Connection & store
- `Connection`: ws URL `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`; reconnect with
  exponential backoff (0.5 s → 8 s, jittered) until `close()`; ping every `PING_INTERVAL_MS` → RTT EMA and clock
  offset (`serverTime − (clientTime + rtt/2)`, median of last 5); `serverNow()`. `lastCloseCode`: why the last
  socket was closed, `null` once a new one is open.
- `RoomStore`: applies `welcome`/`room` (replace snapshot), `shot` (patch target health / alive, shooter
  shots/hits — and, for instant HUD feedback, kills / deaths / respawnAt / protectedUntil; the server's next
  snapshot replaces them), `respawn` (patch), `left` (clear room), emits events. Session persistence
  (`state/roomSession.ts`, ADR-0039): on `welcome` store `{code, playerId, token}` in `sessionStorage['neontag.session']` and,
  with `lastConnectedAt`, in `localStorage['neontag.session.last']` (refreshed at most every 5 s with server messages and on
  `pagehide` / hidden); whenever the connection (re)opens and a session exists, send `resume`; on `left` /
  `SESSION_EXPIRED` clear both (`replaced` keeps the relaunch copy).
- Server restart (#22, ADR-0046): a close with `CLOSE_SERVER_RESTART` while in a room → `onServerRestart` (toast "The server is updating…"), reconnect as usual; when the
  resume is then refused, `onLeft('restarted')` instead of `'expired'`: Home, its own text, and the join field stays empty. `'restarted'` exists only in the client
  (`RoomEndReason`), not in the protocol.
- Relaunch: a window without a session of its own uses the relaunch copy at its first start (not after a reload,
  `sessionStorage['neontag.started']`) while it is younger than `RELAUNCH_MAX_AGE_MS` (grace + 60 s, because browsers store late;
  older: deleted; the server decides), unless it was opened with an invite link to another room. One window per slot: a window in a room holds a
  Web Lock for its slot, and a stored session is resumed at start-up only after claiming that lock (wait ≤ 1.5 s;
  `store.resuming` is true meanwhile for a reload, a new window shows a normal Home). Slot in use by another window: this window's session is dropped, `onSlotBusy` → toast "Room X is still
  open in another window", Home stays usable. No Web Locks: a reload resumes, a relaunch does not.
- Bonus targets (ADR-0034): `RoomStore.myBonus` (`{id, spawnAt, expiresAt}` in server time, or null) is **state**,
  so a game screen mounted later (resume, countdown → game, back from Calibrate) still sees it: set by
  `bonus_spawn`, cleared by `bonus_end` / own `bonus_claimed` with that id, a welcome, `leave`, and whenever a
  snapshot / shot leaves the local player dead or the phase not `playing`. `applyBonusClaimed` (points, claims,
  `hits + 1`, the reward: special / shield / healed health; team points + points), `applyRewardEnd` (clears the
  special or shield) and `applyShot` v2 (`hit.shield` updates or clears the target's shield, a bonus-weapon shot uses
  a shooter charge, `hit.killed` clears the victim's shield and special, a kill adds 100 team points) patch the
  snapshot immutably; `onBonus(cb)` emits the four bonus messages after they were applied (practice:
  `PracticeAuthority.onBonus`, same shapes). `GameAuthority` gains `sendShot(seq, weapon, hit, bonus?)`, `bonus()` and
  `onBonus()`.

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
### 7.6.1 Lobby (ADR-0056, `ui/screens/LobbyScreen.ts`, `ui/lobby/`)
- `squad.ts` (no DOM, also native): `layoutStage(players, area, measure)` → figures (ground point, picture height, head top, mirrored, depth, ring), labels, scan mark, free places, team
  zones, QR card. `area` = screen size, free edges between notches and bars, and the gap in the bottom bar where the front player may stand. Compact form below `SMALL_STAGE_WIDTH`
  (700 px between the edges). 1–4 players: arc, QR card beside; 5–8: wedge. Labels never overlap and stay in the area (tested with random rooms at eight screen sizes).
- `looks.ts` (no DOM): `lookOf(player, index)`, `figureFor(look, scanned, pose, swatch)` → picture names, colour of the top (`topColor`, dark colours lifted), head height. Unscanned: the
  grey figure. Ready (not the host, not offline): `ready` pictures. `lobbyView.ts` (no DOM): `stagePlayers(room)`, `describePlayer` (accessible name), `playerFacts`, `mainButton`,
  `scanButton`, `motionButton`, `settingsLine`, `settingsFacts`. `stage.ts`, `figure.ts`: these numbers as DOM; `pictures.ts`: URLs of `client/src/assets/lobby/*.webp`.
- Pictures: 640×800 (figures), 2552×1179 (arena), made by `assets/blender/lobby/`; not in the service worker's precache, cached when first shown.
- The host removes a player with two taps within `KICK_SURE_MS` (ADR-0058). "Scan needed" stands on the blank heads; when one head is too small for the words, all have the icon and the words are in the label (short for all as soon as one label needs it; left out before a name is cut).
- DOM order = join order; one button per player. Movement (gliding, dropping in, a hop on Ready) only without `prefers-reduced-motion`.
Match length (issue #53): `lobby-length-picker` for the host at full size sends `{t:'settings', settings:{durationSec}}` on one tap, disabled while offline; in the compact form and for
everybody in the settings sheet too. Host taps on any lobby setting show at once, rule note included (`withPendingSettings` in `ui/format.ts`): an older snapshot does not flip a newer tap
back, a snapshot carrying the tapped value confirms it, and after 2.5 s without one (refused / ignored) the room's value is shown again; a tap that cannot be sent (offline) is not shown.
Arrow keys move the selection and focus with it. Guests: the length is in the line under "Rules"; `lobby-length-value` is a polite live region for screen readers. The HUD clock shows
`durationSec` during the countdown and counts down from `phaseEndsAt` once playing.
Bonus targets in the lobby (ADR-0034): `lobby-setting-bonuses` in the settings sheet (sends `{bonuses}`); the rule note (`matchRule`) says "First to N points (100 per kill, 25 per bonus)
or best after T", and discloses the catch-up ("… trailing players find them slightly more often"). Players whose app speaks protocol 1 get the words "Update app" while bonuses are on
(`isLegacyClient`).
Motion access: where the phone would ask (iOS) and nothing was decided yet, the first Ready or Start opens a sheet that says why (`motionQuestion`); "Allow and …" calls
`ctx.motion.request()` first thing in the tap, "Not now" is remembered like a refusal. Without it the others confirm by tap and bonus targets use screen mode. Home's Join asks too.
Scans in the lobby (ADR-0061): the outfit button shows the colours and the age (`scanAge`), or "Scan again · For better recognition" when an older app made the scan (`wantsBetterScan`). Two players who look alike
(`LookAlikeFinder`): one line under the top bar (`lookAlikeNote`, my own pair first) and a line in the sheet of each of them.
Old outfit scan (ADR-0060): with a saved scan for which `isOldScan` is true the lobby asks "Still wearing this?" (`oldScanQuestion`): yes renews and sends it, no opens the scan. It is not sent before. A scan made offline is sent after the reconnect (`scanToSend`).
Place (ADR-0044, ADR-0060; "Normal" = private): `lobby-setting-place` in the settings sheet, one line on what it means (`placeRule`). In a public place the bottom bar has a "Motion" button; its sheet says what the
phone shares and why (`MOTION_WHY`, `ui/motionConsent.ts`) with an "Allow" button where the phone would ask. The sensors are asked for at Join, Ready, Start and "Allow"
(first thing in the tap). `LocalSettings.motionRefused` remembers a refusal; then only "Allow" and Practice ask. Where no tap is needed the lobby starts the sensors,
keeps looking whether they deliver (a phone at rest may send nothing) and reports it (`ready` with `motion`).
`motionRefused(ctx)` rules: after a refusal nothing is shared, also when events flow (`MovementLink`); with `askedByGame` everything but a yes is a refusal. Labels of players without movement say "Confirm by tap" (`confirmedByTapOnly`: after Ready, for the host after 4 s, after a match or for
older apps).
`AppContext.clock` (`ar/clockSync.ts`, fed with every `pong` by `net/serverClock.ts`) turns `performance.now()` times into server time; extra pings (`Connection.ping()`, never connects) after connecting and after the page was hidden.
Results with bonuses (`results.bonuses`): a SCORE column after the name (score, "◆n" claims in small sand under it);
teams show "N pts" under their kills; the HS column is hidden when the table is narrower than 360 px (container
query); the subtitle says "Score limit reached" for `kill_limit`. Bonuses off: unchanged.

### 7.3 MatchEngine and GameController (game screen)
- **Who does what (ADR-0049):** `game/MatchEngine.ts` plays the match and has no DOM; the native app uses the same file. `game/GameController.ts` is the browser shell: page
  elements, camera and detector start-up with overlays, menu, keyboard, wake lock, page visibility, the rAF loop, `window.__neontag`.
- **Engine:** `new MatchEngine(ports, options)`, `setScreen(w, h, pixelRatio)`, `start()`, then `frame(now)` once per drawn picture and `onDetection(frame)` per detector result; `fireDown`,
  `fireUp`, `reload`, `switchWeapon`, `scope`, `pressWho`, `pickWho`, `closeWho`, `dismiss`, `recenter`, `motionTapped`; `pause` / `resume` (background), `forgetPeople` (new camera stream), `resendCrop` (detector started
  anew), `debug()`, `stop()`. `ports` (`game/matchPorts.ts`): store, connection, clocks, motion sensor, compass, camera size, detector, effects, HUD, sound, haptics, settings, `inputBlocked`,
  `movementRefused`, `releaseControls`, `showCamera`. `options.practicePeople: false`: practice with drones and bonus targets only.
- **Order in a frame:** size → viewport, zoom, crop → tracks → names → bodies → drones → bonus target → aim → WHO? / NOT → authority, own state, phase, countdown → weapon → `fx.render` →
  heartbeat → HUD (≤ 10 Hz). `GameController.test.ts` compares scripted runs with recordings (`game/recordings/`): every call to the outside, in order.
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
- **Names and FIRE** (ADR-0060, both places): FIRE always shoots. `pickAimedTarget(bodies, point, tol, layers, shootable)` prefers, within the tolerance, people at whom a shot can count. `WhoButton` (`game/whoButton.ts`): the
  button is about the person really nearest the crosshair (not with a bonus target aimed, when dead or outside countdown / playing), stays 1.5 s after the aim slipped onto nobody, changes to somebody else after 0.3 s.
  - `HudView.who` = `{kind, name, choices}` or null. `kind 'not'`: "NOT ANNA"; `'who'`: "WHO?", for people without a name and for guesses among several opponents. `choices` ≠ null: the list is open, likeliest first.
  - `MatchEngine.pressWho()` (also the key X): one opponent → names or un-names at once; several → opens the list ("not" takes the name away first); closes an open list. A second press within 0.4 s is ignored.
    `pickWho(playerId)`: for the person for whom the list was opened, else whoever the button would be about now; false = nobody, the list stays. `closeWho()`. The list closes itself after 10 s. `dismiss()`: NOT without a list.
  - A person who appeared less than 0.4 s ago and waits for the second reading has no button yet. After that everybody without a name has one, whatever the reason.
  - `HudView.hint` for 4 s: `looks_different` (first person too far from every scan, once per match), `nobody_found` (5 shots in a row with nobody found within a quarter of the screen width; at most every 30 s).
  - Forgotten: everything at the end of a match, at the countdown and in another room; people only (picked outfits stay) with a new camera picture or a hidden page.
  - `peopleInView()`: what the naming knows about each person, worked out only on demand, for the report of testers. Player ids must not leave the phone.
- **Report for testers** (`LocalSettings.testerReport`, off by default; `game/recognitionReport.ts`, pure, shared by both apps): `createRecognitionReport({ now })` → `add({people, fps, inferenceMs, finder})` about every `REPORT_EVERY_MS`
  = 500 ms, `missed()` (button MISSED: keeps what the newest look saw), `lines()` for the panel, `text({app, phone, place})` for Share, `clear()`. In memory only: the last 5 minutes before the newest look (so it can be shared long after the match), at most 750 looks of 8 people and 100 MISSED.
  Players are turned into P1, P2, … when they go in; no ids, names, pictures or outfit numbers are kept. Nothing is sent: the tester shares the text through the phone's share sheet or as a file.
- Outfit scan (`signatureStore.ts`): `savedAt`; `isOldScan` after 12 h or without an age: ask "Still wearing this?" before using it, `saveSignature` renews it; `scanToSend(saved, me)` = the scan the server lacks, also when only the newer description is missing there; `signatureMessage(scan)`; `wantsBetterScan(me)` = scanned with an older app, suggest a new scan. Asked in the lobby, and in a running match
  when the server has no scan of this player (joined late, or no answer in the lobby): the game's own confirm dialog, "No" keeps the match going without a scan.
- Public place (ADR-0044; `place` follows the room, practice has none):
  - `MovementLink` (`game/movementLink.ts`): reads the phone every 60 ms, sends batches every 250 ms only during countdown / playing with an open connection, takes in
    `motions`, gives each detection picture's people to `MovementEvidence`, does part of the comparison per drawn picture. Starts anew with the tracker (new camera
    stream, page hidden). The first taps ask for motion access again where a reload lost it and it was not refused.
  - Only targets with a name go to `fx.render`: nothing is drawn on strangers. Aiming still sees everybody. Whoever `countsFor` a player has the crosshair `enemy` and
    can be hit without a name; the others have `unnamed` (hollow ring), the shot is a miss, and they do not keep the crosshair from the bonus target.
  - Countdown: "Hold your phone up and tilt it for 2 seconds" on phones whose sensors deliver and whose player shares movement.
- Practice mode (`PracticeAuthority`): local simulation with the same damage rules and the same shot rate
  token bucket (`takeShotToken`, ADR-0019; `reset()` refills it); each visible track is a
  dummy (`playerId = 'dummy-<trackId>'`, name `DUMMY <n>`, 100 HP, respawn 3 s, no protection); emits the same
  ShotEvent/RespawnEvent shapes; HUD shows hits/kills instead of a timer.
- Practice drones (ADR-0031, `game/drones.ts`, `game/droneStage.ts`, `game/droneBody.ts`, `game/pointers.ts`): `DRONE_COUNT` = 3 virtual
  dummies (`PracticeAuthority.addVirtual`: `drone-<n>`, "DRONE n", 60 HP, `#E5867A`; never bound to tracks or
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
- Bonus targets (ADR-0034, `game/bonusTarget.ts`, pure, seeded, no allocation in `update`): the game follows
  `authority.bonus()` every frame (store state online, practice authority offline) and keeps one `BonusTarget`. The
  camera pose / projection is shared with the drones (`ArView.update` in `game/arView.ts`, run every frame while bonuses are on, so a new
  target is placed beside the current heading); motion sensors are started on mount when bonuses are on. The target
  is placed by the frame (`BonusStage.step` in `game/bonusStage.ts`), never from the `bonus_spawn` handler. **World mode** (sensor pose, back camera): spawned 20–60° to either side of where the camera
  looked, elevation −5…+12°, 3–4 m; drift ±3° and a 0.4° bob (reduced motion: 1° float); sized by
  2·f·0.22 m / (distance · depth), 28–220 px; an edge pointer (`kind: 'bonus'`) while off screen. **Screen mode**
  (no sensors, front camera, desktop; the crosshair cannot move over the picture, so the target comes to it): an
  eased figure-eight through the screen centre, x = 0.22–0.30 · W · sin u·|sin u|, y = ±0.08–0.11 · H ·
  sin 2u·|sin 2u|, u = 0.55–0.7 rad/s · t + phase (reduced motion: 0.75× speed), slowing down at the centre and the
  ends; it starts away from the crosshair and passes under it 1.2–3.5 s after it appears on screen and again about
  5 s later (unit-tested: every spawn spends ≥ 600 ms within the tightest weapon's tolerance during its life). Kept
  inside a play band (x 12–88 %, y 20–74 %: never under the HUD panels) and eased away from people's boxes
  (preallocated `AvoidBoxes`), 20 % of the short side (60–140 px). A frame change keeps id and times; entering
  screen mode starts a new sweep, and a world → screen → world round trip (sensor stall, hidden page) keeps the
  world direction. **Hittable** when warp ≥ 0.6, `serverNow >= spawnAt + BONUS_CLIENT_MIN_CLAIM_MS` (450) and before
  `expiresAt`; hidden locally at `expiresAt` (grey 300 ms fizzle) even if `bonus_end` is late; never shown again
  once ended (`BonusClaimTracker.doneId`). **Aim (A7):** after `pickAimedTarget`, the bonus target (core circle, radius
  0.5 · size, the weapon's tolerance) takes the shot only when no person or drone contains the crosshair and it is
  strictly closer than the best regular target (`bonusWinsAim`); crosshair state `bonus`. **Claim:** that shot
  goes out as `sendShot(seq, weapon, null, id)` (state 'claiming'); `game/bonusClaim.ts` `BonusClaimTracker`: one
  claim in flight per id, retried after 700 ms without an answer, at most 3 tries; when the last one times out the
  target fizzles locally (no bonus lock on a target this client will not claim); other shots at it in the meantime
  are plain misses. `bonus_claimed`
  (own) → shards at its last position, the reward notice, `bonus_claim` + `shield_up` / `heal` / a soft nova
  sound; a weapon reward → `weapon.grantSpecial(weapon, charges, untilLocal)` with `untilLocal = now + (until −
  serverNow)`. A game screen mounted after the claim (reload / resume within the grace, back from Calibrate) seeds
  the weapon state from the snapshot's `me.special` once (`specialToResume`: alive, 'playing', charges and time
  left, an `until` not given before). `bonus_end{expired}` → fizzle + `bonus_fizzle`; withdrawn / match_end → hidden silently.
  `bonus_spawn` → `bonus_spawn` chime + 12 ms haptic. Claims by others show only on their nameplates (no kill feed).
- `WeaponState` bonus weapon: `grantSpecial` selects it at once when the trigger is up, else on the next release
  (a held trigger is never interrupted), cancels a reload, remembers the regular weapon; the cycle is
  `[nova, …WEAPON_IDS]` while held; it fires at its own interval with `ammo = charges`, never reloads; the last
  charge, its local expiry, `endSpecial` (own `reward_end{weapon}`), death or a new match end it (`special_end`
  event → soft `reward_end` blip) and switch back to the remembered weapon. Scope zoom resets on the switch.
- HUD (A11, everything inside existing panels): the bonus shield is a 2 px teal line under the HP bar (its HP
  share of max health) plus "◇ 7s" after HP (practice: in the stats row); a selected bonus weapon turns the weapon
  panel sand-edged ("Nova Cannon", diamond pips `◆◆◆◆◇◇` for the charges, the bar shows the time left); while not
  selected SWITCH carries a small sand "NOVA 9s" tag; "◆ 75" follows K/D (practice: the stats row) when bonuses are
  on; the timer pill gets " · ◆ 8" while the bonus target is alive but off screen (practice: "◆ 8" alone); teams
  show team points with bonuses. The notices stand on top of the weapon panel (mirrored when left-handed), clear of gun and
  crosshair; long ones wrap. Left-handed they share the screen edge with the kill feed, which then shows fewer rows on
  short screens. Reward confirmations use them for 1.4 s ("◆ NOVA CANNON · 15 s · +25",
  "◆ SHIELD · 10 s · +25", "◆ +40 HEALTH · +25"; "◇ SHIELD BROKEN"); a hit the shield absorbed reads
  "HIT BY BOB ◇20" (or "−12 ◇20") in teal, with a teal edge flash and the `shield_hit` / `shield_break` sound
  instead of the red damage effects.
- Practice bonus targets: `PracticeAuthority` runs the server's rules (`shared/bonus.ts`) with practice timing
  (first after 6 s, then every 15–22 s, 10 s life) and rewards weapon / shield only: the first claim the weapon, the
  second the shield once as a preview (nothing in practice damages the player; a second notice reads "◇ PREVIEW ·
  BLOCKS 50 IN MATCHES"), then the weapon; `myRewards` = {shield, special, bonusPoints, bonusClaims}. Test
  options: `practiceOptions.bonus = false | { firstMs?, intervalMs?, lifetimeMs?, rewards? }`. Debug adds
  `bonus` ({id, state, onScreen, hittable, aimed, x, y, world} or null), `rewards` (+ `weaponSpecial`), `bonuses`,
  and per target `shield` / `special`; `window.__neontag.centerBonus()` pins a screen-mode bonus target under the
  crosshair (tests).
- Lifecycle: on `visibilitychange` hidden → pause loop and pipeline; no sounds / haptics while paused (main.ts
  also calls `Sfx.setBackground(hidden)`, which suspends the AudioContext on every screen); visible → clear
  queued effects, restart camera if its track ended, resume. Unmount stops everything except the shared pipeline
  model.
- Shot anchors are converted with `wireAnchor` when sending a claim and when reading echoed / remote anchors
  (ADR-0024).

### 7.4 Calibrate screen
Front camera (toggle back), mirrored preview, guide skeleton (own small canvas drawing), status text per
`ScanGuide` (§5.8): `scanInstruction` in large letters (`ui/steady.ts`: shown after 300 ms, a new side at once), four tiles with the pictures taken, a sound and a flash after each side; **Finish now** from the
front on; a pause keeps the sides, another camera starts again. Done → swatch (`lobby/swatch.ts`) + quality hint ("Good scan", or why it could be better), a note when sides are missing → Save
(`signature` message, or local storage only when not in a room) → navigate back; Retry; Cancel. The match starts first: `unsaved()` is saved and sent, a toast says what happened. The screen of the phone stays on (`game/wakeLock.ts`, also in a match). Works with the phone
upright (recommended by the hint) or sideways, also when it is turned during a scan (ADR-0038).

### 7.5 PWA
`manifest.webmanifest` (name and short name "Light Ops" (ADR-0045), `id` `/`, display fullscreen, orientation landscape (ADR-0033), theme `#0D0F11`, icons 192,
512, maskable 512, apple-touch-icon 180), `sw.js` (cache-first for `/models/`, `/mediapipe/`, `/assets/`, icons;
navigations to app routes — extension-less paths and `/index.html`, but not `/motion-test` (§4.6), `/privacy` and `/support` (below) — answered from the worker's own shell cache
`/`, see Updates below; versioned cache name — the production build stamps a hash of the build output and of `sw.js` itself into
`VERSION`, so each release installs a new worker and drops the previous shell cache; skip `/ws`). The model cache
is `neontag-models-${MODEL_VERSION}`, where the build stamps `MODEL_VERSION` = hash of the tasks-vision version and
the shipped `/mediapipe/` + `/models/` bytes, without files that have their version in the name (`*_v1.tflite`): it survives ordinary releases and is replaced when the runtime or a
model changes. Install also precaches `PRECACHE` = every built JS/CSS file and the bundled `.woff2` fonts and `.webp` game sprites (ADR-0037), including the
lazily loaded vision chunks (ADR-0022; helpers in `client/src/ui/swBuild.ts`); install fails (and the half-filled shell cache is
deleted) when `/`, a file it references or a `PRECACHE` file cannot be stored, so the browser retries at its next
update check (icons and the manifest are optional). iOS meta tags (`apple-mobile-web-app-capable`,
status bar style). Viewport meta `width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no`.

**Pages for the stores (ADR-0047).** `/privacy/` and `/support/` are static files in `client/public`: no script, own inline style, nothing loaded
from elsewhere. The service worker neither answers nor precaches them, so they need the network and are always the current text. `/notices/person-detector.txt` is the licence notice of the person detector file, linked from `/support/`. Linked in Home's
footer and in the native app's settings (always the public server's pages). A worker from before this rule answers them with the game until it is updated.

**First-load AR data (ADR-0027, `ar/assetPrefetch.ts`, `ar/visionAssets.ts`).** As soon as a service worker
controls the page (right away on later starts; after `clients.claim()` on the first visit), the page fetches every
file AR loads — `vision_wasm_module_internal.{js,wasm}` and the pose model of the current setting (~21 MB with Lite)
— through the worker, whose cache-first route stores them in `neontag-models-${MODEL_VERSION}`. The page reads the
bodies for byte progress (Content-Length when not compressed, else the expected sizes) and then checks with
`caches.match` that each file was stored. Files already cached are skipped, so a run after an eviction, a model
switch or an update that changed `MODEL_VERSION` fetches only what is missing. After `ready` the page fetches the person detector once, quietly: no progress, no error, nothing waits for it (ADR-0062). Failures (server asleep, offline,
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
Graphite (#57, ADR-0035); source of truth `docs/design/ui-refresh/graphite/tokens.css`. Surfaces: bg `#0D0F11`,
surface `#111417`, field `#121518`, raise `#16191C`; hairlines `#23292D` / `#2C3237` / `#3A4248`; text `#F1F3F4`,
`#C9D0D4`, `#9AA3AA`, `#7E878F`; one accent `#8FD3CA` (line `#2E4744`, primary fill `#D8ECE8` with `#0D1513` text);
ok `#9FD39A`, warn `#E2C48F`, danger `#E5867A`. HUD panels over the camera: `#0C0E10B8` + 1 px `#FFFFFF14` border
(no backdrop blur in the match). The pre-Graphite aliases (`--panel`, `--accent-2`, `--good`, ...) are gone. Radii 6 / 10 / 16; 1 px hairlines; no
glow, no gradients; primary button filled light teal, secondary outlined; uppercase letter-spaced eyebrow labels;
tabular numbers; line icons (1.5 px stroke, round caps). Fonts bundled from `@fontsource-variable` (latin subset):
`'Inter Variable'` (UI) and `'Inter Tight Variable'` (display, big numbers, names), fallback
`system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif` (`ui/fonts.ts` loads them; canvas stacks in `fx/text.ts`). Brand mark: crosshair in a circle
(outer `#3A4248`, inner ring + ticks + dot `#8FD3CA`); icons are generated by `npm run icons`
(`scripts/make-icons.mjs`). Buttons ≥ 44 px tall; safe-area insets respected.

### 7.7 Landscape only (ADR-0033, `ui/orientation.ts`)
The whole app (Home, Lobby, Results, game) is laid out for a phone held sideways, except the outfit scan, which also
works upright (ADR-0038); landscape is the main
layout (`@media (orientation: landscape)`: two-column Home and Results, the lobby stage on one screen without scrolling (§7.6.1), sheets ≤ 640 px wide; ≤ 500 px tall: compact
headers, buttons, banners, toasts, sheet actions kept at the bottom of the panel, a two-column in-game menu, the scan
panel in the bottom-left corner (Graphite, ADR-0035; it was bottom-right) — narrower below 720 px wide, clear of the framing guide; the canvas "ELIMINATED"
title sized by min(10 % of the width, 12 % of the height)). Portrait rules remain for desktop windows. Checked at 568×320, 667×375, 740×360, 844×390.
- **Lock (Android).** The manifest locks the installed app (`orientation: landscape`). In a tab, a click on a
  button with `data-lock-landscape` (`button(…, { lockLandscape: true })`: Create, Join, Return, Practice,
  Ready, Start, Back to lobby) runs `OrientationGate.requestLandscape()` in the capture phase of the gesture:
  `landscapeLockPlan()` → `'fullscreen-lock'` (`requestFullscreen({ navigationUI: 'hide' })`, then
  `screen.orientation.lock('landscape')`), `'lock'` (already fullscreen / installed) or `'none'` (desktop, iOS, no
  lock API, no fullscreen). The room-code field's Enter / Go key calls it too before joining. Failures are ignored.
- **Rotate prompt.** `needsRotatePrompt()`: a handheld device (`isHandheld`: iOS / iPadOS, Android, or touch with
  a coarse, non-hovering primary pointer) whose viewport is portrait (height > width), unless
  `screen.orientation.type` is landscape (split screen / Slide Over). While a text field has focus (soft keyboard:
  the viewport can be wider than tall in portrait), a screen type that was landscape when typing started and is
  portrait now also counts as portrait (`ViewState.editingFrom`). Then `rotate-prompt` (z-index above sheets
  and the update banner, below toasts; opaque, fades in after 0.45 s so it does not flash while Android turns the screen) shows "Turn your phone sideways" — on iOS plus `rotate-ios-hint` (turn off
  Portrait Orientation Lock in Control Center), on Android with a usable lock plus `rotate-lock` ("Play in
  landscape", hidden after a refusal). Re-evaluated on `resize`, `orientationchange`, `screen.orientation` change,
  the portrait media query and `fullscreenchange`. Never on desktop.
- **While shown** (`AppContext.orientation.blocked`, `<html data-rotate="prompt">`): `#app` is `inert`, the focused
  element is blurred; the game releases its triggers and ignores fire input (`firingAllowed` false, debug
  `inputBlocked`), but nothing else stops: camera, detection, match clock, connection and room session continue.
- **Outfit scan (ADR-0038).** While the route is `calibrate`, `OrientationGate.setUprightAllowed(true)`: no prompt, and where
  the plan is `'lock'` the lock becomes `lock('any')`; leaving restores `lock('landscape')`. Chrome's `any` follows the
  phone's auto-rotate setting: with auto-rotate off the scan stays as the system is set (usually upright). Save / Cancel call
  `requestLandscape()`; the Scan buttons do not.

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
  the host hits the guest afterwards) and the outfit scan upright and turned (fixture `solo_portrait`, ADR-0038), joining with the
  keyboard's Go key (fullscreen requested), and the 568×320 layout (no sideways overflow, main actions on screen); bonus
  targets (ADR-0034): practice (`practice-bonus.spec.ts`: claim → Nova Cannon panel with pips at 844×390 and
  568×320; the second target claimed without centring it — its screen-mode sweep brings it under the crosshair and
  the page fires when the crosshair turns sand (bonus) — → the shield with its preview note; the weapon expires; the first
  claim must succeed on the first press) and online (`multiplayer.spec.ts`: the server's test hooks
  `NEONTAG_TEST_HOOKS=1 BONUS_FIRST_MS=1500 BONUS_INTERVAL_MS=2000 BONUS_FORCE_REWARD=weapon,shield` in the
  Playwright webServer; the host claims the Nova Cannon, reloads the page and gets it back with 6 charges, claims a
  shield, the guest sees it on the nameplate and a guest hit is absorbed (a shield that runs out first is claimed
  again), results show SCORE and the claims, then the host turns bonuses off and none appears); the other practice specs switch bonus targets off. All flows run in landscape phone viewports
  (844×390) with landscape camera fixtures (1280×720: `solo_landscape`, `solo_red_landscape`, `duo_landscape`,
  `empty_room`).
- Guided outfit scan (`outfit-scan.spec.ts`): the page turns the detected body points, because the person in the fake camera never turns; all sides, the front alone, nobody in view, "Scan again", look-alikes.
- Lobby stage (`lobby.spec.ts`, ADR-0056): a room of eight (one browser, seven sockets) at 844×390 and 568×320: right pictures and words, everything on the screen, 44 px targets, no button over
  another, characters, teams, a player's sheet and kick, invite sheet, the motion question before Start.
- Public place (`public-place.spec.ts`, ADR-0044): nothing on an unnamed person, FIRE shoots and names nobody, WHO? names Bob, then a hit; movement sent and received; a change to private
  between matches; motion refused: remembered, marked in the lobby, still playable; NOT and a shot at a stranger. Specs that need names at once choose the private place (`setPlace`).
  No E2E test gets a name by movement: the filmed people do not move with the simulated phones (unit tests: `IdentityResolver.public.test.ts`, `movement.test.ts`).
- Movement test page (`motion-test.spec.ts`, §4.6): a filming page and two player pages with synthetic sensor events, table, marks, saved file through
  the evaluation script; more than 4 people in one picture with the limit at 8 (`crowd_landscape`); a lost camera comes back; not in the game's downloads or caches, not answered by the game.
  `scripts/motion-test/*.test.ts` run the evaluation on made-up recordings with known truth, the null case included (must be STOP).

---

## 9. Native app (`mobile/**`, ADR-0040, ADR-0041)

React Native app for Android (9 or newer) and iPhone (iOS 15.1 or newer; not made for iPad, ADR-0047), application id `com.lightops.app` (ADR-0045), landscape only. The full design and the
vision contract are in `docs/design/native-app.md`; setup is in `mobile/README.md`.

- **Same server, same protocol** (`shared/protocol.ts`, unchanged). `Connection`, `RoomStore` and the relaunch session (§7.1) are the
  web app's own files. The app has one window, so the slot lock is always granted.
- **Reused modules** are exactly those exported by `mobile/src/logic/index.ts`. They get storage, socket address and clock from the
  outside and are type-checked without the DOM library. `MatchEngine` (§7.3) is among them: the match itself is shared by practice and the online match.
- **Vision:** `NativeVisionPipeline` implements `VisionPipelineApi` (§5.2) and `NativeCamera` implements `CameraController` without `video`.
  Frames follow §5: un-mirrored full-frame landmarks, `v = min(visibility, presence)`, `captureTime` on the `performance.now()` clock.
  MediaPipe runs natively in VIDEO mode on its own thread; JS reads only the newest result.
- **Motion sensor:** `NativeMotionSensor` implements `MotionSensorApi` (§5.10) and `AbsoluteRotations` (`MatchPorts.compass`; Android only). Times are on the `performance.now()` clock,
  as those of the camera pictures. It rests in the background.
- **Movement in a public place** (ADR-0050): the app asks by itself at the first Ready or Start, in the lobby's *Motion* sheet or in Settings; nothing is shared without a yes (`motionRefused(services)`).
  `LobbyMovement` reports `ready` with `motion` as the web lobby does; the sensors run in the lobby only in a public place and after a yes.
- **Person detector** (ADR-0062): `neontag_finder.cpp` is the twin of `personFinder.ts` (§5.2) with the same cases; loading, failures and threads: `docs/design/native-app.md`. `stats.finder`, `box`, `cropped` and `guessed` arrive through result layout 3.
- **Outfit descriptor:** `neontag_frame.cpp` computes the values of `descriptor.ts` (§5.3), so web and native players can compare outfits.
- **Screens:** Home, Settings (detection model, share movement, sound, vibration, server, app version, links to the privacy and support pages), Lobby (below), last results (from the lobby),
  outfit scan (landscape only), AR check (with turn, tilt, roll and compass; for testers, under Settings → Advanced, as is the server address), practice, and the match with its results.
- **Look:** the colours of §7.6 and the web app's fonts in `mobile/src/theme/tokens.ts`; its line icons (`client/src/ui/icons.ts`) as a font (ADR-0054). User-provided strings go into React Native `Text` only.
  Sizes, places and words of every screen follow the web app's CSS; short movements (`ui/motion.tsx`) stop when the phone asks for less motion.
- **Lobby** (ADR-0057): the stage of §7.2 with the same places (`layoutStage`), words (`lobbyView.ts`), characters and pictures; the numbers of `lobby.css` are in `src/screens/lobby/`. The stage, the heads and the QR code
  are drawn on Skia (`StillCanvas`, only when something changes; `LobbyPictures` paints the top in the player's colour and keeps 9 million pixels plus what is on the stage; painted ahead on Home and the results, freed by a match, ADR-0058); buttons and words are React Native views. Without Skia or a picture the
  lobby works with plain figures. Sheets (`ui/Sheet.tsx`; X, *Done*, a tap beside it or back closes them): invitation, settings (all of them; facts for guests), player (host: *Remove from room*), own character
  (saved as `look`, sent again in the next room), movement. *Leave* and back ask first.
- **Practice** (ADR-0051): three drones and bonus targets, no room or connection needed. `practicePeople: false`: people in the picture are nothing, the detector does not run. Stands still in the menu, in the
  background and while the camera is away. Without a motion sensor the drones move on the screen. Menu: sound, vibration, side of the FIRE button (`leftHanded`), leave; the back button opens and closes it.
- **Online match** (ADR-0052): the engine runs from the countdown to the end, also while the camera or the detector still loads. HUD and drawing appear with the first analysed picture and then stay; until then there is the message and the menu button. The HUD also waits for the pictures of the first weapon, the shots and the drones, at most 4 s (ADR-0058); meanwhile the menu button (practice: EXIT too) works and no gun is drawn.
  Clock, team scores, ping, kill feed (3 rows), "RECONNECTING…". WHO? / NOT beside the crosshair with the list of players, and the two hints (§7.3); with the report for testers on, its panel and MISSED. Public place: a hint to tilt the phone in the countdown, only for
  players who share movement. Who has not answered the movement question yet is asked when the match begins. Menu: also sharing movement (public place), *End match* (host), leave after a question.
  In the background the engine rests, as on the web. Results as in §7.2, the jingle plays once.
- **Sound:** the sounds of §6 as files, played by `NeonTagSound`; `settings.muted` switches them off. No heartbeat at low health: only the picture shows it.
- **Match graphics** (ADR-0055): the web app's `FxEngine` (§6) with its pictures, on Skia. `skiaCanvas.ts` is the part of Canvas 2D that `client/src/fx` uses (`types/web-only.d.ts`), `pictures.ts` lists the files,
  `matchGraphics.ts` holds engine and pictures for as long as the app runs, `NativeMatchFx.ts` connects them to a match. `graphicsStatus()` (`loading`, `ready`, `incomplete`, `broken`, with a text) is shown in Settings and in the
  AR check, whose drawing test plays a crowded match. Below 42 frames per second for 4 s: `engine.plain`. Nothing on people without a name in a public place (the engine leaves them out).
- **HUD** (`src/screens/match/`): the layout of §7.6 from 568 × 320 dp upwards, inside the safe areas. FIRE is held; a second finger can use the other buttons meanwhile.
  While nothing covers the HUD, the system's edge gestures do not start under the thumbs (`NeonTagEdges`, ADR-0053). The weapon panel shows ammunition as cells and shows
  the weapon's picture (`WeaponPicture`). Results: the table stands beside the outcome from 705 dp on, below it on smaller phones, so that names of 16 letters fit.
- **Vibration:** the patterns of `audio/Haptics.ts` through `NeonTagHaptics.vibrate`.
- **Not built yet:** store setup (issues #79 to #90), update notice (#76).
- **Versions and releases** (Android, ADR-0042): version name `<line>.<version code>`, tag `v` + version name, both from the release workflow;
  `services.version` is the installed version (`null` on iOS), Settings shows it. iPhone (TestFlight, ADR-0047): short version `<line>`, build number =
  number of the workflow run; `docs/testflight.md`. Names of the release's files and the contract of
  `neontag-release.json`: `docs/release.md`.
