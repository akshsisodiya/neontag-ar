import { defineConfig } from '@playwright/test';

// End-to-end tests (e2e/*.spec.ts) against the PRODUCTION build served by the real game server.
// Run with `npm run e2e` (builds first). The fake-camera video is a Chromium launch argument, so every
// test launches its own browser per player (see e2e/helpers.ts) instead of using the default `page` fixture.
//
// Pose detection runs on the CPU in headless Chromium (~100 ms per frame, several browsers at once),
// so timeouts are generous and the specs run one at a time.
const PORT = Number(process.env.E2E_PORT ?? 8795);

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
  },
  webServer: {
    command: 'node dist/server/index.mjs --http --no-qr',
    url: `http://127.0.0.1:${PORT}/healthz`,
    // Test hooks (ADR-0034, never set in production): bonus targets appear 1.5 s into a match and 2 s after the
    // previous one ended (a missed or expired target comes back within the helpers' timeouts), and each player's
    // rewards alternate weapon, shield, weapon, ... so the multiplayer spec can check the nova across a reload and a
    // shielded hit deterministically. Other specs ignore them.
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      STATIC_DIR: 'dist/client',
      NO_QR: '1',
      NEONTAG_TEST_HOOKS: '1',
      BONUS_FIRST_MS: '1500',
      BONUS_INTERVAL_MS: '2000',
      BONUS_FORCE_REWARD: 'weapon,shield',
    },
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
