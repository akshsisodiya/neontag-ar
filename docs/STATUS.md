# Project status

_Last updated: 2027-01-02. Update this file at every milestone (see `CLAUDE.md` → Rules)._

## Where we are
The game is called **Light Ops** since 2026-12-29 (before: NeonTag AR; #100, ADR-0045).

**Phase 1 — core proof of concept (PWA)** is functionally complete (see ADR-0009 for how it was built).
All five modules are written, unit-tested and checked in a browser; integration is done (all four
end-to-end specs pass repeatedly, Docker image verified, README and `render.yaml` written). The code is on
GitHub: https://github.com/akshsisodiya/neontag-ar (`main`). The review + fix pass is done (22 confirmed
findings fixed or partly fixed, plus the shot-rate fix); it is on `main` (pull request #1, merged 2026-12-19).

| Module | State | Evidence |
|---|---|---|
| Vision — `client/src/ar` | Done | 148 unit tests; fake-camera checks: two people tracked with stable ids, outfit identity correct, zoom/crop aligned, worker + main-thread fallback |
| Effects + audio — `client/src/fx`, `client/src/audio` | Done | 109 unit tests; 37 screenshot checks; ~1.9 ms/frame of JS under heavy particle load |
| Server — `server`, `shared/rules.ts` | Done | 201 unit + in-process integration tests; HTTP and HTTPS (LAN) modes smoke-tested |
| Gameplay — `client/src/game`, Game/Calibrate screens | Done | 48 unit tests; practice, online and outfit-scan flows checked in the browser |
| App shell — `main.ts`, `net`, `state`, `ui` | Done | 54 unit tests; two-browser create/join/settings/ready/kick/resume/start/end/results flow passed on the production build |
| Integration — E2E, Docker, README | Done | E2E: multiplayer, identity (3 players), practice, PWA — 4/4 passed in three full runs (last two on 2026-12-18 after the restart: 34.5 s, 34.0 s); Docker image built and smoke-tested (non-root, health check, vision works from the container); README, `render.yaml`, screenshots in `docs/screenshots/`; SPEC updated. Log: `docs/process/reports/integration.md` |
| Review + fix pass | Done | 4 areas (server/security, vision, gameplay/app flow, mobile/PWA/effects): 22 findings, all confirmed by adversarial verifiers; all fixed (SRV-1 and SRV-5 only partly: their per-IP halves need the real client IP). GAME-3 (rifle shots dropped under jitter) fixed with a shot token bucket and reviewed adversarially. ADRs 0017–0019, 0021–0024. Script: `docs/process/briefs/review.workflow.js` |

Checked 2026-12-18 after the review + fix pass: typecheck clean, 43 test files / 613 unit tests passing,
production build OK, E2E 4/4 (35.8 s).

## Next steps (in order)
The tasks themselves are GitHub issues #2–#44 (ADR-0016); this is only the outline.
1. Done 2026-12-19: pull request #1 merged into `main` (#2); unblocked issues moved to `ready`.
2. Phase 1 hardening left over from the review: kick ban across reloads #6 (#3, #5 and #22 are built, ADR-0046).
3. Deployment: Render free plan (ADR-0026, `render.yaml`); the owner connects the repository once (#18, #20 —
   Render runbook in `docs/deployment.md`). Then CI (#17). `deploy/oci/` stays as a tested Oracle alternative.
4. Phase 2: accounts, friends and direct invites — `docs/design/accounts-friends-invites.md`, ADR-0013
   (**blocked on D5–D8**).
5. Real-device playtest on Android and iPhone; tune detection / identity thresholds from the findings.

## Open decisions (product owner)
| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Code repository | **Decided: `akshsisodiya/neontag-ar`** (GitHub, public) | Done — pushed 2026-12-18 (`sisodiyaaksh/neontag-ar`, recorded earlier, was a typo) |
| D2 ([#14](https://github.com/akshsisodiya/neontag-ar/issues/14)) | Hosting | **Decided 2026-12-19: Render, free plan** (ADR-0026; replaces Oracle Cloud, ADR-0025, which had no free capacity) | Runbook in `docs/deployment.md` → Render |
| D3 ([#15](https://github.com/akshsisodiya/neontag-ar/issues/15)) | Region | **Decided: Singapore** (closest Render region to India; ADR-0026) | Cannot change without recreating the service |
| D4 ([#16](https://github.com/akshsisodiya/neontag-ar/issues/16)) | Domain | **Decided: `https://<name>.onrender.com`** (ADR-0026) | The installed PWA is tied to it; a custom domain later means reinstalling |
| D5 ([#28](https://github.com/akshsisodiya/neontag-ar/issues/28)) | Sign-in | Automatic guest accounts (+ optional Google/email later) · sign-in required | Guest accounts |
| D6 ([#29](https://github.com/akshsisodiya/neontag-ar/issues/29)) | Database | PostgreSQL on the game VM · Oracle-managed MySQL HeatWave Always Free | PostgreSQL on the VM |
| D7 ([#30](https://github.com/akshsisodiya/neontag-ar/issues/30)) | Push notifications for invites when the app is closed | Now · later | Now |
| D8 ([#31](https://github.com/akshsisodiya/neontag-ar/issues/31)) | Profile data | Name/colour/friend code · plus match history and stats | — |
| D9 ([#100](https://github.com/akshsisodiya/neontag-ar/issues/100)) | Name | **Decided 2026-12-29: Light Ops**, app ID `com.lightops.app` (ADR-0045). Open: a trade mark check. There was only a web search (for example Nerf "Laser Ops"), no legal check | Have it checked before the store release |

## Handoff (2026-12-20): where to continue
The owner handed the project to another developer. Everything is on `main` up to pull request #60, plus this
handoff's docs.
- **Live:** Render free plan, Singapore (ADR-0026), auto-deploys from `main`.
- **#110 players are found and named: step 1 built (2027-01-01, ADR-0060), branch `claude/issue-110-recognition`, web and native.** A new room's *Place* is **Normal** (private): the best fitting person gets the name without a question,
  "Anna?" is a guess that can be hit, FIRE always shoots, WHO? and NOT beside the crosshair correct names, a lost person stays for 1 s, a scan older than 12 hours is asked about.
  - Simulated only: the opponent is named 62 % (good light) and 37 % (harsh light) of the time in view with four strangers, before 19 and 5 %; with the detection rates of crowds 50 and 35 %. The price: some stranger has the name
    during a third to a half of the match. **The goal of 90 % is not reached**: in a quarter of the time the detector does not find the person.
  - **Owner:** play part 3 of `docs/phone-test.md` with the report for testers on, and write into #110. Answer the decisions in `docs/design/recognition.md` (1, 2 and 5 are built as recommended).
  - **Step 2, the person detector (#114, ADR-0062), branch `claude/issue-110-detector`: web and native built.** Committed web code on moving real photos: found or held 86 instead of 66 % of the time at 2-8 m, never found 5 instead of 26 %; more than 4 people 58 instead of 22 %.
    Simulated: owner's case named 84 / 54 % in good / bad light (before 66 / 47 %), two alone 98 / 80 % (79 / 71 %), four players 78 / 43 % (65 / 36 %), with three strangers 64 / 34 % (49 / 27 %).
    The faults of the review are fixed (ADR-0062, "Third check"): two bodies on a near person in upright pictures, bodies at old places, a detector that hangs the web worker again and again. Open: the first Gradle and Xcode build of the
    native part (CI), milliseconds, heat and memory (211 instead of 82 MB for MediaPipe in the web app) on real phones (`docs/phone-test.md`, part 3, point 11), and the owner's word on the licence evidence for the model file (ADR-0062, "Open").
  - **Next:** step 2 on real phones, and the rest of step 3 ("Point at each other", "Crowded place"). Not built.
  - **Step 3a-3c, the part under the screens (#112, ADR-0061), branch `claude/issue-110-outfit`:** new outfit description, optional field in the protocol, tracker and naming rules on one scale for old and new, `ScanGuide`, `LookAlikeFinder`.
    Web screens built: guided scan (front, side, back, side; finish early after the front), colours and age of the scan, "Scan again", look-alike note. Open: time per comparison on a phone; Swift and Kotlin parts were not compiled.
    Measured with the committed code (ADR-0061): people from behind are recognised in 87 % of real photos (before 63 %). Simulated: with four strangers named 69 / 47 % of the time in view in good / bad light (step 1: 62 / 37 %), a stranger has the name
    26 / 29 % of the match (39 / 49 %). The goal of 90 % is still not reached. Two players alone: 77 / 64 % (76 / 63 %),
    with a lower limit for the only opponent while nobody else is around.
    To try with people: is the instruction readable and the sound loud enough from 3 m, and do real side views pass?
  - **Not proven:** nothing of this has been on a phone.
- **#57 UI refresh: merged (2026-12-23).** The owner picked direction **A · Graphite** and approved
  building it. The whole app now uses it (ADR-0035): Home, Lobby, Results, sheets, banners, rotate prompt, in-match
  HUD, outfit scan, every canvas effect, the app icons and theme colour; Inter / Inter Tight are bundled and
  precached. Branch `claude/issue-57-ui-refresh`; E2E screenshots in `docs/screenshots/` are regenerated.
  The owner saw it on a phone and likes it; measurements on real phones stay with #8 / #20.
- **#79 match in the native app: built (2026-12-29), waits for GitHub's builds and real phones.** All on `claude/issue-79-match`, together with the server limits (#5) and TestFlight (#89). The app plays
  practice and full matches in the same rooms as the web app, also in a public place.
  - Drawing library react-native-skia (ADR-0048). **Go or no-go:** the *Android* and *iOS* jobs of the pull request. The APK grew from 88.7 to 113.1 MB, plus 0.7 MB of sounds. On phones: AR check →
    *Drawing test*, note the numbers.
  - The match runs in `MatchEngine`, without a browser; `GameController` is the browser shell (ADR-0049). HUD, one view for all fingers (ADR-0051), online match and sounds (ADR-0052).
  - Look (2026-12-30, after the owner's test): all screens and the HUD follow the web app (ADR-0054), checked with `npm run preview:shots`.
  - Motion sensor (`NeonTagMotion`; iPhone without compass). The app asks before it shares movement (ADR-0050). Nothing is sent without a yes.
  - Tested: a match of the app's own code against a second phone through the real server in a public place, with pretended camera, sensors and drawing.
  - Edge gestures of the system do not start under the thumbs while playing (`NeonTagEdges`, ADR-0053).
  - The owner found the look not good enough (2026-12-30). Done: the web app's fonts, icons, buttons and cards, and `npm run preview:shots`, which makes pictures of every screen (ADR-0054). Guns,
    muzzle flash, impacts, particles, shields, drones, crystal and shake: the web's `FxEngine` runs in the app on Skia (ADR-0055); its calls were counted in the web build, its speed on a phone is open.
  - Lobby stage: built (ADR-0057), with every host setting, characters, QR code, sheets and the last results. All looked at as pictures from the preview; the stage, teams, settings, player and character sheets also on a slow Android emulator.
  - Review of all pictures (2026-12-30, ADR-0058): the HUD waits for the gun, bolts can be seen, names are not behind the clock (web too), the lobby opens with its picture, less memory.
  - **Shooting on Android was seen on the emulator only with help** (2026-12-30): gun, drones, hits and a drone breaking apart as built; muzzle flash and bolts with the clock of the effects slowed by a test patch; a whole
    match with a fixed body pose instead of person detection. Details: `docs/design/native-app.md` → what was checked. Speed, person detection, sound and vibration are open: ask the owner for a screen recording of the first match.
  - **Not proven:** this version has not run on a phone (an earlier test build has, on the owner's Android phone). **Owner:** go through the short list in `docs/phone-test.md` with two phones, write the answers into #80.
- **#100 new name Light Ops: built (2026-12-29), waits for the owner's approval.** Every text players see, the app ID `com.lightops.app` on both
  platforms, and `lightops-<version>.apk`. Internal names stay (ADR-0045). For Android it is a new app: the next release tells people with v1.0.1 to
  install Light Ops, then remove the old app. Installed web apps go on at the same address with their data. To check on phones: v1.0.1 and Light Ops
  side by side; whether the name under the icon of an installed web app changes. The invite links and the server address still say neontag.
- **#3, #5, #22 server limits and restart notice: built (2026-12-29), ADR-0046.** The server knows the player's address behind Render or Caddy, limits connections, new
  rooms and wrong codes per address (generously, for mobile operators), and players read that the server is updating instead of "you were away too long".
  **After the deploy:** `npm run check:client-address -- https://neontag-ar.onrender.com` has to say "Good" (`docs/deployment.md` → "Client addresses behind a proxy").
- **#89 iPhone app to TestFlight: built (2026-12-29), waits for the owner's key.** Workflow *TestFlight*, started by hand; steps for the owner in
  `docs/testflight.md`; ADR-0047. Pages `/privacy/` and `/support/`. The app can play full matches (#79). Try one on an iPhone (#80) before inviting external testers.
  **Not proven:** signing and upload have never run. The Release archive for iPhones is built for the first time by the pull request.
  Still open in #89: Play internal testing, screenshots, app size, update notice in store builds.
- **#91 who is a player: built for a beta (2026-12-24), ADR-0044.** The owner decided not to wait for Test A. Room setting *Place*: in a public place a name needs the
  movement of that player's phone or WHO?. Since #110 (ADR-0060) it is no longer the default. Web app, native app and server.
  **Nothing is proven on real phones**: the limits come from simulations, a two-phone try of the test page looked good by eye only. What beta players should know and report:
  README → "Beta: playing in a public place". To make it the default again: `DEFAULT_SETTINGS.place`.
  **Owner:** collect the reports. Open: may a name confirmed by tap survive a close crossing when the two wear clearly different outfits?
  The test page (#94, `docs/motion-test.md`, ADR-0043) stays during the beta for tuning.
- **#75 APK in GitHub releases: merged (2026-12-23, pull request #92); v1.0.1 was published on 2026-12-24 (#93).** Every feature on `main` publishes a signed
  APK (ADR-0042, `docs/release.md`). Not tried yet: updating the app on a phone from one release to the next.
- **#67 base of the native Android and iOS app: merged (2026-12-23, pull request #78).** React Native app in `mobile/` (ADR-0040, ADR-0041,
  `docs/design/native-app.md`, setup in `mobile/README.md`). It creates and joins rooms and has lobby, outfit scan, AR check and settings; the match
  came with #79. Android builds and was seen running on a slow emulator; pose detection has not run on any phone. The
  *Mobile* workflow is green on GitHub, including the first Xcode build (simulator). The rest of the native work is issues #79 to #90 (#79 match
  screen, #90 `Podfile.lock`).
- **#4 rejoin after a relaunch: merged (2026-12-23).** An installed app that was closed or killed takes its slot
  back within 60 s; a second window leaves a playing one alone (ADR-0039). Branch `claude/issue-4-resume-session`. To check on
  phones: swipe the installed app away during a match and open it again (Android and iPhone).
- **#74 lobby as a stage: built in the web app (2026-12-30, ADR-0056), branch `claude/issue-74-lobby-stage`.** All players stand together as characters, you in front; grey until scanned,
  thumbs up when ready; everything on one screen, also with 8 players at 568×320. New optional number `look` in the protocol: deploy order does not matter. The native app has the same
  stage (ADR-0057). Not proven: real phones (text over the arena in sunlight, loading on a slow network, screen readers).
- **New owner requests (2026-12-23):** #73 logo (needs the owner's pick of a direction first), #76 update notice in
  the native app (P1; the version contract is in `docs/release.md`).
- **#68 polish of the game assets: merged (2026-12-23).** Rail Lance stock, Nova Cannon turbine, muzzle
  bursts, reloads, reward notices, bonus tag, shield frame and drone outline (ADR-0037, note of 2026-12-23). Branch
  `claude/issue-68-asset-polish`. Needs a look on a real phone, frame rate included.
- **#70 upright outfit scan: merged (2026-12-23).** The scan works with the phone upright or sideways
  (ADR-0038); other screens stay landscape-only. To check on Android: the installed app turns upright on the scan screen.
- **#66 game asset graphics: merged (2026-12-23).** Guns, drones, bonus crystal, shields, shots, impacts and
  the kill effect are rendered sprites (ADR-0037). Branch `claude/issue-66-game-assets`, on top of the #57 branch.
- **Next, in the owner's order:**
  - #57 UI refresh;
  - #58 decided and closed (2026-12-22): React Native (ADR-0040);
  - #59 native iOS / Android apps: the base (#67) is merged, the rest are issues #79 to #90.
- **Waiting for the owner:**
  - TestFlight (#89): key at Apple, four secrets on GitHub, start the workflow (`docs/testflight.md`, about 20 minutes once);
  - MediaPipe sends usage statistics to Google on every platform (ADR-0047). The privacy page says so. Google asks app makers to get consent where the law
    needs it: decide whether to ask players, best with legal advice, before external testers or a store release;
  - browsers without a permission question for the motion sensors send movement in a public place (no longer the default) without asking (ADR-0047; the privacy page says so): decide
    whether the web app should ask itself or get a switch;
  - a contact that is not a public GitHub issue, for privacy questions and as the feedback address in App Store Connect;
  - approval of the new name's change (#100), and whether to have the name checked (D9);
  - Test A with real phones (#94, `docs/motion-test.md`), then the decision on #91;
  - #56's 13 balance questions (defaults are implemented);
  - real-phone checks #8 and #20: iPhone black borders (ADR-0030), drone field of view (ADR-0031), rotate prompt
    and Android lock (ADR-0033), install sheet and update prompt.
- **Other ready backlog** (`ready` label): #17 CI,
  and the rest.
- **Process used in this project:** every task is an issue → branch → pull request with `Closes #n` → the owner
  merges (ADR-0016). Larger tasks ran as multi-agent workflows: implement → independent reviewers → repair →
  final check. The reusable review script is `docs/process/briefs/review.workflow.js`.

## Known issues and limitations
- Names (#110, ADR-0060), from simulated matches: strangers often carry a name while the player is out of the picture, and a shot at them hits that player; with 4 players another player's name is shown 8 to 27 % of the time; players
  dressed alike cannot be told apart; in a public place a passer-by dressed like a player can be shot as that player, without a name being shown.
- Movement test page (#94, ADR-0043), never used on a real phone:
  - only phones can show whether hands follow phones, how good compasses are, the direction iPhones report in landscape, detections per second on a
    cheap phone, delays of sensors and cameras, and whether saving, sharing and keeping the screen on work on an iPhone;
  - in test pictures with several people side by side the detector missed some or all of them when they were small, and with the limit at 8 it found only 3 or 4 of 6
    large ones at once. Watch this at 5-10 m;
  - with made-up recordings of perfectly following hands the first row, which counts front and side views, reaches only 33 to 55 % (the noise is guessed): a STOP there alone is not the end;
  - a restart of the server ends a running test; the recording on the filming phone goes on.
- Native app (#67, ADR-0040, ADR-0041): the owner tried an earlier build on one Android phone (2026-12-30) and found the look not good enough; the version with guns and the lobby stage has not run on a phone:
  - camera, detection speed, GPU use and the fit of picture and skeleton are unproven; iOS compiles in CI but has run on no iPhone;
  - on a very slow emulator a white screen and a Home screen that ignored taps were seen and not explained (`docs/design/native-app.md`);
  - no heartbeat sound at low health; the outfit scan is landscape only; invite links open the web app;
  - needs Android 9 or iOS 15.1. React Native's Android libraries come from `repo.reactnative.dev`, which cloud sessions block by default.
- Game assets (#66, ADR-0037), not yet seen on a real phone: check frame rate in a busy fight (drawing costs up to about
  1.6 times as much as before with everything on screen, measured on a software canvas) and memory on older iPhones.
  On 568×320 the rifle, rail and Nova sit partly behind the RELOAD button. When sprites fail to load, a plain barrel stands in (ADR-0058).
- Graphite UI (#57, ADR-0035): mockup details that need new data are not built (distance to the target and the
  shield amount by the crosshair / nameplate, the team-place line in the vitals panel, the colour name on the scan result). HUD panels have no backdrop blur over the camera (cost). The
  HUD now stacks SCOPE and RELOAD beside FIRE and puts SWITCH next to the weapon panel; the outfit-scan panel on
  landscape phones sits bottom-left (was bottom-right, ADR-0033). A nameplate of a person whose head is at the very
  top of the picture can sit under the timer pill (as before the refresh).
- Bonus targets (#56, ADR-0034), protocol v2 (v1 clients still play without bonuses):
  - Each player gets their own bonus crystal during a match (phones share no room map). Shooting it gives
    +25 points and one reward: Nova Cannon (charges, ~15 s), a shield (50 % of max HP for 10 s), or a heal.
  - With bonuses on, the kill limit becomes a score limit (killLimit × 100). Practice drops only the weapon
    and the shield.
  - The engineering defaults for 11 open owner questions are listed on #56. Not yet played on real phones.
- Landscape-only (#52, ADR-0033): Android locks (manifest; fullscreen + lock in a tab); iPhone shows a
  turn-sideways prompt (no lock API), with a hint to turn off Portrait Orientation Lock. Not yet verified on real
  devices. Match length is picked up front in the lobby (#53), on small phones in the settings sheet.
- New on 2026-12-19 (#45–#47, #49, #50; ADRs 0027–0031), not yet verified on a real phone:
  - iPhone "Add to Home Screen" sheet (ADR-0029). Browser detection reads the user agent, so a new in-app
    browser can be misclassified. The steps follow current Safari, which hides Share behind "•••".
  - AR data downloads at first load (ADR-0027). In an iPhone browser tab it waits for a Download tap, by owner
    decision, because the Home Screen app has its own storage. The backup runtime (~15 MB) is not downloaded
    ahead.
  - Update prompt (ADR-0028). Pages load from the app's saved copy, and a new version applies only when the
    player taps Update. The first deploy of this rule is still served by the old worker once.
  - Fresh `<video>` per camera stream against the iPhone Safari black-border bug (ADR-0030). The paint
    defect cannot be reproduced in Chromium, so this needs an iPhone check.
  - Practice drones (ADR-0031). The camera's field of view (69° iPhone, 68° elsewhere) and the 50 ms
    sensor-to-camera delay are estimates, to be tuned on devices with `?fov=`.
- Hosting on Render's free plan: the server sleeps after 15 minutes without visitors and takes about 30–60 s
  to wake; every sleep, deploy or restart ends running matches (ADR-0026). `plan: starter` keeps it awake.
- Not yet tested on real phones (only headless Chromium with software rendering). Unverified: iOS Safari
  (incl. the main-thread fallback on Safari 16), wake lock, vibration, safe areas, the camera track ending in
  the background, the real Android install prompt, phone GPU speed; also the review fixes for background
  audio suspension, the back gesture in an installed WebAPK and the 320-px layouts.
- Rooms live in server memory: one server instance only; a restart or deploy ends all matches.
- Fixed by #57 (ADR-0035): the app fonts (Inter / Inter Tight) are now bundled and precached.
- Fixed during integration: the gun is smaller in landscape and mirrors to the left in left-handed mode
  (ADR-0014); the service-worker cache version is stamped on every build (ADR-0015); the lobby's "scan
  needed" warning appears from 2 players on (ADR-0036).
- Identity (#61, ADR-0036), not yet verified in a real crowd or on real phones. In a crowd, a face seen before any of the
  shirt is "?". Somebody dressed like a player can still be labelled (with 3 opponents only slightly less often than
  before). Two players without scans: a stranger alone in view is taken for the opponent, and with a spectator always in
  view nobody is named.
- The damage vignette is tinted with the attacker's colour (deliberate, strong for big hits).
- Kill-feed rows can briefly cover a nameplate when a head is at the very top of the frame.
- On localhost the lobby QR / invite link points to localhost; use the server's Network URL on a LAN.
- Limits per address (ADR-0046) are not proven on the live server until the check above ran there. An attacker with many addresses can still fill MAX_ROOMS, somebody
  who floods from an operator's shared address blocks new rooms and joins for its other customers, and a kicked player can rejoin after a reload (#6).
- Fixed in the review + fix pass (2026-12-18): room-creation flood (lonely-room TTL, global create bucket,
  ADR-0017); snapshot amplification (ADR-0018); rifle shots dropped under jitter (token bucket, ADR-0019);
  Leave during a failed resume leaving Home stuck; reconnect backoff not reset after pong timeouts; kick ban
  per connection; LAN certificate re-issued on IPv6 rotation; back button closing the PWA (ADR-0021); stale
  model/WASM cache and missing chunk precache (ADR-0022); vision hangs / crash loops / tracking after
  rotation / duplicate poses in the outfit scan / full-frame read-back (ADR-0023); hit marks on the wrong
  body side for mirrored shooters (ADR-0024); FIRE off-screen at 320 px; sounds in the background; Results
  double-tap error; missing code prefill after an expired session.
- Behaviour changes to know: a host alone in a lobby who is offline for more than 30 s loses the room; a
  second ready/name/signature change within 1 s reaches the others up to about 1.1 s later; the first release
  with ADR-0022 makes every player re-download the pose model + WASM once.
- Rifle shots can still be dropped silently when the one-way delay varies by more than about 190 ms within a
  continuous spray (e.g. a TCP retransmit on cellular); `SHOT_BURST` can be raised (ADR-0019).
- Contract deviations accepted during the build: ADR-0010.

## How to resume
- This repository (code + `docs/`) is the source of truth: https://github.com/akshsisodiya/neontag-ar,
  default branch `main`. A cloud session can attach it once GitHub is linked to that Claude account (done for
  the owner's account on 2026-12-18). Commit new work on a branch and push it. Agent scratch notes lived in
  an ephemeral sandbox and are not needed.
- What each module engineer built, verified and flagged: `docs/process/reports/`. The briefs they worked
  from: `docs/process/briefs/`.
