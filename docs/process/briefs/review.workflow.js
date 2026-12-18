export const meta = {
  name: 'neontag-review',
  description: 'Adversarial review of NeonTag AR in 4 areas (find -> verify), then server-side and client-side fixers',
  phases: [
    { title: 'Find', detail: 'one reviewer per area hunts for real, user-visible bugs' },
    { title: 'Verify', detail: 'one adversarial verifier per area tries to refute every finding' },
    { title: 'Fix', detail: 'server-side and client-side fixers apply confirmed fixes with tests' },
  ],
}

const ROOT = (args && args.root) || '/home/user/neontag-ar'
const SCRATCH = (args && args.scratch) || '/tmp/neontag-review'

const CONTEXT = `PROJECT: NeonTag AR at ${ROOT} — a multiplayer augmented-reality laser-tag game delivered as a PWA (proof of concept). Phones run MediaPipe pose detection on the camera feed; each opponent gets a name + health bar above the head; shots are animated on their bodies; players join a match with a 4-character room code. One authoritative Node.js WebSocket server keeps rooms in memory. Targets: Android Chrome >= 100 and iOS Safari >= 16.4, over trusted HTTPS, as a browser tab and as an installed PWA.

READ FIRST: ${ROOT}/CLAUDE.md (repository map, rules, verified technical facts), ${ROOT}/docs/STATUS.md (state + known limitations), then the SPEC.md sections and ADRs (${ROOT}/docs/decisions/) relevant to your area, and the contract files shared/protocol.ts, shared/constants.ts, client/src/types.ts as needed. Module background and gotchas: ${ROOT}/docs/process/reports/*.md.

BASELINE (2026-12-18): typecheck clean (npm run typecheck), 39 test files / 562 unit tests pass (npx vitest run), production build OK, Playwright E2E 4/4 specs pass (multiplayer, identity with 3 players, practice, PWA) in repeated runs. Only headless Chromium with software rendering is available here — no real phones.

GROUND RULES:
- Do not commit or push; the lead commits at the end.
- Usage budget is limited (two earlier runs were interrupted by usage limits): be economical — targeted reads (grep -n, sed -n ranges) after the first read of a file, compact scripts, no unnecessary re-reads.
- Scratch files only in your own scratch dir (given below), never in the project unless you are a fixer.
- Vite 8: start dev servers with --bypass-lock (others may run concurrently): cd ${ROOT} && NO_HTTPS=1 npx vite --port <PORT> --strictPort --bypass-lock. Game server: PORT=<PORT> STATIC_DIR=dist/client node dist/server/index.mjs (after npm run build) or npx tsx server/index.ts. Kill every process you start, by PID.
- Fake camera in Playwright: chromium.launch({ args: ['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-video-capture=${ROOT}/e2e/fixtures/<solo_portrait|solo_red_portrait|duo_landscape>.y4m'] }) + context permissions ['camera']; import { chromium } from '@playwright/test' in an .mjs file run from ${ROOT}. Debug hook: window.__neontag (SPEC section 3).
- Do NOT run the project's E2E suite (npx playwright test / npm run e2e): its web server uses a fixed port and the lead runs it at the end.`

const SEVERITY = `SEVERITY: critical = breaks the core loop for everyone, crashes the server, security hole, or data exposure; high = breaks a major feature for a realistic group of users/devices, or easy abuse; medium = wrong behaviour in realistic edge cases, notable UX bug, real performance problem on mid-range phones; low = minor but real.`

