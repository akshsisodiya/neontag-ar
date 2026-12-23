// Game sprites (#66, ADR-0037): the match must not depend on them. With every image blocked the guns, drones and effects
// fall back to line art or stay away, and shooting, reloading, switching and claiming a bonus work as usual.
import { expect, test, type Page } from '@playwright/test';
import { LANDSCAPE, centerBonus, closePlayers, debug, launchPlayer, openHome, pressFire, waitForDebug, waitRoute, type Player } from './helpers';

/** Every sprite request fails; returns how many did so far. */
async function blockSprites(page: Page): Promise<() => number> {
  // No service worker: its precache would answer the retries of the blocked images.
  await page.addInitScript(() => {
    navigator.serviceWorker.register = () => Promise.reject(new Error('switched off by the test'));
  });
  let blocked = 0;
  await page.route('**/*.webp', (route) => {
    blocked++;
    return route.abort();
  });
  return () => blocked;
}

async function practiceOptions(page: Page, options: Record<string, unknown>): Promise<void> {
  await page.addInitScript((o) => {
    const w = window as unknown as { __neontag?: Record<string, unknown> };
    w.__neontag = { ...(w.__neontag ?? {}), practiceOptions: o };
  }, options);
}

/** The browser reports each blocked request itself; the app adds nothing. */
function expectOnlyBlocked(player: Player): void {
  expect(player.errors.filter((e) => !e.includes('Failed to load resource'))).toEqual([]);
}

test('graphics: a match works without any sprite', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('no-sprites', 'solo_landscape', LANDSCAPE);
    const page = player.page;
    const blocked = await blockSprites(page);
    await practiceOptions(page, { drones: 0, bonus: false });
    await openHome(player, 'Solo');
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    const aimed = await waitForDebug(page, (s) => s.firingAllowed && s.targets.some((t) => t.relation === 'dummy' && t.aimed), 'a dummy is under the crosshair', 90_000);
    const dummy = aimed.targets.find((t) => t.relation === 'dummy' && t.aimed)!;

    await pressFire(page);
    const hit = await waitForDebug(page, (s) => s.targets.some((t) => t.playerId === dummy.playerId && t.health < 100), 'the dummy loses health', 10_000);
    expect(hit.hitsConfirmed).toBe(1);
    await page.getByTestId('hud-reload').click();
    await waitForDebug(page, (s) => s.reloading, 'reloading');
    await waitForDebug(page, (s) => !s.reloading && s.ammo === s.magazine, 'reloaded', 10_000);
    for (const weapon of ['rifle', 'rail']) {
      await page.getByTestId('hud-switch').click();
      await waitForDebug(page, (s) => s.weapon === weapon && !s.switching, `switched to ${weapon}`, 10_000);
    }
    const shots = (await debug(page))!.shotsFired;
    await pressFire(page);
    const end = await waitForDebug(page, (s) => s.shotsFired > shots, 'the rail fires', 10_000);
    expect(end.renderErrors).toBe(0);
    expect(blocked()).toBeGreaterThan(40);
    expectOnlyBlocked(player);
  } finally {
    await closePlayers([player]);
  }
});

test('graphics: drones, the bonus crystal and the Nova Cannon work without any sprite', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('no-sprites-targets', 'empty_room', LANDSCAPE);
    const page = player.page;
    const blocked = await blockSprites(page);
    await practiceOptions(page, { drones: 1, bonus: { firstMs: 500, intervalMs: 1500, rewards: ['weapon'] } });
    await openHome(player, 'Solo');
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    await waitForDebug(page, (s) => s.firingAllowed && s.drones.some((d) => d.onScreen) && s.bonus !== null && s.bonus.hittable, 'a drone and the crystal are on screen', 90_000);
    expect(await centerBonus(page)).toBe(true);
    await page.waitForTimeout(200);
    // Line art in the middle of the screen: the sand edges of the crystal.
    const sand = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('.nt-game__fx')!;
      const n = Math.round(c.height * 0.3);
      const px = c.getContext('2d')!.getImageData(Math.round((c.width - n) / 2), Math.round((c.height - n) / 2), n, n).data;
      let count = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 120 && px[i] > 150 && px[i] - px[i + 2] > 40) count++;
      return count;
    });
    expect(sand).toBeGreaterThan(50);

    // The only drone hovers in front of the crosshair and wins the aim (ADR-0034): destroy it first.
    await expect(async () => {
      await pressFire(page);
      expect((await debug(page))!.drones[0].state).toBe('destroyed');
    }).toPass({ timeout: 30_000, intervals: [350] });
    await expect(async () => {
      if ((await debug(page))?.bonus) await centerBonus(page);
      await page.waitForTimeout(100);
      if ((await debug(page))?.bonus?.aimed) await pressFire(page);
      expect((await debug(page))!.rewards.bonusClaims).toBeGreaterThan(0);
    }).toPass({ timeout: 40_000, intervals: [350] });
    await waitForDebug(page, (s) => s.weapon === 'nova' && !s.switching, 'the Nova Cannon is selected', 5_000);
    const shots = (await debug(page))!.shotsFired;
    // A press within the fire interval of the claim shot does nothing.
    await expect(async () => {
      await pressFire(page);
      expect((await debug(page))!.shotsFired).toBeGreaterThan(shots);
    }).toPass({ timeout: 10_000, intervals: [400] });
    const end = await waitForDebug(page, (s) => s.drones.some((d) => d.onScreen), 'the drone is back', 10_000);
    expect(end.renderErrors).toBe(0);
    expect(blocked()).toBeGreaterThan(40);
    expectOnlyBlocked(player);
  } finally {
    await closePlayers([player]);
  }
});
