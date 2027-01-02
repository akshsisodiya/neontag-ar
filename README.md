# Light Ops

Multiplayer **augmented-reality laser tag in the phone browser**. Players point their phones at each other:
on-device pose detection finds people in the camera image, every opponent gets a **name and health bar
floating above their head**, and shots are drawn as laser tracers, impacts and scorch marks **on their body**.
Players join a match with a 4-character **room code** (or link / QR code). No app store: it is an installable
Progressive Web App (PWA). This is the first proof of concept.

Until 2026-12-29 the game was called NeonTag AR. The repository, the server address and internal names still say so
([why](docs/decisions/0045-light-ops-name.md)).

<p>
  <img src="docs/screenshots/game-host-aim.png" width="400" alt="Aiming at an opponent: nameplate and health bar above the head, crosshair locked">
  <img src="docs/screenshots/game-host-hit.png" width="400" alt="Hit: impact on the body, damage number, health bar drops">
  <img src="docs/screenshots/game-host-kill.png" width="400" alt="Elimination: de-rez particle burst">
  <img src="docs/screenshots/game-guest-hurt.png" width="400" alt="The opponent's phone: hit notice and damage vignette">
</p>

## Contents
- [Features](#features)
- [Testing on phones](#testing-on-phones) (start here)
- [How to play](#how-to-play)
- [Outfit scan and player identification](#outfit-scan-and-player-identification)
- [Development](#development)
- [Architecture](#architecture)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Browser support](#browser-support)
- [Native app](#native-app)
- [Project documentation](#project-documentation)

## Features
- **Rooms by code, link or QR**: create a room, share the 4-character code; deep links `/?room=ABCD`;
  automatic rejoin after a reload or a network drop (60 s grace).
- **Lobby**: everybody stands together on a stage as a character (pick one of ten): grey until the outfit is scanned,
  then with a top in that colour, thumbs up when ready. Code, QR code, share link; host controls for mode
  (free-for-all / teams), duration, place, kill limit, max health, respawn time and bonus targets; kick.
- **AR combat**: MediaPipe pose detection in a Web Worker (up to 4 people), smoothed tracking, nameplates
  with health bars, hit zones (head / torso / limbs), aim assist, three weapons (Volt Pistol, Pulse Rifle,
  Rail Lance) with ammo, reload, weapon switch and a scope that also improves long-range detection.
- **Effects** (Graphite look, ADR-0035: matte, no glow): thin tracers, muzzle burst and recoil on a pre-rendered
  first-person gun (ADR-0037), impact sparks, hit marks that stick to the body, damage numbers, kill "de-rez" bursts, damage vignette, screen
  shake, spawn shields; synthesized sound effects and vibration.
- **Bonus targets** (ADR-0034, lobby setting, on by default): each player privately gets a small gold crystal
  for 10 s (the first 20–35 s into the match, then every 30–45 s). Shooting it scores 25 points and gives a timed
  reward: the **Nova Cannon** (6 heavy shots in 15 s), a **shield** that absorbs 50 % of max health for 10 s, or
  **+40 % health**. With motion sensors it stays put in the room beside you (an edge arrow shows where); without
  them it sweeps across the screen through your crosshair. A person under the crosshair always wins over the crystal.
- **Server-authoritative rules**: damage, kills, respawns with spawn protection, friendly fire off in teams,
  shot-rate checks, bonus claims and rewards, kill feed, results with score, K/D, accuracy and headshots.
- **Outfit scan** to tell players apart, and from other people in the room, by their clothes.
- **Practice mode**: offline, every detected person becomes a training dummy, and three hovering **practice
  drones** give you targets even in an empty room. With the phone's motion sensors they stay put in the room as
  you turn (iPhone asks for "Motion & Orientation" access when you tap Practice); without them they fly around on
  the screen. Edge arrows point to drones outside the view, **⟳ RECENTER** brings them back in front of you.
- **PWA**: installable (Android "Install app"; on iPhone an illustrated "Add to Home Screen" sheet opens by
  itself in Safari, and tells in-app browsers to open Safari), works full screen. The app shell is cached by a
  service worker; the AR data (pose model + WASM runtime, ~21 MB) downloads right after the first load, with
  progress on the home screen, so the first game starts without waiting. A person detector (~5 MB) follows in the background; the game also runs without it. On iPhone this happens in the installed
  app, which has its own storage; in a Safari tab the data downloads at the first game or on tap. The model cache
  is replaced automatically when the MediaPipe runtime or a model changes. A new version shows **Update available** (never
  during a match); it applies when the player taps Update. The system back button / gesture asks before leaving a
  room instead of closing the app.
- **Landscape only** (except the outfit scan, which works best upright): the game (home, lobby, results, match) is played with the phone held
  sideways. Android locks the screen (the installed app always; in Chrome the game goes full screen and locks
  when you start something); on iPhone, and whenever the lock is not possible, a **"Turn your phone sideways"**
  screen covers the game while the phone is upright (with a hint to switch off Portrait Orientation Lock in
  Control Center). A running match survives a moment upright. Desktop browsers never show it.

## Testing on phones
Phones only give a web page the camera (and service workers / installation) over **trusted HTTPS**. Pick one:

### (a) Quickest: your laptop + a Cloudflare quick tunnel
Needs Node.js ≥ 20 and [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
(no Cloudflare account needed).
```bash
npm install            # also downloads the pose models (needs internet)
npm run build
npm start              # game server + built app on http://localhost:8787
# second terminal:
cloudflared tunnel --url http://localhost:8787
```
`cloudflared` prints a URL like `https://random-words.trycloudflare.com`: open it on every phone. The tunnel
gives a trusted certificate and passes WebSockets through. The URL changes every time you start the tunnel and
stops working when your laptop sleeps, so it is for test sessions, not for sharing install links.

### (b) Deploy to Render (free) or any Docker / Node host
- **Render**: push this repository to GitHub, then in Render choose **New → Blueprint** and pick the
  repository. [`render.yaml`](render.yaml) creates one Docker web service with a health check on
  `/healthz` and an `https://<name>.onrender.com` URL. Free instances sleep after ~15 minutes without
  traffic (the first visit then takes about a minute) and every restart ends running matches; set
  `plan: starter` in `render.yaml` to keep it awake.
- **Any Docker host** (behind an HTTPS reverse proxy such as Caddy, or a platform that terminates TLS):
  ```bash
  docker build -t neontag-ar .
  docker run -d --name neontag -p 8787:8787 --restart unless-stopped neontag-ar
  ```
  The image is multi-stage (build with all dependencies, run on `node:22-slim` with production dependencies
  only, as the non-root `node` user), listens on `$PORT` (default 8787) and has a `HEALTHCHECK` on
  `/healthz`.
- **Plain Node host**: `npm ci && npm run build && npm start` (`PORT`, `HOST` and `STATIC_DIR` environment
  variables are supported), with HTTPS in front.
- Run **exactly one instance**: rooms live in the server's memory. The WebSocket is at `/ws` on the same
  origin, so the proxy must allow WebSocket upgrades.

**The project's own server** runs on Render's free plan in Singapore at `https://<name>.onrender.com`
([ADR-0026](docs/decisions/0026-render-free-singapore.md)); set-up and day-to-day steps:
[docs/deployment.md → Render runbook](docs/deployment.md#render-runbook). A tested Oracle Cloud Always Free
alternative (Terraform, cloud-init, Caddy, deploy script) is in [`deploy/oci/`](deploy/oci) with its
[runbook](docs/deployment.md#runbook-oracle-cloud-alternative). Other options and costs are compared in
[ADR-0012](docs/decisions/0012-hosting-and-deployment.md).

### (c) Same Wi-Fi, no internet hosting: `npm run lan`
```bash
npm install
npm run lan            # builds, then serves HTTPS with a self-signed certificate
```
The server prints its network URL (`https://192.168.x.y:8787`) and a QR code. Every phone must accept the
certificate warning once (Android Chrome: *Advanced → Proceed*; iPhone Safari: *Show Details → visit this
website*). The camera then works, but with an untrusted certificate the **service worker and "install app"
do not**, so use (a) or (b) to test installation.

### Then, on every phone
1. Open the URL in **Chrome** (Android) or **Safari** (iPhone), **hold the phone sideways** and allow the camera
   when asked. iPhone: if the page stays upright, switch off *Portrait Orientation Lock* in Control Center.
2. Optional, recommended: install it. Android: tap **Install app** on the home screen of the game (or
   Chrome menu → *Install app*). iPhone: **Share → Add to Home Screen** (the game opens a sheet that shows
   how). Start it from the new icon: it runs full screen.
3. Enter a callsign. One player taps **Create room**; the others type the 4-character code and tap **Join**
   (or scan the QR code / open the shared link).
4. Everyone taps **Scan** in the lobby to scan their outfit (see below).
5. Players tap **Ready** (optional); the host taps **Start match** (needs at least 2 connected players).

<p>
  <img src="docs/screenshots/lobby-host.png" width="400" alt="Lobby as seen by the host: two players on the stage, room code, QR code, match length, start button">
  <img src="docs/screenshots/lobby-stage-8.png" width="400" alt="Lobby with eight players standing together as characters; labels say who is ready, offline or needs a scan">
  <img src="docs/screenshots/practice.png" width="400" alt="Practice mode: a training dummy with a nameplate">
  <img src="docs/screenshots/practice-drones.png" width="400" alt="Practice drones in an empty room: a headshot on DRONE 1">
  <img src="docs/screenshots/results.png" width="400" alt="Results: winner banner and standings">
  <img src="docs/screenshots/rotate-prompt.png" width="171" alt="Phone held upright: Turn your phone sideways">
</p>

## How to play
- After a 3-2-1 countdown the back camera opens. Point your phone at an opponent: their **nameplate and
  health bar** appear above their head; the crosshair turns red and shows **LOCKED · NAME** when they are
  under it (green on team-mates).
- **FIRE** shoots (hold it with the Pulse Rifle). **RELOAD**, **weapon switch** (Volt Pistol → Pulse Rifle →
  Rail Lance) and **scope** (zoom) are next to it. Headshots do the most damage; limbs the least.
- At 0 HP you are eliminated: the screen greys out and shows who got you and a respawn countdown. After the
  respawn you are protected by a shield for 3 seconds.
- **Bonus targets** (when the host left them on): a gold crystal appears for 10 s that only you can see — turn
  towards the gold arrow at the screen edge, or wait for it to sweep under your crosshair if the game runs without
  motion sensors, and shoot it. The crosshair turns gold (**◆ BONUS**). Rewards: the Nova Cannon (gold weapon panel
  with its charges), a shield (pearl overlay on your health bar, "◇ 10s") or a heal.
- **Score** = 100 per kill + 25 per bonus. With bonus targets on, the match ends when someone reaches the score
  limit (kill limit × 100, e.g. 1000 points) or when the time is up (or when the host ends it from the menu ☰);
  with them off, at the kill limit. The results rank everyone by score and show kills, deaths, accuracy,
  headshots and bonuses. The host can go back to the lobby for a rematch.
- **Practice** (on the home screen) needs no server room: every person the camera sees is a training dummy, and
  practice drones hover in the room (60 HP; the core is a critical hit). Destroyed drones come back
  somewhere else after 3 seconds, a little faster each time. Bonus targets come faster in practice (the first
  after 6 s); they give the Nova Cannon, and once a preview of the match shield.
- Menu ☰: sound, vibration, left-handed layout (mirrors the controls and the gun), skeleton overlay, leave.
- Desktop keys (for testing): Space / Enter fire, R reload, Q switch weapon, E or Z scope, X the WHO? / NOT button, Esc menu.

<p>
  <img src="docs/screenshots/game-guest-dead.png" width="400" alt="Eliminated: respawn countdown">
  <img src="docs/screenshots/game-host-identity.png" width="400" alt="Landscape view with two players identified by their outfits">
</p>

## Outfit scan and player identification
The camera sees *people*, not *players*: the game has to decide which detected person is which player.

- **Everyone should scan their outfit**, so that the game can tell players apart and leave other people in the room
  alone. Two players can play without a scan, but then anybody in the picture can get the opponent's name.
  A scan counts for 12 hours; then the lobby asks "Still wearing this?".
  Look at a player's shirt once; the name then stays on them when you aim at the face.
- **Scan** in the lobby opens the selfie camera (or the back camera, so a friend can scan you). Lean the phone somewhere 2 to 3 m away, so that
  you are in view down to the knees, and turn around once: **front, side, back, other side**. Large words say what to do, and a sound tells you
  when to turn again. In a hurry? **Finish now** works after the front, but four sides are better.
- The lobby shows the colours of your scan and how old it is. If two players **look alike**, it says so: put on a jacket **and scan again**.
  "Scan again" means that the scan was made with an older version. It still works, but a new one is better.
- The game keeps up to three colours for each of six parts of your clothes (chest, belly, waist, arms, thighs, shins) as numbers, no picture, and
  gives them to the phones in the room. During the match every phone reads the same from each person it sees and compares. So it also knows
  clothes with several colours, open jackets and people from behind. Every player's name goes to the person who fits best.
  Players with older versions are recognised by two colour histograms, as before. **"Anna?"** with a question mark is a guess: you can hit that person all the same.
- **No name?** Aim at the person and tap **WHO?** beside the crosshair. **Wrong name?** Tap **NOT ANNA**. With several opponents you choose
  from a list. The name then stays on that person until they are out of the picture, and the phone knows their clothes better for the rest of the match.
- A stranger can get a player's name, mostly while that player is out of the picture. Tap **NOT**: that person does not get it again while they stay in the picture.
- That is how a **Normal** room works (the default). A **Public place** is stricter, see below.

### Beta: playing in a public place
What beta players should know:
- The host chooses **Place** in the lobby. *Normal* (the default): names appear by clothes alone. *Public place*: many strangers are around; fewer wrong names, but more often no name.
- Hold the phone up and tilt it a little when the countdown asks for it. The game compares how people move with how the phones move. When it is sure, the name appears.
- Often it is not sure. Then aim at the person and tap **WHO?**. Wrong person? Tap **NOT ANNA**. **FIRE** always shoots.
- Nothing is drawn on a person without a name. A **ring** instead of the cross means: shots do not count. With a cross they count, because the clothes clearly match a player.
- After two people walk past each other very closely, a name may be gone.
- Your phone's movement (turn, tilt and compass direction, no pictures) goes through the server to the players in your room, only during a match in a public place. It is never stored. You can refuse on an
  iPhone; the others then name you with WHO?. Android phones do not ask: choose *Normal* if you do not want it.
- This is new and was not measured on real phones. Everyone should scan their outfit; without it the game can only guess.

<p>
  <img src="docs/screenshots/public-ask.png" width="400" alt="Public place: a person without a name under the crosshair">
</p>

Please report, with the phone model and how many people were in view:
- a name on somebody who does not play (did it come by itself, or after you tapped WHO?);
- a player who never gets a name, or loses it again and again;
- how often you needed WHO? and NOT, and whether you tapped them by mistake;
- *Confirm by tap* next to a player who allowed motion access;
- best with the report: *Settings → Report for testers* shows in a match why a person has a name or none. Tap **MISSED** when a player in front of you has no name, and share the report afterwards. It has numbers only;
- a slow or jerky picture, a hot phone, or a battery that empties fast.

**Tips**
- Wear clearly **different coloured tops** (red, blue, green, yellow, black, white...). Two dark-blue
  hoodies cannot be told apart.
- Scan in the **same light** you will play in; good, even light works best. Avoid strong coloured light.
- Bags, jackets or scarves that cover the top change what the game sees: scan again after changing clothes. With a scan of other clothes the game looks for the wrong person.
- Limits: identification is by colour only (no faces). Uniforms and very similar outfits, light that is very different from the scan, very dark scenes and people far
  away (use the scope) reduce accuracy. Bystanders can be mistaken for a player whose outfit looks similar.

## Development
Requirements: Node.js ≥ 20 (22 recommended); for the E2E fixtures python3 + Pillow + ffmpeg.
```bash
npm install            # postinstall downloads the MediaPipe pose models + copies the WASM runtime
npm run dev            # game server (port 8787, auto-restart) + Vite dev server (https://localhost:5173)
```
- `npm run dev` serves the client over HTTPS with a self-signed certificate so phones on the same Wi-Fi can
  open `https://<your-ip>:5173` (accept the warning). On the laptop only, `NO_HTTPS=1 npm run dev` serves
  plain `http://localhost:5173` (localhost counts as secure). `GAME_SERVER_PORT=8790 npm run dev` moves the
  game server; extra arguments go to Vite (`npm run dev -- --port 5200`).
- Dev-only harness pages: `/dev/vision.html` (camera → pose → tracking → identity), `/dev/fx.html` (every
  effect over a test photo), `/dev/game.html` (game screen with a simulated server).

| Command | What it does |
|---|---|
| `npm run dev` | Game server + Vite dev server with hot reload |
| `npm run build` | Client (`dist/client`, precompressed `.br`/`.gz`) + server bundle (`dist/server/index.mjs`) |
| `npm start` | Production server: serves `dist/client` and the game WebSocket on port 8787 (HTTP) |
| `npm run lan` | Build + HTTPS with a self-signed certificate for phones on the same Wi-Fi |
| `npm run typecheck` | TypeScript strict check of everything |
| `npm test` | Unit and server integration tests (vitest) |
| `npm run e2e:fixtures` | Generate the fake-camera videos for E2E tests (once) |
| `npm run e2e` | Build + Playwright end-to-end tests |

Server options: `node dist/server/index.mjs [--https] [--http] [--port n] [--host addr] [--static dir]
[--no-qr]`, or the environment variables `PORT` (8787), `HOST` (0.0.0.0), `STATIC_DIR` (`dist/client`),
`HTTPS=1`, `TLS_CERT` / `TLS_KEY` (your own certificate files), `NO_QR=1`.

## Architecture
```
 Phone (PWA, one per player)                                         Node.js game server (one instance)
┌────────────────────────────────────────────────────────────┐      ┌──────────────────────────────────┐
│ main.ts ─ router ─ Home / Lobby / Calibrate / Game / Results│      │ index.ts  HTTP(S) + /healthz     │
│                                                            │      │ static.ts dist/client, .br/.gz,  │
│ Camera ──frames──▶ VisionPipeline ──ImageBitmap──▶ Worker  │      │           cache + security hdrs  │
│ (getUserMedia)     (crop for scope)                │        │      │ app.ts    WebSocket /ws          │
│                                     MediaPipe PoseLandmarker│      │ RoomManager: codes, sessions,    │
│                                     + outfit descriptor    │      │   resume, rate limits            │
│                          ◀── poses (33 landmarks each) ────┘│      │ Room: lobby → countdown →        │
│ Tracker (One Euro smoothing, stable ids)                   │      │   playing → ended; damage, kills,│
│ IdentityResolver (outfit signatures → player ids)          │      │   respawns, shields, results     │
│ Viewport + BodyModel (screen hit shapes, body anchors)     │      │ validate.ts every message        │
│ MatchEngine: aim, WeaponState, kill feed; GameController   │      └──────────────▲───────────────────┘
│ FxEngine (Canvas 2D overlay) · Sfx (WebAudio) · Haptics    │                     │ JSON over WebSocket
│ Connection (reconnect, ping, clock offset) · RoomStore ────┼─────────────────────┘
└────────────────────────────────────────────────────────────┘
```
- **Hit detection on the shooter's phone, rules on the server**: the shooter's phone decides who is under
  the crosshair and where (zone + body-relative anchor) and sends a `shot` claim; the server checks the
  phase, fire rate, target state, teams and spawn protection, applies damage and broadcasts the result, which
  every phone draws on the right body.
- Effects attached to a body use body-relative anchors (origin between the shoulders, unit = shoulder
  width), so impacts stay on a moving person and appear on the target's body on other phones too.
- Contracts between modules: [`SPEC.md`](SPEC.md), [`shared/protocol.ts`](shared/protocol.ts),
  [`shared/constants.ts`](shared/constants.ts), [`client/src/types.ts`](client/src/types.ts).

### Protocol summary (WebSocket `/ws`, JSON, one message per frame, discriminator `t`)
| Client → server | Server → client |
|---|---|
| `create {v, name}` · `join {v, code, name}` · `resume {v, code, playerId, token}` · `leave` | `welcome {playerId, token, room}` (keep the token to resume) |
| `name` · `ready {ready, motion?}` · `team` · `signature {signature, swatch}` | `room {room}`: full snapshot after every structural change |
| host: `settings` · `start` · `end` · `lobby` · `kick` | `shot {shooterId, weapon, seq, at, hit, blocked}` for every accepted shot |
| `shot {seq, weapon, hit: {targetId, zone, anchor} \| null, bonus?}` (`bonus: id` claims a bonus target) | `respawn {playerId, health, protectedUntil, at}` |
| `ping {id, clientTime}` | `pong {id, clientTime, serverTime}` · `error {code, message}` · `left {reason}` |
| `motion {t0, s, compass, clockErr, screen}`: the phone's movement, public place only | v3 only: `motions {from: {id, ...batch}[]}`: the others' movement |
| | v2 only: `bonus_spawn {id, at, expiresAt}` (owner) · `bonus_end {id, reason}` (owner) · `bonus_claimed {playerId, id, reward, points, bonusPoints, at}` · `reward_end {playerId, kind, reason, at}` |

Protocol version 3 (`v` in `create` / `join` / `resume`); the server still accepts older clients (installed
apps that have not updated). Version 2 has no movement (ADR-0044); version 1 clients get no bonus targets or bonus messages, see a Nova shot as a Rail Lance shot, and
a room they create starts with bonus targets off (ADR-0034).

## Testing
```bash
npm run typecheck
npm test                 # vitest: rules, rooms, server + WebSocket integration, vision, effects, gameplay, app
npm run e2e:fixtures     # once: fake-camera videos (python3 + Pillow + ffmpeg)
npm run e2e              # production build + Playwright
```
- **Unit tests** are colocated `*.test.ts` files (node, no DOM); the server tests also start the real
  server on a random port and drive WebSocket clients.
- **End-to-end tests** (`e2e/*.spec.ts`) run the production build on the real server (port 8795) and launch
  one Chromium per player, each with its own fake camera video, in landscape phone viewports (the app is
  landscape-only, ADR-0033):
  - `multiplayer` — host and guest: create + join by code, lobby, start, countdown; the host's camera person
    is labelled as the guest; the host fires until the guest is eliminated; respawn; kill feeds; host ends
    the match; both see the right results. Bonus targets (server test hooks, never in production): the host
    claims the Nova Cannon and keeps it across a page reload, claims a shield that absorbs the guest's hit, the
    results show the score, and the host turns bonus targets off.
  - `lobby` — a full room on the lobby stage: characters, teams, one player's sheet, invite, the motion question.
  - `public-place` — a public place: nothing is drawn on a person without a name, FIRE shoots and names nobody, WHO? names Bob, then shots hit; the place changes
    between matches; motion access refused.
  - `identity` — three players: two guests scan black and red outfits through the real scan screen; the
    host's landscape camera shows both people and must label left = black guest, right = red guest.
  - `graphics` — a practice game with every sprite blocked: shooting, reloading and switching still work.
  - `practice` — dummy nameplate, hits reduce its health, elimination and respawn.
  - `practice-bonus` — practice bonus targets: claim → Nova Cannon panel (844×390 and 568×320), a second target
    claimed through its screen-mode sweep (no help from the test) → the shield preview, the weapon runs out.
  - `practice-drones` — practice drones in an empty room: on-screen fallback without sensors (hit, destroyed,
    respawn), simulated iPhone permission granted (the drones stay put while the phone turns, scope, a flip to the
    other landscape side), denied, a late grant from the in-game chip, and drones next to a real person.
  - `rotate` — the "Turn your phone sideways" screen on an upright Android phone and iPhone (not on desktop, not
    sideways), a lobby and a practice game that survive a moment upright, and the smallest landscape layout.
  - `pwa` — manifest and icons, service worker, sprites fetched only after the page has loaded, offline reload of the
    app with every sprite.
  - `pwa-update` — AR data downloaded on the first load (practice then starts offline), the update prompt
    after a simulated deploy (hidden in a game, shown after it, Update reloads once, a second tab follows), and
    the iPhone install sheet (Safari, dismissed, installed, in-app browser).
- **Fixtures**: `scripts/make-test-video.py` composites MediaPipe's public sample photo into
  landscape (1280×720, as a phone held sideways delivers) `e2e/fixtures/solo_landscape` (black shirt),
  `solo_red_landscape` and `duo_landscape` (both) `.png`/`.y4m`, and draws `empty_room` (nobody in it, for the
  practice drones); `solo_portrait` is upright (720×1280), for the outfit scan;
  the `.y4m` videos (~41 MB each) are generated, not committed.
- The tests read game state through `window.__neontag.debug()` (see SPEC §3) and save the screenshots used in
  this README to `docs/screenshots/`.

## Troubleshooting
| Problem | What to do |
|---|---|
| "Camera blocked" / no camera prompt | The page must be HTTPS (or `localhost`). Android Chrome: lock icon → *Permissions* → Camera → Allow. iPhone: *Settings → Safari → Camera → Allow* (or *aA* → *Website Settings*), then reload. Close other apps that use the camera. |
| iPhone specifics | Needs iOS 16.4 or newer. Install with *Share → Add to Home Screen*; iOS asks for the camera again in the installed app. iOS stops the camera when you switch apps; the game restarts it when you come back (tap **Retry** if it asks). Vibration is not supported on iOS. |
| Stuck on "Loading pose model" | The AR data (~21 MB: model + WASM) downloads once, right after the app first opens (progress on the home screen; **Retry** there if it failed); later starts use the cache. On a server, make sure `npm install` downloaded the models (`npm run assets` retries). |
| Low frame rate / hot phone | Home → settings → Model **Lite** (the default). Close other apps; keep the phone out of power-saving mode. |
| People not detected | More light, avoid backlight (windows behind people), keep the head, shoulders and hips in view. Far away: use the **scope**, which analyses only the zoomed area. |
| Wrong names on people | Everyone scans their outfit, in the playing light, wearing clearly different colours; rescan after changing clothes. |
| Others cannot join | Everyone must use the same server URL (not `localhost`); check the code; a room without connected players is deleted after 2 minutes. |
| Install / offline does not work | Service workers need a *trusted* certificate: use the Cloudflare tunnel or a deployed HTTPS URL, not `npm run lan`. |

## Browser support
| Platform | Support |
|---|---|
| Android: Chrome ≥ 100 (also Edge, Samsung Internet on Chromium ≥ 100) | Full: camera, worker detection, install, vibration |
| iPhone / iPad: Safari ≥ 16.4 (and browsers on iOS, which use Safari's engine) | Supported; no vibration; detection falls back to the main thread where workers lack canvas support |
| Desktop Chrome / Edge / Firefox / Safari | For development and testing (webcam + keyboard) |

The pose models, the person detector (EfficientDet-Lite0 from Google's MediaPipe model store) and the WASM runtime are self-hosted; the game needs no third-party services at runtime.
The person detector file carries no licence text of its own; MediaPipe collaborators state that MediaPipe's models are under Apache 2.0. Its notice ships with the apps and is at `/notices/person-detector.txt`
(source: [`client/public/notices/`](client/public/notices/person-detector.txt)).
Tested so far in headless Chromium with fake cameras only; real-device testing is pending (see
[`docs/STATUS.md`](docs/STATUS.md)).

## Native app

An Android and iOS app is being built in [`mobile/`](mobile/README.md) with React Native. It plays in the same rooms as the web app, and practice
without a room. It is a beta: no match has been played on real phones with it yet.
Android testers get the APK from the [releases](https://github.com/akshsisodiya/neontag-ar/releases) ([how they are made](docs/release.md)).
The iPhone app goes to TestFlight ([steps](docs/testflight.md)).
Light Ops is a separate app from the old app NeonTag AR (version 1.0.1): install Light Ops, then remove the old one.

## Project documentation
- [`docs/STATUS.md`](docs/STATUS.md) — current state, next steps, open decisions, known issues.
- [`docs/HISTORY.md`](docs/HISTORY.md) — what each working session did.
- [`docs/decisions/`](docs/decisions/) — architecture decision records.
- [`SPEC.md`](SPEC.md) — technical specification and module contracts.
- [`CLAUDE.md`](CLAUDE.md) — guide for AI coding sessions.