const AREAS = [
  {
    key: 'server', title: 'Server, networking and security', ports: 'verifier 8810-8812',
    scope: 'server/**, shared/**, client/src/net/**, client/src/state/**, client/public/sw.js (network behaviour only), Dockerfile, .dockerignore, render.yaml, scripts/**',
    focus: `- Message handling vs SPEC section 4: every ClientMessage type; malformed, oversized, out-of-phase and duplicate messages; numeric edge cases (NaN, Infinity, negatives, huge values); names, swatches, signatures, anchors, settings.
- Game rules: phase transitions and tick timing; damage, kills, respawn, spawn protection, friendly fire, blocked reasons; kill-limit / time / not_enough_players endings; standings and winners (ties); host migration when the host leaves or disconnects in every phase; kick; settings; team balance; join during play; results after returning to the lobby.
- Reconnect/resume: tokens, grace expiry, replaced sockets (close 4000), double resume, resume in countdown/playing/ended, Connection backoff + ping/RTT/clock-offset math, RoomStore applying events out of order or after leaving, session persistence, auto-resume loops.
- Abuse and resource limits: room-creation floods, room-code brute force (the join-failure limit is per connection), memory that is never freed (rooms, sessions, timers), slow consumers, broadcast amplification, unbounded arrays/maps.
- Static hosting: path traversal (encoded, double-encoded, backslashes, NUL), symlinks, precompressed negotiation + Vary, HEAD/Range, cache headers for sw.js and index.html, MIME types, SPA fallback, fs error races.
- TLS/LAN mode, graceful shutdown, config parsing; Dockerfile (postinstall model download, production deps only, non-root, healthcheck), render.yaml validity, .dockerignore.`,
  },
  {
    key: 'vision', title: 'Vision, geometry and player identification', ports: 'verifier Vite 5211',
    scope: 'client/src/ar/** (and how client/src/game uses it)',
    focus: `- Coordinate spaces end to end: video pixels -> crop -> detector bitmap -> full-frame normalized -> screen (object-fit: cover, zoom, mirror for the selfie camera). Viewport math; BodyModel shapes; anchorToScreen/screenToAnchor inverse correctness; mirroring in hit tests and anchors (does a hit on someone's left arm on a mirrored view land on the same body side on other phones?).
- VisionPipeline + worker lifecycle: exactly one frame in flight, ImageBitmap closing (leaks), strictly increasing timestamps across restarts / model switches / crop changes, error propagation, retries, worker crash replacement, stop/start/dispose sequences, camera restarts, page hidden/visible.
- Tracker: association, One Euro filter units/parameters, coasting and fading, id stability, NaN/low-visibility landmarks.
- IdentityResolver vs SPEC section 5.5 (+ ADR-0010): Hungarian on rectangular matrices, hysteresis, evidence cleanup, candidates changing mid-match (players join/leave/rescan).
- descriptor.ts: shirt/trousers sampling regions from landmarks, binning, normalization, Hellinger distance; tiny or out-of-frame regions; per-frame cost.
- Calibration state machine and quality gating; Camera constraints, facingMode fallback, error mapping, iOS Safari quirks (playsinline/muted/autoplay, track ended, orientation change, videoWidth 0), stopping tracks.
- Per-frame allocations and CPU cost on phones (main thread and worker).`,
  },
  {
    key: 'gameplay', title: 'Gameplay, client state and app flow', ports: 'verifier Vite 5212, game server 8813',
    scope: 'client/src/game/**, client/src/ui/** (screens, routing, widgets), client/src/main.ts, plus how they use client/src/net + client/src/state',
    focus: `- Shooting: crosshair hit-test with zoom and mirror; ShotClaim building (zone, anchor); client fire rate vs the server's SHOT_RATE_TOLERANCE (silently dropped shots?); holding FIRE for automatic weapons; reload/switch state machine and ammo; firing while dead / protected / in countdown; practice mode rules matching the server's.
- HUD and overlays: match timer with clock offset; own health; K/D; kill feed; "Hit by X" notices; death overlay + respawn timer; countdown overlay; connection-lost banner; mapping of ShotEvent / RespawnEvent / room snapshots to UI; enemy/ally/unidentified/dummy labels; teams mode.
- App flow: routing on phase changes (lobby/countdown/playing/ended), leave, kick, expired, resume after a reload mid-match, deep links (?room=), name and settings persistence, signature upload after (re)join, calibrate returnTo, error toasts, double-submit on create/join, browser back button.
- Lifecycle: leaks on mount/unmount (listeners, rAF, timers, subscriptions, camera tracks, wake lock), visibilitychange, orientation change, exceptions in the render loop.
- UI security: user-provided strings only via textContent; QR/link generation.`,
  },
  {
    key: 'mobile', title: 'Mobile browsers, PWA, effects and performance', ports: 'verifier Vite 5213, game server 8814',
    scope: 'client/index.html, client/public/manifest.webmanifest, client/public/sw.js, client/src/ui/*.css, client/src/fx/**, client/src/audio/**, client/src/main.ts (PWA/audio/install parts), vite.config.ts, and touch handling in client/src/game/Hud.ts',
    focus: `- iOS Safari 16.4+ and Android Chrome: video attributes (playsinline, muted, autoplay), camera in an installed PWA, AudioContext unlock on the first gesture and after interruptions, navigator.vibrate missing on iOS, Wake Lock, Fullscreen API missing on iPhone, 100vh vs dvh and safe-area insets, multi-touch (hold FIRE while tapping RELOAD/SCOPE), pointer capture, touch-action, pinch/double-tap zoom, long-press menus and text selection, orientation changes and canvas resize/DPR, module worker + OffscreenCanvas + createImageBitmap support on iOS 16.4 (check every assumption).
- PWA: manifest validity (icons incl. maskable, display, orientation, start_url, scope, id); service worker caching (never cache /ws or /healthz; large model/WASM cache-first; Range/206 and opaque responses; partial or failed downloads), update flow (skipWaiting/clients.claim; a stale index.html pointing at deleted hashed assets), offline start, VERSION stamping (ADR-0015), install prompt handling, iOS Add-to-Home-Screen hint.
- Effects performance: per-frame allocations, canvas size vs DPR, particle cap, sprite caching, text rendering cost, work done when nothing changes, memory growth (scorch marks, numbers, sprites).
- Audio graph leaks (nodes never disconnected), heartbeat loop, mute; haptics no-op safety.
- CSS/layout: 320-px-wide phones, landscape, notches, readable contrast, overlapping HUD elements, font fallbacks.`,
  },
]

