# Module report: server

The server engineer was stopped by a usage limit with only manual checks left; the lead ran those checks on 2026-12-18 and wrote this report from them and the code.

## Summary

Server module COMPLETE per SPEC section 4 (re-verified by the lead after attempt 2 was interrupted). server/app.ts createGameServer(opts) -> { listen, close, address, rooms }: one HTTP(S) server serving the static client, GET /healthz (JSON {ok, rooms, players, uptimeSec}, no-store) and the WebSocket upgrade at /ws (ws, maxPayload 16 KB, protocol-level ping keepalive every 15 s, slow consumers terminated). server/RoomManager.ts: client sessions, create/join/resume/leave, room codes, per-connection rate limit (40 msg/s, burst 80), join-failure limiter, version check, room expiry. server/Room.ts: pure game logic with an injected clock and tick(now): phases lobby/countdown/playing/ended, damage via shared/rules computeDamage, kills, respawn, spawn protection, friendly-fire block in teams, blocked reasons, shot rate limiting (SHOT_RATE_TOLERANCE), kill-limit / time / not_enough_players endings, standings + winners, host migration, kick, settings validation, team auto-balance, join during play, name sanitization + de-duplication, colour assignment, signature validation, anchor clamping, results kept after returning to lobby. server/validate.ts validates every ClientMessage at runtime. server/static.ts: precompressed .br/.gz negotiation with Vary, SPA fallback (extension-less paths -> index.html), 404 for missing files with an extension, path traversal blocked, HEAD, cache headers (/assets/* immutable 1 year; /models/* and /mediapipe/* 1 day; everything else 1 hour; /healthz no-store), security headers (nosniff, Referrer-Policy no-referrer, Permissions-Policy camera=(self), Cross-Origin-Opener-Policy same-origin), MIME types incl. .wasm/.task/.webmanifest. server/tls.ts: self-signed certificate from selfsigned cached in certs/neontag-selfsigned.{crt,key} with the LAN IPs as subjectAltNames (or TLS_CERT/TLS_KEY files). server/lan.ts LAN URL discovery; server/qr.ts terminal QR code of the LAN URL; server/config.ts CLI/env parsing; server/index.ts entry with startup banner (Local + Network URLs, phone instructions) and graceful shutdown. shared/rules.ts exports: sanitizeName, uniqueName, defaultPlayerName, normalizeRoomCode, isValidRoomCode, isWeaponId, isHitZone, computeDamage, minShotIntervalMs, accuracy, clampAnchor, isValidSignature, isValidSwatch, isValidSettingsPatch, firstFreeColor, pickTeam, balancedTeams, rankStandings, teamKillTotals, computeResults, ANCHOR_LIMIT, SWATCH_PATTERN. scripts/precompress.mjs (node scripts/precompress.mjs [dir], default dist/client). scripts/dev.mjs (runs tsx watch server/index.ts --dev --no-qr on PORT 8787 plus vite; [server]/[client] prefixed output; Ctrl-C or either exiting stops both).

## Files

- server/index.ts
- server/app.ts
- server/config.ts
- server/RoomManager.ts
- server/Room.ts
- server/validate.ts
- server/static.ts
- server/tls.ts
- server/lan.ts
- server/qr.ts
- server/ids.ts
- server/test/helpers.ts
- server/*.test.ts (10 files)
- shared/rules.ts
- shared/rules.test.ts
- scripts/precompress.mjs
- scripts/dev.mjs

## Tests

npx vitest run shared server: 10 files, 201/201 tests passed. npx tsc -p tsconfig.json --noEmit: no errors in server/** or shared/** (the only project error was in the unfinished gameplay module: client/src/game/GameController.ts(656)).

## Verification

npm run build:server -> dist/server/index.mjs (71.4 KB). STATIC_DIR=<tmp> PORT=8788 node dist/server/index.mjs: GET /healthz 200 {"ok":true,"rooms":0,"players":0,"uptimeSec":2} with security headers; GET /lobby/xyz -> 200 text/html (SPA fallback). --https on 8789: curl -k /healthz OK; certificate generated in certs/ (valid 1 year); banner prints Local + Network URLs and per-browser certificate-warning instructions. scripts/precompress.mjs on a scratch dir: wrote .gz + .br for files > 1 KB that compress below 90%, skipped .map and tiny files, printed a summary. WebSocket flows (create/join/resume/leave/kick, error codes, broadcasts, rate limiting, malformed JSON, oversized messages, version mismatch, ping/pong) are covered by the in-process integration tests in server/app.test.ts.

## Integration notes

CLI: node dist/server/index.mjs [--https] [--http] [--port n] [--host addr] [--static dir] [--no-qr] [--dev] [-h]; env PORT (default 8787), HOST (default 0.0.0.0), STATIC_DIR (default dist/client), HTTPS=1, TLS_CERT, TLS_KEY, NO_QR=1. npm start = node dist/server/index.mjs; npm run lan = build + --https; npm run dev = scripts/dev.mjs (Vite proxies /ws and /healthz to 8787). The WebSocket lives at /ws on the page origin (use wss:// when the page is https). Ping {t:ping,id,clientTime} -> pong {id,clientTime,serverTime}. When a player resumes on a new socket, the OLD socket first receives {t:left, reason:replaced} and is then closed with code 4000 (CLOSE_REPLACED): the client must clear its session on left and must not auto-resume after that. Expired sessions get {t:left, reason:expired}; a resume with a stale token gets error SESSION_EXPIRED. Never cache /ws or /healthz in the service worker. Exact per-command error codes: see server/Room.ts and server/RoomManager.ts.

## Issues and limitations

- Not exercised by the lead: scripts/dev.mjs end-to-end (needs client/index.html from the app module); the integration engineer should run npm run dev once.

