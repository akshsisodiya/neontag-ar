// Two players against the real game server: create + join by code, lobby (the host picks the match length up front,
// the guest sees it; layout at three landscape phone sizes), start, countdown (the HUD clock starts at the chosen
// length), the host sees the guest's nameplate over the fake-camera person, fires until the guest is eliminated, the guest respawns, both
// kill feeds show the kill, the host ends the match and both see the results.
import { expect, test, type Page } from '@playwright/test';
import {
  LANDSCAPE,
  SMALL_LANDSCAPE,
  claimBonus,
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
  setPlace,
  waitForDebug,
  waitRoute,
  type GameDebugState,
  type Player,
} from './helpers';

const HOST = 'Alice';
const GUEST = 'Bob';

/** Lobby screenshots at the landscape phone sizes the layout is checked at (ADR-0033); 844×390 keeps the old name. */
const LOBBY_SIZES = [
  { width: 568, height: 320, suffix: '-568x320' },
  { width: 667, height: 375, suffix: '-667x375' },
  { width: LANDSCAPE.width, height: LANDSCAPE.height, suffix: '' },
] as const;

/** The HUD match clock "m:ss" in seconds. */
async function hudClockSec(page: Page): Promise<number> {
  const text = (await page.getByTestId('hud-timer').textContent()) ?? '';
  const m = /^(\d+):(\d\d)$/.exec(text.trim());
  if (!m) throw new Error(`unexpected HUD clock "${text}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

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

    // ---- Match length (issue #53): the host picks it up front in one tap, the guest sees it ---------------------
    const picker = h.getByTestId('lobby-length-picker');
    await expect(picker).toBeVisible(); // no Edit tap needed
    await expect(picker.getByRole('radio', { name: '5 min' })).toHaveAttribute('aria-checked', 'true'); // default
    await expect(g.getByTestId('lobby-length-picker')).toBeHidden();
    await expect(g.getByTestId('lobby-length-value')).toHaveText('5 min');
    await expect(h.getByTestId('lobby-length-value')).toBeHidden();
    await picker.getByRole('radio', { name: '10 min' }).click();
    await expect(g.getByTestId('lobby-length-value')).toHaveText('10 min');
    await expect(picker.getByRole('radio', { name: '10 min' })).toHaveAttribute('aria-checked', 'true');
    await expect(h.getByTestId('lobby-settings')).toContainText('best after 10 min'); // the rule note follows at once
    // Keyboard (radio-group pattern): arrow keys change the length and focus follows the selection.
    await h.keyboard.press('ArrowLeft');
    await expect(picker.getByRole('radio', { name: '5 min' })).toBeFocused();
    await expect(g.getByTestId('lobby-length-value')).toHaveText('5 min');
    await h.keyboard.press('ArrowRight');
    await expect(picker.getByRole('radio', { name: '10 min' })).toBeFocused();
    await expect(picker.getByRole('radio', { name: '10 min' })).toHaveAttribute('aria-checked', 'true');
    await expect(g.getByTestId('lobby-length-value')).toHaveText('10 min');
    // The other settings stay behind Edit; the length is not repeated there.
    await h.getByTestId('lobby-settings-edit').click();
    await expect(h.getByTestId('lobby-setting-killLimit')).toBeVisible();
    await expect(h.getByTestId('lobby-setting-durationSec')).toHaveCount(0);
    await h.getByTestId('lobby-settings-edit').click();
    await expect(h.getByTestId('lobby-setting-killLimit')).toBeHidden();

    // ---- Lobby layout at the landscape phone sizes: the length card and Start fit, nothing sideways ----------------
    for (const size of LOBBY_SIZES) {
      for (const p of [h, g]) {
        await p.setViewportSize({ width: size.width, height: size.height });
        await p.evaluate(() => window.scrollTo(0, 0));
      }
      await h.waitForTimeout(400); // screen entrance animation / relayout
      for (const p of [h, g]) {
        const [scrollW, innerW] = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
        expect(scrollW, `no sideways overflow at ${size.width}×${size.height}`).toBeLessThanOrEqual(innerW);
        const card = await p.getByTestId('lobby-length').boundingBox();
        expect(card, 'match length card').not.toBeNull();
        expect(card!.x + card!.width).toBeLessThanOrEqual(size.width);
      }
      // Every option is a full-size tap target inside the card.
      for (const opt of await picker.getByRole('radio').all()) {
        const b = await opt.boundingBox();
        expect(b!.height).toBeGreaterThanOrEqual(44);
        expect(b!.x + b!.width).toBeLessThanOrEqual(size.width);
      }
      const start = await h.getByTestId('lobby-start').boundingBox();
      expect(start!.y + start!.height).toBeLessThanOrEqual(size.height); // sticky Start stays on screen
      // Up front at every size, without scrolling: above the players (two columns, >= 640 px) or first, compact,
      // above the room code (one column, 568 px) — and clear of the sticky Start / Ready footer.
      for (const p of [h, g]) {
        const card = p.getByTestId('lobby-length');
        await expect(card).toBeInViewport({ ratio: 1 });
        const box = (await card.boundingBox())!;
        const foot = (await p.locator('.scr--lobby .scr-actions').boundingBox())!;
        expect(box.y + box.height, `length card above the footer at ${size.width}×${size.height}`).toBeLessThanOrEqual(foot.y);
        expect(await p.evaluate(() => window.scrollY)).toBe(0);
      }
      await h.waitForTimeout(150);
      await screenshot(h, `lobby-host${size.suffix}.png`);
      await screenshot(g, `lobby-guest${size.suffix}.png`);
    }

    // Names by outfit colour alone, as before; the public place has its own spec (public-place.spec.ts).
    await setPlace(h, 'private');
    await expect(g.getByTestId('lobby-settings-summary')).toContainText('Only players here');

    // ---- Start + countdown ---------------------------------------------------------------------------------
    await h.getByTestId('lobby-start').click();
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await expect(h.getByTestId('hud-countdown')).toBeVisible();
    await waitForDebug(h, (s) => s.phase === 'countdown' || s.phase === 'playing', 'host game screen sees the match');
    await waitForDebug(h, (s) => s.phase === 'playing', 'countdown ends on the host', 15_000);
    await waitForDebug(g, (s) => s.phase === 'playing', 'countdown ends on the guest', 15_000);
    // The HUD clock starts at the length the host picked (10 min), on both phones.
    for (const p of [h, g]) {
      await expect(p.getByTestId('hud-timer')).toBeVisible();
      const sec = await hudClockSec(p);
      expect(sec).toBeLessThanOrEqual(600);
      expect(sec).toBeGreaterThan(600 - 20);
    }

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
        trs.map((tr) => ({
          name: tr.querySelector('.res-name')?.textContent ?? '',
          kills: tr.querySelector('.res-table__k')?.textContent ?? '',
          deaths: tr.querySelector('.res-table__d')?.textContent ?? '',
          score: tr.querySelector('.res-score')?.textContent ?? '',
        })),
      );
      // Bonus targets are on by default (ADR-0034): the table ranks by score (100 per kill, 25 per bonus).
      expect(table).toEqual([
        { name: HOST, kills: '1', deaths: '0', score: '100' },
        { name: GUEST, kills: '0', deaths: '1', score: '0' },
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

// Bonus targets (ADR-0034), with the E2E test hooks (playwright.config.ts): targets appear 1.5 s into the match and
// 2 s after the previous one ended, and the rewards alternate weapon, shield, weapon, ... per player. Alice sees an
// empty room (nobody in front of her target), Bob sees a person (Alice).
test('bonus targets: the nova survives a reload; a claimed shield blocks damage, shows on the nameplate, scores; the host can turn them off', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'empty_room', LANDSCAPE);
    guest = await launchPlayer('guest', 'solo_landscape', LANDSCAPE);
    const h = host.page;
    const g = guest.page;
    const code = await createRoom(host, HOST);
    await joinRoom(guest, GUEST, code);
    const hostId = await myPlayerId(h);
    await expect(h.getByTestId('lobby-settings')).toContainText('First to 1000 points (100 per kill, 25 per bonus)');
    await expect(h.getByTestId('lobby-settings-summary')).toContainText('Bonus targets');
    await setPlace(h, 'private');
    await h.getByTestId('lobby-start').click();
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await waitForDebug(h, (s) => s.phase === 'playing' && s.firingAllowed && s.bonuses, 'host plays with bonus targets', 30_000);

    // ---- Alice claims her first target: the Nova Cannon ------------------------------------------------------
    let claims = 1;
    const first = await claimBonus(h, claims, 30_000);
    expect(first.rewards.bonusPoints).toBe(25);
    await waitForDebug(h, (s) => s.weapon === 'nova' && s.rewards.weaponSpecial === 'nova', 'host holds the nova', 5_000);

    // ---- A reload within the reconnect grace resumes the match: the nova comes back with the server's charges -----
    await h.reload();
    await waitRoute(h, 'game', 60_000);
    const resumed = await waitForDebug(
      h,
      (s) => s.phase === 'playing' && s.rewards.special !== null && s.rewards.weaponSpecial === 'nova',
      'the nova is back after the reload',
      14_000,
    );
    expect(resumed.rewards.special).toMatchObject({ weapon: 'nova', charges: 6 });
    expect(resumed.rewards.bonusClaims).toBe(1);
    await expect(h.getByTestId('hud-weapon')).toContainText(/nova cannon/i);
    await expect(h.getByTestId('hud-pips')).toHaveText('◆◆◆◆◆◆');
    await waitForDebug(h, (s) => s.firingAllowed, 'Alice can fire again after the reload', 60_000);

    // ---- Alice claims the shield (the forced rewards alternate weapon / shield) ---------------------------------
    const claimShield = async (): Promise<void> => {
      claims++;
      if (claims % 2 === 1) {
        await claimBonus(h, claims, 30_000); // a weapon: the next one is the shield
        claims++;
      }
      await claimBonus(h, claims, 30_000);
      await waitForDebug(h, (s) => s.rewards.shield !== null && s.rewards.shield.hp === 50, 'host has a fresh shield', 5_000);
    };
    await claimShield();
    const shielded = (await debug(h))!;
    expect(shielded.rewards.bonusPoints).toBe(25 * claims);
    expect(shielded.rewards.shield).toMatchObject({ hp: 50, max: 50 });
    await expect(h.getByTestId('hud-shield')).toHaveText(/^◇ (10|9|8)s$/);
    await expect(h.getByTestId('hud-shield-bar')).toBeVisible();
    await expect(h.getByTestId('hud-bonus-points')).toHaveText(`◆ ${25 * claims}`);

    // ---- Bob sees it on Alice's nameplate and shoots her: the shield takes the hit ---------------------------------
    // The shield lasts 10 s from the claim: on a slow runner it can run out before Bob lands a hit. Then Alice claims
    // a fresh one (at most twice) and Bob tries again.
    const aimedShielded = (s: GameDebugState): boolean =>
      s.firingAllowed && s.targets.some((t) => t.playerId === hostId && t.aimed && t.shield);
    let absorbed = false;
    for (let round = 0; round < 3 && !absorbed; round++) {
      if (round > 0) await claimShield();
      await waitForDebug(g, aimedShielded, 'guest aims at the shielded host', 60_000);
      if (round === 0) {
        await g.waitForTimeout(200);
        await screenshot(g, 'match-shield-nameplate.png');
      }
      for (let i = 0; i < 6 && !absorbed; i++) {
        let before: GameDebugState;
        try {
          before = await waitForDebug(g, aimedShielded, 'guest still aims at the shielded host', 4_000);
        } catch {
          break; // the shield ran out (or Bob lost the aim): next round
        }
        await pressFire(g);
        const after = await waitForDebug(g, (s) => s.lastShotSeq > before.lastShotSeq && s.pendingShots === 0, 'shot confirmed', 10_000);
        absorbed = after.hitsConfirmed > before.hitsConfirmed;
        if (!absorbed) await g.waitForTimeout(320);
      }
    }
    expect(absorbed, 'a guest shot hit the shielded host').toBe(true);
    const hit = await waitForDebug(h, (s) => s.rewards.shield === null || s.rewards.shield.hp < 50, 'the shield absorbed the hit', 5_000);
    expect(hit.myHealth).toBe(100); // a pistol hit (20 torso / 34 head / 14 limb) is all absorbed
    await expect(h.getByTestId('hud-notices')).toContainText('◇');

    // ---- Results: SCORE with the claims count ----------------------------------------------------------------
    // Alice's reload handed the host role to Bob (host migration on disconnect; she resumed as a player).
    const boss = g;
    await boss.getByTestId('hud-menu').click();
    await boss.getByTestId('menu-end').click();
    await boss.getByTestId('confirm-ok').click();
    await Promise.all([waitRoute(h, 'results'), waitRoute(g, 'results')]);
    const hostRow = h.getByTestId('results-row').filter({ hasText: HOST });
    await expect(hostRow.getByTestId('results-score')).toHaveText(new RegExp(`^${25 * claims}\\s*◆${claims}$`));
    await expect(g.getByTestId('results-row').filter({ hasText: HOST }).getByTestId('results-score')).toContainText(`◆${claims}`);

    // ---- The host turns bonus targets off: no bonus target in the next match ---------------------------------------
    await boss.getByTestId('results-back').click();
    await Promise.all([waitRoute(h, 'lobby'), waitRoute(g, 'lobby')]);
    await boss.getByTestId('lobby-settings-edit').click();
    const bonusRow = boss.getByTestId('lobby-setting-bonuses');
    await expect(bonusRow.getByRole('radio', { name: 'On' })).toHaveAttribute('aria-checked', 'true');
    await bonusRow.getByRole('radio', { name: 'Off' }).click();
    await expect(h.getByTestId('lobby-settings-summary')).toContainText('No bonuses');
    await expect(h.getByTestId('lobby-settings')).toContainText('First to 10 kills');
    await expect(bonusRow.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
    // The new row fits the host's settings panel on the smallest landscape phone.
    await boss.setViewportSize(SMALL_LANDSCAPE);
    await bonusRow.scrollIntoViewIfNeeded();
    await boss.waitForTimeout(300);
    const row = (await bonusRow.boundingBox())!;
    expect(row.x + row.width).toBeLessThanOrEqual(SMALL_LANDSCAPE.width);
    await screenshot(boss, 'lobby-host-bonus-setting-568x320.png');
    await boss.setViewportSize(LANDSCAPE);
    await boss.getByTestId('lobby-start').click();
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await waitForDebug(h, (s) => s.phase === 'playing', 'second match plays', 30_000);
    await h.waitForTimeout(3_000);
    for (const p of [h, g]) {
      const s = await debug(p);
      expect(s?.bonuses).toBe(false);
      expect(s?.bonus).toBeNull();
      expect(s?.rewards.bonusClaims).toBe(0);
    }

    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});

test('host handover: the new host gets the match-length picker', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'empty_room', SMALL_LANDSCAPE);
    guest = await launchPlayer('guest', 'empty_room', SMALL_LANDSCAPE);
    const h = host.page;
    const g = guest.page;
    const code = await createRoom(host, HOST);
    await joinRoom(guest, GUEST, code);
    await h.getByTestId('lobby-length-picker').getByRole('radio', { name: '3 min' }).click();
    await expect(g.getByTestId('lobby-length-value')).toHaveText('3 min');
    await expect(g.getByTestId('lobby-length-picker')).toBeHidden();

    await h.getByTestId('lobby-leave').click();
    await waitRoute(h, 'home');
    // Bob is the host now: the picker (keeping the chosen length) replaces the read-only value.
    const picker = g.getByTestId('lobby-length-picker');
    await expect(picker).toBeVisible();
    await expect(g.getByTestId('lobby-length-value')).toBeHidden();
    await expect(picker.getByRole('radio', { name: '3 min' })).toHaveAttribute('aria-checked', 'true');
    await picker.getByRole('radio', { name: '2 min' }).click();
    await expect(picker.getByRole('radio', { name: '2 min' })).toHaveAttribute('aria-checked', 'true');
    await expect(g.getByTestId('lobby-settings')).toContainText('best after 2 min');

    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});