const FINDINGS = {
  type: 'object',
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'unique id with the area prefix, e.g. SRV-3, VIS-1, GAME-2, MOB-4' },
          title: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          files: { type: 'array', items: { type: 'string' }, description: 'project-relative paths, with :line where useful' },
          problem: { type: 'string', description: 'what is wrong; quote the relevant code briefly' },
          failure_scenario: { type: 'string', description: 'concrete inputs/steps -> wrong outcome' },
          evidence: { type: 'string', description: 'how you established it (code path traced, scratch test/script you ran and its output)' },
          suggested_fix: { type: 'string' },
        },
        required: ['id', 'title', 'severity', 'files', 'problem', 'failure_scenario', 'evidence', 'suggested_fix'],
      },
    },
    notes: { type: 'string', description: 'what you reviewed, and what you deliberately did not report and why' },
  },
  required: ['findings', 'notes'],
}

const VERDICTS = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['confirmed', 'refuted', 'uncertain'] },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'], description: 'severity after your check' },
          reasoning: { type: 'string', description: 'why; cite files/lines; include reproduction output if you ran one' },
          fix_guidance: { type: 'string', description: 'for confirmed/uncertain: the precise fix, files to change, and the test that should cover it' },
        },
        required: ['id', 'verdict', 'severity', 'reasoning', 'fix_guidance'],
      },
    },
  },
  required: ['verdicts'],
}

const FIXREPORT = {
  type: 'object',
  properties: {
    fixed: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          summary: { type: 'string', description: 'what changed and why' },
          files: { type: 'array', items: { type: 'string' } },
          tests: { type: 'string', description: 'tests added/updated that cover it' },
        },
        required: ['id', 'summary', 'files', 'tests'],
      },
    },
    not_fixed: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
          needs: { type: 'string', description: 'what is needed to fix it (e.g. a change in a file owned by the other fixer, a product decision, a real device)' },
        },
        required: ['id', 'reason', 'needs'],
      },
    },
    decisions: { type: 'array', items: { type: 'string' }, description: 'significant decisions made while fixing, each with the ADR file you created' },
    verification: { type: 'string', description: 'exact typecheck and unit-test results after your changes, plus any browser checks' },
    docs_updated: { type: 'array', items: { type: 'string' }, description: 'documentation files you created/changed (ADRs, SPEC sections, README)' },
    status_notes: { type: 'string', description: 'text the lead should put into docs/STATUS.md (known issues resolved/remaining) and docs/HISTORY.md' },
  },
  required: ['fixed', 'not_fixed', 'decisions', 'verification', 'docs_updated', 'status_notes'],
}

