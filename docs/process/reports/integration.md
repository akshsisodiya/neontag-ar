# Module report: Integration (E2E, deployment files, README)

The integration engineer was stopped by a container restart before it returned its final report. This is its progress log (archived verbatim); the remaining items are tracked in `docs/STATUS.md`.

## Progress log
## Done
- Read SPEC + contracts (attempt 3 start)
## Remaining
1. typecheck/test/build fix
2. playwright.config.ts + e2e specs (multiplayer, identity, practice, pwa)
3. screenshots review + UX fixes
4. Dockerfile, .dockerignore, render.yaml, README.md
5. final verification
## Notes
- [M1] typecheck clean, 560/560 unit tests, build OK at start (no fixes needed)
- [M2] playwright.config.ts + e2e/helpers.ts + e2e/multiplayer.spec.ts written; multiplayer PASSES (15 s)
- [M3] all 4 specs written (e2e/{helpers,multiplayer,identity,practice,pwa}); run 1: 4/4 PASS (34.6 s)
- fixes so far: Lobby "Scan needed" only for 3+ players (format.outfitScanMatters + test, LobbyScreen, styles .is-unscanned);
  vite.config.ts: SW VERSION stamped per build (serviceWorkerVersion plugin; sw.js VERSION='dev' in source), proxy port via GAME_SERVER_PORT; scripts/dev.mjs passes GAME_SERVER_PORT + forwards args to vite
- [M4] UX fixes: gun smaller in landscape (fx/gun.ts gunReferenceSize + test); left-handed: HudRenderState.leftHanded? (types.ts, optional) -> gun mirrored bottom-left (fx/gun.ts) set by GameController; FxEngine test added. SPEC updated (§3 hook, §5.1 resizeMode, §5.2 auto delegate, §5.5 margin, §5.8 unit, §6 gun, §7.5 SW version)
- NEXT: rebuild, rerun e2e + look at landscape identity shot; npm run dev smoke; deployment files; README
- [M5] npm run dev verified (GAME_SERVER_PORT=8796, vite --port 5190): WS proxy works, room created. Fixed vite.config input path (absolute) -> dev dependency-scan error gone
- [M6] Dockerfile + .dockerignore written. Verified with local dockerd (started by me, data-root scratch/docker-data, pid in dockerd.pid): build OK via scratch Dockerfile.verify (adds sandbox proxy CA only), image 444MB, runtime node_modules 9.8MB prod only, user node, /healthz ok, HEALTHCHECK healthy, practice vision works from container (containersmoke.mjs)
- [M7] render.yaml written. SPEC: folded ADR-0010 items 6,7 too (ShellContext, RoomStore shot patch).
- NOTE: lead is concurrently writing CLAUDE.md + docs/{STATUS,HISTORY,REQUIREMENTS}.md + docs/decisions/0001-0013 (+ deployment.md, design/ planned). CLAUDE.md rules: docs are part of done -> at the end: add ADR-0014 (left-handed gun contract) + ADR-0015 (SW version stamping) [check numbering], row in docs/decisions/README.md, update docs/STATUS.md (integration done, known issues), docs/HISTORY.md entry. Edit with exact-match Edit only (concurrent writer).
- NEXT: README.md, then final runs (each spec x2), dockerd stop (pid file), cleanup
