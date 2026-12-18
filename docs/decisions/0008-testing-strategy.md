# ADR-0008: Unit tests + Playwright end-to-end tests with fake-camera videos
- Status: Accepted
- Date: 2026-12-17
- Decided by: engineering

## Context
An AR multiplayer game is hard to test: it needs cameras, people and several phones.

## Decision
- Unit tests (vitest, node, colocated `*.test.ts`) for all pure logic: rules, room logic, message
  validation, geometry, tracking, identity, colour descriptors, weapons, HUD formatting, connection and store.
- Server integration tests start the real server in-process on port 0 with WebSocket clients and a temporary
  static directory.
- End-to-end tests (Playwright) launch one Chromium per player, each with a fake camera fed by a generated
  `.y4m` video, and drive the real production build against the real server.
- Fixtures (`scripts/make-test-video.py`): MediaPipe's public sample full-body photo composited into a
  portrait solo scene (black shirt), a red-shirt variant, and a landscape duo scene (black + red), with
  reference landmarks in `e2e/fixtures/*.landmarks.json`.
- Tests read game state through a debug hook (`window.__neontag`, SPEC §3) and save screenshots to
  `docs/screenshots/`.

## Consequences
- Deterministic tests without phones, runnable in CI.
- Real-device behaviour (camera quality, phone GPU speed, iOS quirks) still needs manual playtests.
- The videos are large (~41 MB each), so they are generated, not committed.
