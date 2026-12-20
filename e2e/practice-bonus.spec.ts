// Bonus targets in practice (ADR-0034): with practice timing shortened, a bonus target appears, the test moves it
// under the crosshair (screen mode; `__neontag.centerBonus()`), one shot claims it and the Nova Cannon fills the
// weapon panel (gold name, pips, time bar); the next target is claimed the way a player without motion sensors
// does it — no centring: its sweep brings it under the fixed crosshair and the page fires when the crosshair turns
// gold — and gives the shield once as a preview (pearl overlay, "◇ 10s", a "IN MATCHES" note); the exclusive weapon
// runs out on its clock and the regular weapon comes back. An empty room: nobody stands in front of the bonus target
// (a person would always win the aim).
import { expect, test } from '@playwright/test';
import { LANDSCAPE, SMALL_LANDSCAPE, centerBonus, claimBonus, claimBonusBySweep, closePlayers, debug, expectNoErrors, launchPlayer, openHome, screenshot, waitForDebug, waitRoute, type Player } from './helpers';

test('practice bonus targets: nova cannon, shield, the weapon expires', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('solo', 'empty_room', LANDSCAPE);
    const page = player.page;
    await page.addInitScript(() => {
      const w = window as unknown as { __neontag?: Record<string, unknown> };
      w.__neontag = { ...(w.__neontag ?? {}), practiceOptions: { drones: 0, bonus: { firstMs: 500, intervalMs: 1500, rewards: ['weapon', 'shield'] } } };
    });
    await openHome(player, 'Solo');
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    await waitForDebug(page, (s) => s.mode === 'practice' && s.firingAllowed && s.bonuses, 'practice with bonus targets', 90_000);

    // ---- First target: centred under the crosshair, gold "◆ BONUS" lock --------------------------------------
    await waitForDebug(page, (s) => s.bonus !== null && s.bonus.hittable, 'the first bonus target is claimable', 30_000);
    expect(await centerBonus(page)).toBe(true);
    const aimed = await waitForDebug(page, (s) => s.bonus !== null && s.bonus.aimed, 'crosshair on the bonus target', 5_000);
    expect(aimed.bonus!.world).toBe(false);
    expect(Math.abs(aimed.bonus!.x - aimed.screen.w / 2)).toBeLessThan(2);
    await page.waitForTimeout(200);
    await screenshot(page, 'practice-bonus-cache.png');

    // ---- Claim: the Nova Cannon (first practice reward) ---------------------------------------------------------
    await claimBonus(page, 1);
    const nova = await waitForDebug(page, (s) => s.weapon === 'nova' && s.rewards.weaponSpecial === 'nova', 'the nova cannon is selected', 5_000);
    expect(nova.rewards.special).toMatchObject({ weapon: 'nova', charges: 6 });
    expect(nova.rewards.bonusPoints).toBe(25);
    expect(nova.bonus).toBeNull();
    await expect(page.getByTestId('hud-weapon')).toContainText(/nova cannon/i);
    await expect(page.getByTestId('hud-pips')).toHaveText('◆◆◆◆◆◆');
    await expect(page.getByTestId('hud-reward')).toContainText('NOVA CANNON');
    await expect(page.getByTestId('hud-practice-bonus')).toHaveText('◆ 25');
    await page.waitForTimeout(400); // the weapon switch animation
    await screenshot(page, 'practice-nova-panel.png');

    // The smallest landscape phone: the weapon panel, SWITCH and FIRE still fit, nothing overlaps the centre.
    await page.setViewportSize(SMALL_LANDSCAPE);
    await page.waitForTimeout(400);
    const panel = (await page.getByTestId('hud-weapon').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.y + panel.height).toBeLessThanOrEqual(SMALL_LANDSCAPE.height);
    const fire = (await page.getByTestId('hud-fire').boundingBox())!;
    expect(fire.x + fire.width).toBeLessThanOrEqual(SMALL_LANDSCAPE.width);
    expect(panel.x + panel.width).toBeLessThanOrEqual(fire.x);
    await screenshot(page, 'practice-nova-panel-568x320.png');
    await page.setViewportSize(LANDSCAPE);
    await page.waitForTimeout(300);

    // ---- Second target: claimed by its sweep (no centring), the shield (the claim shot is fired with the nova) -----
    await waitForDebug(page, (s) => s.bonus !== null && !s.bonus.world, 'the second bonus target (screen mode)', 30_000);
    await claimBonusBySweep(page, 2);
    const shield = await waitForDebug(page, (s) => s.rewards.shield !== null, 'the shield is up', 5_000);
    expect(shield.rewards.shield).toMatchObject({ hp: 50, max: 50 });
    expect(shield.rewards.bonusPoints).toBe(50);
    await expect(page.getByTestId('hud-practice-bonus')).toHaveText('◆ 50');
    await expect(page.getByTestId('hud-shield')).toHaveText(/^◇ (10|9)s$/);
    // Nothing in practice can damage the player: the shield is labelled as a preview of the match reward.
    await expect(page.getByTestId('hud-notices')).toContainText('IN MATCHES');

    // ---- The exclusive weapon runs out on its clock (15 s): back to the pistol ----------------------------------
    // The weapon state lets go at `until`; the authority clears it after its latency grace (300 ms).
    const back = await waitForDebug(page, (s) => s.rewards.weaponSpecial === null && s.weapon === 'blaster' && s.rewards.special === null, 'the nova expires', 25_000);
    expect(back.rewards.special).toBeNull();
    await expect(page.getByTestId('hud-pips')).toBeHidden();
    await expect(page.getByTestId('hud-weapon')).toContainText(/volt pistol/i);
    expect((await debug(page))?.renderErrors).toBe(0);

    await page.getByTestId('hud-exit').click();
    await waitRoute(page, 'home');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});
