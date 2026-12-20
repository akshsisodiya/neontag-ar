// Practice mode (offline, no server room): every detected person is a training dummy with a nameplate;
// firing at it reduces its health, five pistol torso hits eliminate it and it respawns. Practice drones are switched
// off here (practice-drones.spec.ts covers them).
import { expect, test } from '@playwright/test';
import { LANDSCAPE, closePlayers, debug, expectNoErrors, launchPlayer, openHome, pressFire, screenshot, waitForDebug, waitRoute, type Player } from './helpers';

test('practice: dummy nameplate, hits reduce its HP', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('solo', 'solo_landscape', LANDSCAPE);
    const page = player.page;
    // People only: no practice drones (drone 1 starts at the crosshair and would take the aim). See practice-drones.spec.ts.
    await page.addInitScript(() => {
      const w = window as unknown as { __neontag?: Record<string, unknown> };
      w.__neontag = { ...(w.__neontag ?? {}), practiceOptions: { drones: 0, bonus: false } };
    });
    await openHome(player, 'Solo');
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');

    const ready = await waitForDebug(
      page,
      (s) => s.mode === 'practice' && s.firingAllowed && s.targets.some((t) => t.relation === 'dummy' && t.aimed),
      'a dummy is under the crosshair',
      90_000,
    );
    const dummy = ready.targets.find((t) => t.relation === 'dummy' && t.aimed)!;
    expect(dummy.name).toMatch(/^DUMMY \d+$/);
    expect(dummy.health).toBe(100);
    expect(dummy.headTop.y).toBeLessThan(ready.screen.h / 2);
    expect(ready.inWorker).not.toBeNull();
    // The rolling detection rate needs a few frames before it is reported.
    await waitForDebug(page, (s) => s.visionFps > 0, 'vision fps is reported', 10_000);

    // One pistol shot at the torso: 100 -> 80.
    await pressFire(page);
    const hit = await waitForDebug(
      page,
      (s) => s.targets.some((t) => t.playerId === dummy.playerId && t.health < 100),
      'the dummy loses health',
      10_000,
    );
    expect(hit.targets.find((t) => t.playerId === dummy.playerId)!.health).toBe(80);
    expect(hit.practice).toMatchObject({ shots: 1, hits: 1 });
    expect(hit.hitsConfirmed).toBe(1);
    expect(hit.ammo).toBe(11);
    await page.waitForTimeout(150); // let the damage number rise a little
    await screenshot(page, 'practice.png');
    await expect(page.getByTestId('hud-practice')).toBeVisible();

    // Keep firing (one press per shot: the pistol is semi-automatic) until the dummy is eliminated: 5 torso hits.
    let presses = 1;
    for (;;) {
      await page.waitForTimeout(320); // Volt Pistol fire interval is 280 ms
      if (((await debug(page))?.practice?.kills ?? 0) >= 1) break;
      expect(presses, 'too many presses without eliminating the dummy').toBeLessThan(12);
      await waitForDebug(page, (st) => st.targets.some((t) => t.playerId === dummy.playerId && t.aimed), 'still aimed at the dummy');
      await pressFire(page);
      presses++;
    }
    const dead = await waitForDebug(page, (s) => (s.practice?.kills ?? 0) === 1, 'the dummy is eliminated');
    expect(dead.practice?.hits).toBe(5);
    expect(dead.targets.find((t) => t.playerId === dummy.playerId)?.alive).toBe(false);
    // Practice dummies respawn after 3 s.
    await waitForDebug(page, (s) => s.targets.some((t) => t.relation === 'dummy' && t.alive && t.health === 100), 'the dummy respawns', 15_000);

    await page.getByTestId('hud-exit').click();
    await waitRoute(page, 'home');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});
