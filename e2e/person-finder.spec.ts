// The person detector (ADR-0062): somebody far away, whom the pose model alone never finds, is found and can be hit; and the game plays as
// before when the file cannot be loaded.
import { expect, test } from '@playwright/test';
import { LANDSCAPE, closePlayers, debug, expectNoErrors, launchPlayer, openHome, pressFire, waitForDebug, waitRoute, type Fixture, type Player } from './helpers';

const MODEL = /\/models\/efficientdet[^/]*\.tflite$/;

/** Practice with people only, no drones and bonus targets. `blocked`: the file cannot be loaded; without a service worker, whose requests would pass. */
async function practice(fixture: Fixture, blocked: boolean): Promise<{ player: Player; asked: () => number }> {
  const player = await launchPlayer('finder', fixture, LANDSCAPE, blocked ? { serviceWorkers: 'block' } : {});
  let n = 0;
  if (blocked) {
    await player.context.route(MODEL, (r) => {
      n++;
      return r.abort();
    });
  }
  await player.page.addInitScript(() => {
    const w = window as unknown as { __neontag?: Record<string, unknown> };
    w.__neontag = { ...(w.__neontag ?? {}), practiceOptions: { drones: 0, bonus: false } };
  });
  await openHome(player, 'Solo');
  await player.page.getByTestId('home-practice').click();
  await waitRoute(player.page, 'game');
  return { player, asked: () => n };
}

/** One shot at the person under the crosshair: 100 -> 80. */
async function shoot(player: Player): Promise<void> {
  await waitForDebug(player.page, (s) => s.firingAllowed && s.targets.some((t) => t.relation === 'dummy' && t.aimed), 'somebody is under the crosshair', 90_000);
  await pressFire(player.page);
  await waitForDebug(player.page, (s) => s.targets.some((t) => t.health === 80), 'the shot hits', 10_000);
}

test('somebody far away is found with the detector, and can be hit', async () => {
  let player: Player | undefined;
  try {
    ({ player } = await practice('far_landscape', false));
    const found = await waitForDebug(player.page, (s) => s.tracks.length === 1, 'the person is found', 90_000);
    expect(found.finder).not.toBeNull();
    expect(['crop', 'box']).toContain(found.tracks[0].foundBy);
    await shoot(player);
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('without the file the game plays with the pose model alone', async () => {
  let player: Player | undefined;
  let far: Player | undefined;
  try {
    const game = await practice('solo_landscape', true);
    player = game.player;
    await shoot(player);
    await expect.poll(game.asked, { message: 'the detector was asked for' }).toBeGreaterThan(0);
    const before = (await debug(player.page))!.detections;
    const later = await waitForDebug(player.page, (s) => s.detections > before + 20, 'detection goes on');
    expect(later.finder).toBeNull();
    expect(later.overlay).toBeNull();
    expect(later.errorKind).toBeNull();
    // Only the browser's own line about the blocked request, and Playwright's missing service worker.
    expect(player.errors.filter((e) => !/Failed to load resource|reading 'waiting'/.test(e))).toEqual([]);
    await closePlayers([player]);

    // The person of the other test is really one whom the pose model misses.
    far = (await practice('far_landscape', true)).player;
    const alone = await waitForDebug(far.page, (s) => s.detections > 40, 'pictures are analysed', 90_000);
    expect(alone.tracks).toEqual([]);
  } finally {
    await closePlayers([player, far]);
  }
});
