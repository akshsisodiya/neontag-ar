# NeonTag AR — guide for Claude Code sessions

Multiplayer augmented-reality laser tag for phones, delivered as an installable PWA (proof of concept).
Phones run pose detection on the camera feed; every opponent gets a name + health bar above the head;
shots are animated on their bodies; players join a match with a 4-character room code (or link / QR).
One authoritative Node.js WebSocket server keeps rooms in memory.
Code: https://github.com/akshsisodiya/neontag-ar (default branch `main`; new work goes on a branch).

## Start here (every new session or account)
1. Read **`docs/STATUS.md`** — current state, open decisions, known limitations — and the newest entries of
   **`docs/HISTORY.md`** — what earlier sessions did and why.
2. **Pick your work from the GitHub issues** of `akshsisodiya/neontag-ar`: every task, bug, decision and
   owner action is an issue. Follow "Working from GitHub issues" below; if the owner named an issue, take it.
3. Before changing behaviour, read the relevant section of **`SPEC.md`** (module contracts) and the ADRs in
   **`docs/decisions/`** (why things are the way they are). Proposals for upcoming work: **`docs/design/`**.
   Product requirements: **`docs/REQUIREMENTS.md`**. Deployment: **`docs/deployment.md`**.
4. Set up and check the baseline:
   ```bash
   npm install            # postinstall downloads the pose models + copies the MediaPipe WASM (needs internet)
   npm run typecheck
   npm test
   npm run build
   ```
   End-to-end tests need the fake-camera videos once: `npm run e2e:fixtures` (python3 + Pillow + ffmpeg),
   then `npm run e2e`.

## Working from GitHub issues
All work is tracked as issues in https://github.com/akshsisodiya/neontag-ar/issues (ADR-0016), so a session
on any Claude account can continue it. The issue thread is the task's log: read it before starting, and
leave it in a state the next session can pick up from.