const findPrompt = (a) => `${CONTEXT}

ROLE: reviewer for "${a.title}". Your scratch dir: ${SCRATCH}/find-${a.key}/ (create it). Ports if you need them: the same as your area's verifier is NOT allowed; use ${a.key === 'server' ? '8805-8806' : a.key === 'vision' ? '5205' : a.key === 'gameplay' ? '5206 and 8807' : '5207 and 8808'}.
SCOPE: ${a.scope}. You may read anything else needed to trace behaviour.
FOCUS:
${a.focus}

Find REAL bugs: concrete defects with a realistic failure scenario that a player, an attacker or an operator would hit. Trace the actual code paths. Where cheap, prove it with a scratch unit test or script (vitest can run a scratch test file: npx vitest run --root / <abs path> or a node .mjs script importing the module via tsx: npx tsx <file>). Do NOT modify project files.
Do not report: style nits; refactors; hypothetical issues without a concrete failure scenario; behaviour that SPEC/ADRs define on purpose (unless it causes a concrete bug); limitations already listed in docs/STATUS.md unless you have a cheap, clear fix.
Quality over quantity: at most ~15 findings, most severe first. ${SEVERITY}
Return the structured findings (ids prefixed ${a.key === 'server' ? 'SRV' : a.key === 'vision' ? 'VIS' : a.key === 'gameplay' ? 'GAME' : 'MOB'}-).`

const verifyPrompt = (a, findings) => `${CONTEXT}

ROLE: adversarial verifier for "${a.title}". Your scratch dir: ${SCRATCH}/verify-${a.key}/ (create it). Ports: ${a.ports}.
Another reviewer reported the findings below. For EACH one, try hard to REFUTE it: read the real code paths and callers, check whether other code already prevents the scenario, check SPEC/ADRs for intended behaviour, and check the failure scenario can really happen in this app. Where feasible, reproduce it with a minimal scratch test or script (outside the project) and report the output. Verdicts: confirmed (the bug is real as described or close to it), refuted (cannot happen / not a bug / intended), uncertain (cannot determine here, e.g. needs a real iPhone). Re-rate severity. For confirmed and uncertain ones give precise fix guidance (files, change, test). Do NOT modify project files. Return one verdict per finding id.
${SEVERITY}

FINDINGS:
${JSON.stringify(findings, null, 1)}`

