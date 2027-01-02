# Architecture decision records (ADRs)

One file per significant decision, named `NNNN-short-title.md`. ADRs are never rewritten: when a decision
changes, add a new ADR and set the old one's status to "Superseded by ADR-XXXX". Proposed ADRs wait for the
product owner's decision (see the open-decisions table in `docs/STATUS.md` and the GitHub issues labelled
`decision`).

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-pwa-for-the-poc.md) | Deliver the proof of concept as a PWA | Accepted |
| [0002](0002-tech-stack.md) | TypeScript everywhere, no UI framework, Vite, Node + ws | Accepted |
| [0003](0003-on-device-pose-detection.md) | On-device pose detection with MediaPipe in a module worker | Accepted |
| [0004](0004-identity-by-outfit-colour.md) | Tell players apart by outfit colour signatures | Accepted |
| [0005](0005-hit-detection-and-authority.md) | Shooter's phone detects hits; server is authoritative for damage and rules | Accepted |
| [0006](0006-realtime-networking.md) | One authoritative WebSocket server with in-memory rooms | Accepted |
| [0007](0007-effects-and-audio.md) | Canvas 2D additive effects, synthesized audio | Accepted |
| [0008](0008-testing-strategy.md) | Unit tests + Playwright E2E with fake-camera videos | Accepted |
| [0009](0009-build-process.md) | Contracts first, parallel module engineers, resumable agents | Accepted |
| [0010](0010-accepted-contract-deviations.md) | Deviations from the original contracts accepted during the build | Accepted |
| [0011](0011-documentation-and-handoff.md) | Documentation and handoff process | Accepted |
| [0012](0012-hosting-and-deployment.md) | Hosting and deployment | Superseded by 0025 |
| [0013](0013-accounts-friends-invites.md) | Accounts, friends, direct invites and a database | Proposed |
| [0014](0014-first-person-gun-placement.md) | Gun scales with orientation, mirrors in left-handed mode | Accepted |
| [0015](0015-service-worker-versioning.md) | Service worker cache version stamped at build time | Accepted (model-cache part superseded by 0022, "no skipWaiting" by 0028) |
| [0016](0016-github-issues-work-tracking.md) | GitHub issues are the work tracker for every session and account | Accepted |
| [0017](0017-room-abuse-limits-without-client-ips.md) | Room abuse limits without client IPs: lonely-room TTL, global create bucket, per-connection kick ban | Accepted |
| [0018](0018-throttle-player-triggered-snapshots.md) | Throttle the room snapshots a single player can trigger | Accepted |
| [0019](0019-shot-rate-token-bucket.md) | Per-shooter token bucket for the shot rate limit | Accepted |
| [0021](0021-system-back-button-history-guard.md) | System back button handled in-app with one history guard entry | Accepted |
| [0022](0022-model-cache-versioned-by-content-and-full-precache.md) | Model/WASM cache named after a content hash; every built chunk precached | Accepted |
| [0023](0023-vision-pipeline-failure-recovery.md) | Vision pipeline: frame deadline, crash budget per time window, failures reported to the UI | Accepted |
| [0024](0024-body-anchors-on-the-wire-in-camera-frame-orientation.md) | Body anchors cross devices in camera-frame orientation | Accepted |
| [0025](0025-oci-always-free-mumbai-sslip.md) | Oracle Cloud Always Free in Mumbai, `https://<a-b-c-d>.sslip.io` of a reserved IP, image built on the VM, Caddy | Superseded by 0026 |
| [0026](0026-render-free-singapore.md) | Host on Render's free plan in Singapore, at an onrender.com address | Accepted |
| [0027](0027-ar-data-downloaded-on-first-load.md) | AR data (WASM + pose model) downloads on the first app load, page-driven through the service worker cache, with progress on Home | Accepted |
| [0028](0028-update-prompt-skip-waiting-on-request.md) | "Update available" prompt outside matches; the new worker activates (skipWaiting) when the player taps Update | Accepted |
| [0029](0029-iphone-add-to-home-screen-sheet.md) | iPhone / iPad "Add to Home Screen" sheet chosen by browser, re-shown after a few days | Accepted |
| [0030](0030-fresh-video-element-per-camera-stream.md) | A fresh `<video>` element for every camera stream (the camera element is not stable for the app's lifetime) | Accepted |
| [0031](0031-practice-drones-world-locked-with-device-orientation.md) | Practice drones: virtual dummies locked to the room with device orientation, moving on screen without it | Accepted |
| [0032](0032-boot-rescue-and-strict-precache.md) | Boot rescue for a broken release (inline script activates a waiting worker); install fails when the precache is incomplete | Accepted |
| [0033](0033-landscape-only-app-with-rotate-prompt.md) | Landscape-only app: manifest + fullscreen lock on Android, "Turn your phone sideways" prompt on phones elsewhere, no software rotation | Accepted |
| [0034](0034-bonus-targets-and-score.md) | Private server-scheduled bonus targets (Nova Cannon / shield / heal), score = 100 per kill + 25 per bonus with a score limit, protocol 2 accepting v1 clients | Accepted |
| [0035](0035-graphite-ui-refresh.md) | Graphite UI refresh: tactical minimal look, one teal accent, bundled Inter / Inter Tight fonts, matte canvas effects (no additive blending), no blur over the camera | Accepted |
| [0036](0036-identity-needs-outfit-evidence.md) | A name is a lock between one player and one person, made on outfit evidence and kept while only the face shows (refines 0004) | Accepted |
| [0037](0037-rendered-game-assets.md) | Guns, drones, crystal and effects are sprites rendered offline from scripted Blender models, drawn by the Canvas 2D engine and never required for play | Accepted |
| [0038](0038-outfit-scan-works-upright.md) | The outfit scan works with the phone upright or sideways; every other screen stays landscape-only (refines 0033) | Accepted |
| [0039](0039-resume-after-relaunch.md) | A relaunched app takes its slot back; one window per slot | Accepted |
| [0040](0040-react-native-for-the-native-apps.md) | React Native for the Android and iOS apps, one project in `mobile/` | Accepted |
| [0041](0041-own-vision-module-and-logic-reuse.md) | Own native vision module (CameraX / AVFoundation + MediaPipe) behind the web app's contract; game logic imported, not copied | Accepted |
| [0042](0042-apk-releases-from-main.md) | Every feature on `main` becomes a signed APK in a GitHub release: version from the tags, key only in the signing job, published after the web deploy | Accepted |
| [0043](0043-hidden-movement-test-page.md) | Hidden movement test page on the live server: separate build, own relay without storage, removed after the decision in #91 | Accepted (temporary) |
| [0044](0044-names-in-a-public-place.md) | In a public place a name needs the phone's movement or a tap | Accepted (beta) |
| [0045](0045-light-ops-name.md) | The game is called Light Ops, app ID `com.lightops.app`; internal names keep `neontag` | Accepted |
| [0046](0046-client-address-limits-and-restart-notice.md) | Client address behind a proxy, generous limits per address, close code 1012 for restarts | Accepted |
| [0047](0047-testflight-builds-by-hand.md) | TestFlight builds started by hand, built unsigned and signed in Apple's cloud in a separate job; iPhone only; privacy and support pages | Accepted; signing not proven yet |
| [0048](0048-drawing-with-react-native-skia.md) | Match graphics of the native app are drawn with react-native-skia, one picture per frame, without React | Accepted if both GitHub builds pass; speed not measured |
| [0049](0049-one-match-engine-for-web-and-native.md) | One match engine for the web page and the native app | Accepted |
| [0050](0050-the-app-asks-before-it-shares-movement.md) | The native app asks by itself before it shares movement | Accepted (when players without an answer are asked: changed by 0052) |
| [0051](0051-match-screen-of-the-app.md) | The match screen of the native app: simple drawing, HUD, touch, practice | Accepted (drawing: replaced by 0055) |
| [0052](0052-online-match-and-sound-in-the-app.md) | Online match in the native app; sounds as files from the web app's recipes | Accepted |
| [0053](0053-edge-gestures-while-playing.md) | The app holds back the system's edge gestures while playing | Accepted |
| [0054](0054-fonts-icons-and-preview-of-the-native-app.md) | The native app has the web app's fonts and icons, and its screens can be looked at without a phone | Accepted |
| [0055](0055-the-web-effects-run-in-the-native-app.md) | The web app's effects engine draws the match in the native app too | Accepted; speed on phones not measured |
| [0056](0056-squad-stage-lobby-and-characters.md) | The lobby is a stage; every player has a character | Accepted |
| [0057](0057-native-lobby-stage-on-skia.md) | The native lobby draws the stage on Skia, with views over it | Accepted; not yet on a phone |
| [0058](0058-the-match-waits-for-its-pictures.md) | The match waits for its pictures, names stay clear of the HUD, the lobby is painted ahead | Accepted; not yet on a phone |
| [0060](0060-best-fit-names.md) | Best fit: a player in view has a name and can be hit; FIRE always shoots, WHO? and NOT | Accepted; not yet on a phone |
| [0061](0061-outfit-by-body-area.md) | Outfits are described by body area with up to three colours, beside the old numbers | Accepted; not yet on a phone |
| [0062](0062-person-detector.md) | A person detector finds people whom the pose model misses | Accepted; built for the web and the native apps, not yet on a phone |

## Template
```markdown
# ADR-NNNN: Title
- Status: Proposed | Accepted | Superseded by ADR-XXXX
- Date: YYYY-MM-DD
- Decided by: product owner | engineering

## Context
What forces are at play; what problem needs a decision.

## Decision
What we do.

## Alternatives considered
Each option and why it was not chosen.

## Consequences
What becomes easier or harder; follow-up work; risks.
```