**Labels.** Kind: `task` (a session can do it), `bug`, `decision` (the owner chooses), `owner-action` (only
the owner can do it), `documentation`. Status: `ready`, `blocked` (see the issue's Dependencies),
`in-progress`. Priority: `P1` (next) → `P3` (later). Area: `area:server`, `area:vision`, `area:gameplay`,
`area:app`, `area:fx`, `area:pwa`, `area:deploy`, `area:accounts`, `area:testing`, `area:docs`. Milestones,
in order: Phase 1 — POC hardening → Deployment → Phase 2 — accounts, friends, invites.

**Picking an issue.** Take the issue the owner named; otherwise the open `ready` issue with the highest
priority, then the earliest milestone, then the lowest number. Skip `decision` and `owner-action` issues
(they wait for the owner) and anything `in-progress`, unless its last activity is more than 24 hours old: then
comment that you are taking it over. Check for an open pull request or branch for the issue first.

**Claim → work → finish.**
1. Claim: remove `ready`, add `in-progress`, and comment the date and your branch.
2. Branch from the latest `main`: `claude/issue-<number>-<short-slug>` (or the branch your session was given).
3. Comment on the issue at milestones: what is done, what is next. Found other work? Open a new issue
   (sections: Context / Task / Acceptance criteria / References / Dependencies; labels: kind + status +
   priority + area; a milestone) instead of folding it into this one.
4. Done: every acceptance criterion met, docs updated (see Rules), branch pushed, a pull request into `main`
   whose body starts with `Closes #<number>`, and its link commented on the issue. The owner merges.
5. Stopping before done: push the work in progress, comment where it stands and the next step, and swap
   `in-progress` back to `ready` (or to `blocked`, saying why).
6. Decisions: when the owner has answered a `decision` issue, record the answer (a new ADR or an ADR status
   change + `docs/STATUS.md`) in a pull request that closes the issue, then move the issues it blocked from
   `blocked` to `ready`.

Issues are public: no personal data, secrets or AI model identifiers.

**Commands.** In Claude Code cloud sessions GitHub's GraphQL API is blocked, so `gh issue`, `gh pr` and
`gh label` fail; use the REST API through `gh api`:
```bash
R=repos/akshsisodiya/neontag-ar
gh api "$R/issues?state=open&labels=ready&per_page=100" \
  --jq '.[] | select(.pull_request | not) | "#\(.number) [\([.labels[].name] | join(", "))] \(.title)"'
gh api "$R/issues/12" --jq '.title, .body'                                   # one issue
gh api "$R/issues/12/comments" --jq '.[] | "--- \(.created_at)\n\(.body)"'    # its thread
gh api "$R/pulls?state=open" --jq '.[] | "#\(.number) \(.head.ref): \(.title)"'
gh api -X DELETE "$R/issues/12/labels/ready"                                  # claim ...
gh api "$R/issues/12/labels" -f 'labels[]=in-progress'
gh api "$R/issues/12/comments" -f body='Picked up on 2026-12-19, branch claude/issue-12-short-slug.'
gh api "$R/pulls" -f title='Short title' -f head=claude/issue-12-short-slug -f base=main -f body='Closes #12 ...'
gh api "$R/issues" -f title='Imperative title' -F body=@issue.md \
  -f 'labels[]=task' -f 'labels[]=ready' -f 'labels[]=P2' -f 'labels[]=area:server' -F milestone=1
```
Milestone numbers: 1 = Phase 1 — POC hardening, 2 = Deployment, 3 = Phase 2. To push, comment or open pull
requests, the Claude account needs GitHub linked (claude.ai GitHub connector) and this repository attached
to the session; reading works without it because the repository is public.

## Commands
| Command | What it does |
|---|---|
| `npm run dev` | Game server (tsx watch, port 8787) + Vite dev server (HTTPS, port 5173, proxies `/ws` and `/healthz`) |
| `npm run build` | Client (Vite → `dist/client`, precompressed `.br`/`.gz`) + server bundle (`dist/server/index.mjs`) |
| `npm start` | Production server on port 8787 serving `dist/client` over HTTP (put trusted HTTPS in front) |
| `npm run lan` | Build + serve over HTTPS with a self-signed certificate, for phones on the same Wi-Fi |
| `npm run typecheck` / `npm test` | `tsc` (strict) / vitest unit tests (node, colocated `*.test.ts`) |
| `npm run e2e` | Build + Playwright end-to-end tests with Chromium fake cameras (`e2e/*.spec.ts`) |

## Repository map
| Path | Responsibility |
|---|---|
| `shared/` | Contracts shared by client and server (`protocol.ts`, `constants.ts`) and game-rule helpers (`rules.ts`) |
| `server/` | Authoritative game server: rooms, match rules, message validation, static hosting, TLS/LAN mode |
| `client/src/ar/` | Camera, MediaPipe pose pipeline (module worker), tracking, outfit identity, screen mapping, hit shapes, outfit scan |
| `client/src/fx/`, `client/src/audio/` | Canvas 2D effects (nameplates, health bars, tracers, impacts, guns), synthesized sound, haptics |
| `client/src/game/`, `client/src/ui/screens/{Game,Calibrate}Screen.ts` | Gameplay: HUD, weapons, targeting, practice mode, outfit-scan screen |
| `client/src/main.ts`, `net/`, `state/`, `ui/` | App shell: connection, room store, routing, Home / Lobby / Results, PWA install |
| `client/public/` | Manifest, service worker, icons; pose models + WASM (generated, git-ignored) |
| `client/dev/` | Dev-only harness pages for vision, effects and gameplay (not shipped) |
| `e2e/` | Playwright specs and fixtures (the `.y4m` videos are generated and git-ignored) |
| `scripts/` | Asset download, precompression, dev runner, test-video generator |
| `docs/` | Status, history, requirements, decisions (ADRs), designs, deployment, process records, screenshots |

## Rules
- **Documentation is part of "done".** Every change that alters behaviour, architecture or plans updates,
  in the same change:
  - `docs/STATUS.md` — state, open decisions, known issues (the tasks themselves are GitHub issues);
  - a new ADR in `docs/decisions/` for every significant decision (next number; when a decision changes,
    add a new ADR and mark the old one superseded — never rewrite history);
  - `SPEC.md` and the contract files when behaviour or interfaces change;
  - `docs/HISTORY.md` — one entry per session: what was done, why, what is next.
  Decisions made in chat are invisible to the next session: write them down.
- Contracts: `shared/constants.ts`, `shared/protocol.ts`, `client/src/types.ts` and `SPEC.md` define module
  boundaries. Change them deliberately: update every user, the SPEC, and add an ADR.
- TypeScript strict, no UI framework, avoid `any`. Render user-provided strings with `textContent` only.
  The server validates every incoming message.
- Mobile performance: never block the render loop on detection; no `shadowBlur` in per-frame drawing;
  canvas DPR ≤ 2; avoid per-frame allocations in hot paths.
- Tests: colocated `*.test.ts` (vitest in node, no DOM) for logic; browser behaviour via Playwright with fake
  cameras. Run typecheck + tests before declaring work done.
- Large/generated files are git-ignored and reproducible: pose models + WASM (`npm install`), E2E videos
  (`npm run e2e:fixtures`), `certs/`, `dist/`.
- End every session by updating `docs/STATUS.md` + `docs/HISTORY.md` and the issue you worked on, then
  commit and push: cloud sandboxes are ephemeral.

## Verified technical facts (do not rediscover these)
- MediaPipe PoseLandmarker works in a **module** worker only with
  `FilesetResolver.forVisionTasks(absoluteWasmUrl, true)` (ES-module loader); the classic loader throws
  "ModuleFactory not set". MediaPipe clears `self.ModuleFactory` after the first load: restore it before
  loading a second model in the same worker.
- PoseLandmarker rejects `regionOfInterest`: scope zoom crops frames manually, and MediaPipe tracking must be
  reset (one blank frame) whenever the crop changes, or landmarks jump / people are duplicated.
- On software WebGL (SwiftShader / llvmpipe, e.g. headless CI) the GPU delegate is ~5× slower than CPU; the
  `'auto'` delegate picks CPU there.
- Chrome crops a 720×1280 portrait camera to 720×720 unless the constraints include
  `resizeMode: { ideal: 'none' }`.
- Fake camera in tests: launch Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream
  --use-file-for-fake-video-capture=<file.y4m>` and grant the `camera` permission; `http://localhost` counts
  as a secure context.
- Vite 8 refuses to start a second dev server for the same project unless started with `--bypass-lock`.
- Phones only allow the camera (and service workers / install) on **trusted** HTTPS.
- Claude Code cloud sessions reach GitHub through REST only: GraphQL (and with it `gh issue`, `gh pr`,
  `gh label`) is refused; `gh api repos/akshsisodiya/neontag-ar/...` works once the repository is attached.
