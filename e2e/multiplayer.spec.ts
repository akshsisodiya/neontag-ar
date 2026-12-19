// Two players against the real game server: create + join by code, lobby, start, countdown, the host sees the
// guest's nameplate over the fake-camera person, fires until the guest is eliminated, the guest respawns, both
// kill feeds show the kill, the host ends the match and both see the results.
import { expect, test, type Page } from '@playwright/test';
import {
  LANDSCAPE,
  closePlayers,
  createRoom,
  debug,
  expectNoErrors,
  joinRoom,
  launchPlayer,
  lobbyNames,
  myPlayerId,
  pressFire,
  screenshot,
  waitForDebug,
  waitRoute,
  type GameDebugState,
  type Player,
} from './helpers';

const HOST = 'Alice';
const GUEST = 'Bob';

async function guestHealth(page: Page): Promise<number> {
  const s = await debug(page);
  if (!s) throw new Error('guest game screen not mounted');
  return s.myHealth;
}

test('host shoots the guest: hit, kill, respawn, kill feed and results', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    guest = await launchPlayer('guest', 'solo_landscape', LANDSCAPE);
    const h = host.page;
    const g = guest.page;

    // ---- Lobby -------------------------------------------------------------------------------------------
    const code = await createRoom(host, HOST);
    await expect(h.getByTestId('lobby-start')).toBeDisabled();
    await joinRoom(guest, GUEST, code);
    for (const p of [h, g]) await expect.poll(() => lobbyNames(p)).toEqual([HOST, GUEST]);
    const hostId = await myPlayerId(h);
    const guestId = await myPlayerId(g);
    expect(hostId).not.toBe(guestId);
    await expect(g.getByTestId('lobby-start')).toBeHidden();
    await expect(h.getByTestId('lobby-start')).toBeEnabled();
    await h.waitForTimeout(400); // screen entrance animation
    await screenshot(h, 'lobby-host.png');
    await screenshot(g, 'lobby-guest.png');

    // ---- Start + countdown ---------------------------------------------------------------------------------
    await h.getByTestId('lobby-start').click();
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await expect(h.getByTestId('hud-countdown')).toBeVisible();
    await waitForDebug(h, (s) => s.phase === 'countdown' || s.phase === 'playing', 'host game screen sees the match');
    await waitForDebug(h, (s) => s.phase === 'playing', 'countdown ends on the host', 15_000);
    await waitForDebug(g, (s) => s.phase === 'playing', 'countdown ends on the guest', 15_000);

    // ---- The host's camera person is labelled as the guest, under the crosshair ------------------------------
    const aimed = (s: GameDebugState): boolean => s.firingAllowed && s.tracks.some((t) => t.playerId === guestId && t.aimed);
    const aimState = await waitForDebug(h, aimed, 'host aims at a person identified as the guest', 90_000);
    const plate = aimState.targets.find((t) => t.playerId === guestId);
    expect(plate?.name).toBe(GUEST);
    expect(plate?.relation).toBe('enemy');
    expect(plate?.health).toBe(100);
    // The nameplate sits above the head, which is above the crosshair (screen centre).
    expect(plate!.headTop.y).toBeLessThan(aimState.screen.h / 2);
    expect(Math.abs(plate!.origin.x - aimState.screen.w / 2)).toBeLessThan(aimState.screen.w * 0.25);
    await expect(h.getByTestId('hud-countdown')).toBeHidden();
    await h.waitForTimeout(300);
    await screenshot(h, 'game-host-aim.png');

    // ---- Fire until the guest is eliminated ------------------------------------------------------------------
    let health = await guestHealth(g);
    expect(health).toBe(100);
    let hits = 0;
    let presses = 0;
    while (health > 0) {
      expect(presses, 'too many presses without eliminating the guest').toBeLessThan(15);
      const before = await waitForDebug(h, aimed, 'host still aims at the guest');
      await pressFire(h);
      presses++;
      // Wait until the server answered the shot (it is no longer pending on the host).
      const after = await waitForDebug(h, (s) => s.lastShotSeq > before.lastShotSeq && s.pendingShots === 0, 'shot confirmed by the server', 10_000);
      if (after.hitsConfirmed === before.hitsConfirmed) continue; // a miss (aim moved): fire again
      hits++;
      await expect.poll(() => guestHealth(g), { timeout: 5_000 }).toBeLessThan(health);
      health = await guestHealth(g);
      if (hits === 1) {
        expect(health).toBe(80); // Volt Pistol torso hit = 20
        await Promise.all([screenshot(h, 'game-host-hit.png'), screenshot(g, 'game-guest-hurt.png')]);
        await expect(g.getByTestId('hud-notices')).toContainText(`hit by ${HOST}`, { ignoreCase: true });
      }
      await h.waitForTimeout(320); // Volt Pistol fire interval is 280 ms
    }
    expect(hits).toBe(5);

    // ---- Kill effects, death screen and kill feeds on both phones --------------------------------------------
    await Promise.all([screenshot(h, 'game-host-kill.png'), screenshot(g, 'game-guest-dead.png')]);
    await waitForDebug(g, (s) => !s.alive && s.deaths === 1, 'guest is dead');
    await expect(g.getByTestId('hud-death')).toBeVisible();
    await expect(g.getByTestId('hud-death')).toContainText(`by ${HOST}`, { ignoreCase: true });
    // Each feed names the other player and shows the local player as "YOU".
    await expect(h.getByTestId('hud-killfeed')).toHaveText(new RegExp(`you.*${GUEST}`, 'i'));
    await expect(g.getByTestId('hud-killfeed')).toHaveText(new RegExp(`${HOST}.*you`, 'i'));
    const killed = await waitForDebug(h, (s) => s.kills === 1, 'host kill counted');
    expect(killed.targets.find((t) => t.playerId === guestId)?.alive ?? false).toBe(false);

    // ---- Respawn (default respawn time 5 s) then spawn protection --------------------------------------------
    const respawned = await waitForDebug(g, (s) => s.alive && s.myHealth === 100, 'guest respawns', 15_000);
    expect(respawned.deaths).toBe(1);
    await expect(g.getByTestId('hud-death')).toBeHidden();

    // ---- Host ends the match from the in-game menu -> both see the results --------------------------------------
    await h.getByTestId('hud-menu').click();
    await h.getByTestId('menu-end').click();
    await h.getByTestId('confirm-ok').click();
    await Promise.all([waitRoute(h, 'results'), waitRoute(g, 'results')]);
    for (const p of [h, g]) {
      const rows = p.getByTestId('results-row');
      await expect(rows).toHaveCount(2);
      const table = await rows.evaluateAll((trs) =>
        trs.map((tr) => {
          const cells = Array.from(tr.querySelectorAll('td'), (td) => td.textContent?.trim() ?? '');
          return { name: tr.querySelector('.res-name')?.textContent ?? '', kills: cells[2], deaths: cells[3] };
        }),
      );
      expect(table).toEqual([
        { name: HOST, kills: '1', deaths: '0' },
        { name: GUEST, kills: '0', deaths: '1' },
      ]);
    }
    await expect(h.getByTestId('results-title')).toHaveText(/you win/i);
    await expect(g.getByTestId('results-title')).toHaveText(new RegExp(`${HOST} wins`, 'i'));
    await expect(h.getByTestId('results-back')).toBeVisible();
    await expect(g.getByTestId('results-waiting')).toBeVisible();
    await h.waitForTimeout(400);
    await screenshot(h, 'results.png');

    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});