const SERVER_OWNS = ['server/', 'shared/', 'client/src/net/', 'client/src/state/', 'scripts/', 'Dockerfile', '.dockerignore', 'render.yaml']
const ownerOf = (f) => SERVER_OWNS.some((p) => f.replace(/^\.\//, '').startsWith(p)) ? 'server' : 'client'

const fixPrompt = (side, items) => `${CONTEXT}

ROLE: ${side === 'server' ? 'SERVER-SIDE' : 'CLIENT-SIDE'} FIXER. Your scratch dir: ${SCRATCH}/fix-${side}/ (create it). Ports: ${side === 'server' ? '8820-8822' : 'Vite 5221, game server 8823'}.
YOU OWN (may modify): ${side === 'server'
    ? 'server/**, shared/** (incl. the contracts shared/protocol.ts and shared/constants.ts), client/src/net/**, client/src/state/**, scripts/**, Dockerfile, .dockerignore, render.yaml, SPEC.md section 4 only'
    : 'client/src/ar/**, client/src/fx/**, client/src/audio/**, client/src/game/**, client/src/ui/**, client/src/main.ts, client/src/types.ts (contract), client/index.html, client/public/** (except the generated models/ and mediapipe/), client/dev/**, vite.config.ts, e2e/**, playwright.config.ts, README.md, SPEC.md sections 5-7 only'}.
Another fixer works CONCURRENTLY on the other files. Never edit files you do not own; if a fix needs them, record it under not_fixed with "needs". Avoid protocol changes; if one is unavoidable, make it backward compatible (optional fields) and report it.

The findings below were confirmed (or marked uncertain) by an adversarial verifier. For each: re-check briefly, then fix it properly at the root cause with a regression test (vitest, colocated *.test.ts) where testable. Uncertain ones: fix only if the fix is clearly safe and cheap; otherwise explain under not_fixed. Low-severity ones: fix if cheap and safe. Keep changes minimal and consistent with SPEC/ADRs; comment non-obvious logic.
DOCUMENTATION IS PART OF DONE (CLAUDE.md rules): for every significant decision create a new ADR file in docs/decisions/ using ONLY the numbers ${side === 'server' ? '0017-0020' : '0021-0024'} (template in docs/decisions/README.md); update SPEC.md (only your sections, small exact-match edits, re-read the file right before each edit because the other fixer may edit other sections) and README.md (client fixer only) when behaviour changes. Do NOT edit docs/STATUS.md, docs/HISTORY.md or docs/decisions/README.md — put that text in status_notes and the lead will apply it.
Before finishing: npx tsc -p tsconfig.json --noEmit must be clean for your files and npx vitest run must pass (report exact counts; if a failure is caused by the other fixer's in-progress work, say so). ${side === 'client' ? 'For UI/vision/effects changes do a focused Playwright check with the fake camera (dev server on your port) and look at a screenshot; you may run ONE E2E spec at a time only if no other test run is active (npx playwright test e2e/<spec> --trace off) — the lead will run the full suite at the end.' : 'Do not run the E2E suite.'} Kill every process you start.

FINDINGS TO FIX:
${JSON.stringify(items, null, 1)}`

phase('Find')
const reviewed = await pipeline(
  AREAS,
  (a) => agent(findPrompt(a), { label: `find:${a.key}`, phase: 'Find', schema: FINDINGS }),
  (found, a) => {
    const fs = (found && found.findings) || []
    log(`${a.key}: ${fs.length} findings to verify`)
    if (!fs.length) return { area: a.key, findings: [], verdicts: [], notes: found ? found.notes : 'no report' }
    return agent(verifyPrompt(a, fs), { label: `verify:${a.key}`, phase: 'Verify', schema: VERDICTS })
      .then((v) => ({ area: a.key, findings: fs, verdicts: (v && v.verdicts) || [], notes: found.notes }))
  },
)

// Barrier: fixers need every confirmed finding for the files they own.
const all = reviewed.filter(Boolean)
const merged = []
for (const r of all) {
  for (const f of r.findings) {
    const v = r.verdicts.find((x) => x.id === f.id)
    merged.push({ ...f, area: r.area, verdict: v ? v.verdict : 'unverified', verified_severity: v ? v.severity : f.severity, verifier_reasoning: v ? v.reasoning : 'no verdict returned', fix_guidance: v ? v.fix_guidance : '' })
  }
}
const toFix = merged.filter((f) => f.verdict === 'confirmed' || (f.verdict === 'uncertain' && (f.verified_severity === 'critical' || f.verified_severity === 'high')))
const unverified = merged.filter((f) => f.verdict === 'unverified')
if (unverified.length) log(`WARNING: ${unverified.length} findings got no verdict and are not sent to fixers: ${unverified.map((f) => f.id).join(', ')}`)
log(`findings: ${merged.length} total, ${merged.filter((f) => f.verdict === 'confirmed').length} confirmed, ${merged.filter((f) => f.verdict === 'refuted').length} refuted, ${merged.filter((f) => f.verdict === 'uncertain').length} uncertain; ${toFix.length} go to fixers`)

const bySide = { server: [], client: [] }
for (const f of toFix) bySide[ownerOf((f.files[0] || '').split(':')[0])].push(f)

phase('Fix')
const [serverFix, clientFix] = await parallel([
  () => bySide.server.length ? agent(fixPrompt('server', bySide.server), { label: 'fix:server', phase: 'Fix', schema: FIXREPORT }) : Promise.resolve(null),
  () => bySide.client.length ? agent(fixPrompt('client', bySide.client), { label: 'fix:client', phase: 'Fix', schema: FIXREPORT }) : Promise.resolve(null),
])

return {
  findings: merged.map((f) => ({ id: f.id, area: f.area, title: f.title, severity: f.severity, verdict: f.verdict, verified_severity: f.verified_severity, files: f.files, verifier_reasoning: f.verifier_reasoning })),
  notes: all.map((r) => ({ area: r.area, notes: r.notes })),
  serverFix,
  clientFix,
}
