// Player identification by outfit colour with 3 players: guest A (black shirt) and guest B (red shirt) scan their
// outfits through the real Scan flow; the host's camera shows both people side by side and must label the left
// person (black shirt) as A and the right person (red shirt) as B.
import { expect, test, type Page } from '@playwright/test';
import {
  LANDSCAPE,
  calibrationState,
  closePlayers,
  createRoom,
  debug,
  expectNoErrors,
  joinRoom,
  launchPlayer,
  lobbyNames,
  myPlayerId,
  screenshot,
  setPlace,
  startMatch,
  waitForDebug,
  waitRoute,
  type GameDebugState,
  type Player,
} from './helpers';

const HOST = 'Host';
const BLACK = 'Ash';
const RED = 'Ruby';

/** Lobby -> Scan -> wait for a finished scan -> Save -> back in the lobby. Returns the scanned swatch. */
async function scanOutfit(page: Page): Promise<string> {
  await page.getByTestId('lobby-scan').click();
  await waitRoute(page, 'calibrate');
  await expect
    .poll(async () => (await calibrationState(page))?.done ?? false, { message: 'outfit scan finishes', timeout: 90_000 })
    .toBe(true);
  const state = await calibrationState(page);
  expect(state?.signatureLength).toBe(56);
  expect(state?.samples).toBeGreaterThanOrEqual(12);
  await expect(page.getByTestId('cal-result')).toBeVisible();
  await page.getByTestId('cal-save').click();
  await waitRoute(page, 'lobby');
  return state?.swatch ?? '';
}

/** Hue (degrees) and saturation of a #RRGGBB colour. */
function hueSat(hex: string): { h: number; s: number } {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: max === 0 ? 0 : d / max };
}

test('outfit scans tell two players apart on the host camera', async () => {
  let host: Player | undefined;
  let black: Player | undefined;
  let red: Player | undefined;
  try {
    [host, black, red] = await Promise.all([
      launchPlayer('host', 'duo_landscape', LANDSCAPE),
      launchPlayer('black', 'solo_landscape', LANDSCAPE),
      launchPlayer('red', 'solo_red_landscape', LANDSCAPE),
    ]);
    const h = host.page;

    const code = await createRoom(host, HOST);
    await joinRoom(black, BLACK, code);
    await joinRoom(red, RED, code);
    await expect.poll(() => lobbyNames(h)).toEqual([HOST, BLACK, RED]);
    const blackId = await myPlayerId(black.page);
    const redId = await myPlayerId(red.page);
    // With 3 players the lobby asks everyone to scan.
    await expect(h.getByTestId('lobby-start')).toContainText('3 need a scan');

    // ---- Both guests scan their outfit (at the same time) ----------------------------------------------------
    const [blackSwatch, redSwatch] = await Promise.all([scanOutfit(black.page), scanOutfit(red.page)]);
    expect(hueSat(blackSwatch).s).toBeLessThan(0.2); // black / achromatic
    const r = hueSat(redSwatch);
    expect(r.s).toBeGreaterThan(0.4);
    expect(r.h < 30 || r.h > 330).toBe(true); // red
    // The host's lobby shows both outfits as scanned.
    for (const id of [blackId, redId]) {
      await expect(h.locator(`[data-testid=lobby-player][data-player-id="${id}"] .lob-mark`)).toBeHidden();
      await expect(h.locator(`[data-testid=lobby-player][data-player-id="${id}"] button`)).not.toHaveAttribute('aria-label', /scan needed/);
    }
    await expect(h.getByTestId('lobby-start')).toContainText('1 needs a scan');
    await h.waitForTimeout(600);
    await screenshot(h, 'lobby-scanned.png');

    // ---- Start: the host's view labels each person ------------------------------------------------------------
    await setPlace(h, 'private');
    await startMatch(h);
    await waitRoute(h, 'game');
    const labelled = (s: GameDebugState): boolean => {
      const ids = s.tracks.filter((t) => t.playerId !== null);
      if (ids.length < 2) return false;
      const sorted = [...s.tracks].sort((a, b) => a.x - b.x);
      return sorted[0]!.playerId === blackId && sorted[sorted.length - 1]!.playerId === redId;
    };
    await waitForDebug(h, (s) => s.phase === 'playing' && labelled(s), 'host labels left = black guest, right = red guest', 90_000);
    // The assignment is stable, not a lucky frame.
    for (let i = 0; i < 8; i++) {
      await h.waitForTimeout(250);
      const s = await debug(h);
      expect(s && labelled(s), `identity still correct after ${(i + 1) * 250} ms`).toBe(true);
    }
    const state = (await debug(h))!;
    const left = state.targets.find((t) => t.playerId === blackId)!;
    const right = state.targets.find((t) => t.playerId === redId)!;
    expect(left.name).toBe(BLACK);
    expect(right.name).toBe(RED);
    expect(left.origin.x).toBeLessThan(right.origin.x);
    expect(left.confidence).toBeGreaterThan(0.4);
    expect(right.confidence).toBeGreaterThan(0.4);
    expect(left.relation).toBe('enemy');
    expect(right.relation).toBe('enemy');
    await screenshot(h, 'game-host-identity.png');

    expectNoErrors([host, black, red]);
  } finally {
    await closePlayers([host, black, red]);
  }
});
