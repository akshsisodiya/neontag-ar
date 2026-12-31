// Matches in a public place (ADR-0044), the default: colours only suggest a name. The host's camera shows one person; nothing is
// drawn on them until the host answers "Bob?" with a press on FIRE, which does not shoot. The fake phones cannot make the person
// in the video move with a phone, so names by movement are covered by unit tests; here the data has to arrive.
import { expect, test, type Page } from '@playwright/test';
import {
  LANDSCAPE,
  SMALL_LANDSCAPE,
  closePlayers,
  closeSheet,
  createRoom,
  debug,
  expectNoErrors,
  joinRoom,
  launchPlayer,
  myPlayerId,
  pressFire,
  screenshot,
  setPlace,
  startMatch,
  waitForDebug,
  waitRoute,
  type GameDebugState,
  type Player,
} from './helpers';

const HOST = 'Alice';
const GUEST = 'Bob';

interface FakeMotion {
  __asked: number;
}

/** A phone that asks for motion access inside a tap, like an iPhone; 'granted' then delivers a slowly swaying phone. */
async function fakeMotion(page: Page, answer: 'granted' | 'denied'): Promise<void> {
  await page.addInitScript((a) => {
    const w = window as unknown as FakeMotion;
    w.__asked = 0;
    let on = false;
    Object.defineProperty(ScreenOrientation.prototype, 'angle', { configurable: true, get: () => 90 });
    (DeviceOrientationEvent as unknown as { requestPermission: () => Promise<string> }).requestPermission = () => {
      w.__asked++;
      on = a === 'granted';
      return Promise.resolve(a);
    };
    setInterval(() => {
      if (!on) return;
      const t = performance.now() / 1000;
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 90 + 20 * Math.sin(t), beta: 5 * Math.sin(t * 1.7), gamma: -80, absolute: false }));
    }, 16);
  }, answer);
}

const asked = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as FakeMotion).__asked);

/** Nobody has a name and nothing is drawn on anybody. */
function expectStranger(s: GameDebugState): void {
  expect(s.tracks.length).toBeGreaterThan(0);
  expect(s.tracks.every((t) => t.playerId === null)).toBe(true);
  expect(s.drawn).toBe(0);
}

test('public place: "Bob?" is confirmed with FIRE without a shot, then shots hit; movement is shared during the match', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    guest = await launchPlayer('guest', 'empty_room', SMALL_LANDSCAPE);
    const h = host.page;
    const g = guest.page;
    await fakeMotion(g, 'granted');
    const code = await createRoom(host, HOST);
    await joinRoom(guest, GUEST, code);
    expect(await asked(g)).toBe(1); // inside the tap on Join
    const guestId = await myPlayerId(g);

    // ---- Lobby: public by default, everybody sees it and what it means ------------------------------------------
    for (const p of [h, g]) {
      await expect(p.getByTestId('lobby-settings-summary')).toContainText('Public place');
      await p.getByTestId('lobby-settings-edit').click();
      await expect(p.getByTestId('lobby-place-note')).toContainText('Shots at anybody else do not count');
      await closeSheet(p);
      await expect(p.getByTestId('lobby-motion')).toBeVisible();
    }
    await expect(g.getByTestId('lobby-motion')).toContainText('Allowed');
    await g.getByTestId('lobby-motion').click();
    await expect(g.getByTestId('lobby-motion-text')).toContainText('never stored');
    await closeSheet(g);
    await g.getByTestId('lobby-ready').click();
    const guestRow = h.locator(`[data-testid=lobby-player][data-player-id="${guestId}"]`);
    await expect(guestRow.getByTestId('lobby-player-ready')).toHaveText('Ready');
    await expect(guestRow.getByTestId('lobby-player-tap')).toBeHidden(); // its phone shares movement
    expect(await asked(g)).toBe(1); // not asked twice
    await h.setViewportSize(SMALL_LANDSCAPE);
    await h.getByTestId('lobby-settings-edit').click();
    await h.getByTestId('lobby-setting-place').scrollIntoViewIfNeeded();
    await h.waitForTimeout(300);
    await screenshot(h, 'public-lobby-568x320.png');
    await closeSheet(h);
    await h.setViewportSize(LANDSCAPE);

    // ---- Countdown: the hint on the phone that has sensors ----------------------------------------------------------
    await startMatch(h);
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await expect(g.getByTestId('hud-countdown')).toContainText('Hold your phone up and tilt it for 2 seconds');
    await waitForDebug(g, (s) => s.overlay === null, 'the camera runs on the guest', 60_000);
    if ((await debug(g))!.phase === 'countdown') await screenshot(g, 'public-countdown-568x320.png');

    // ---- A person, but no name: only the question ------------------------------------------------------------------
    await waitForDebug(h, (s) => s.phase === 'playing', 'the match runs', 20_000);
    const ask = await waitForDebug(h, (s) => s.firingAllowed && s.prompt?.playerId === guestId, 'the host is asked "Bob?"', 90_000);
    expectStranger(ask);
    expect(ask).toMatchObject({ place: 'public', crosshair: 'unnamed', shotsFired: 0 });
    await expect(h.getByTestId('hud-ask')).toContainText(`${GUEST}?`);
    await expect(h.getByTestId('hud-fire')).toContainText('YES');
    await expect(h.getByTestId('hud-countdown')).toBeHidden();
    await h.waitForTimeout(300);
    await screenshot(h, 'public-ask.png');
    await h.setViewportSize(SMALL_LANDSCAPE);
    await waitForDebug(h, (s) => s.screen.w === SMALL_LANDSCAPE.width && s.prompt?.playerId === guestId, 'asked on the small phone too');
    await h.waitForTimeout(300);
    await screenshot(h, 'public-ask-568x320.png');
    await h.setViewportSize(LANDSCAPE);
    await waitForDebug(h, (s) => s.screen.w === LANDSCAPE.width && s.prompt?.playerId === guestId, 'still asked');

    // ---- FIRE, held for a second: confirms, does not shoot ------------------------------------------------------------
    await h.waitForTimeout(500);
    await pressFire(h, 1000);
    const named = await waitForDebug(h, (s) => s.tracks.some((t) => t.playerId === guestId && t.aimed), 'Bob has his name', 5_000);
    expect(named.shotsFired).toBe(0);
    expect(named.ammo).toBe(ask.ammo);
    expect(named.prompt).toBeNull();
    expect(named.drawn).toBe(1);
    expect(named.crosshair).toBe('enemy');
    await expect(h.getByTestId('hud-fire')).toContainText('FIRE');

    // ---- A yes by mistake can be taken back for a few seconds; here it was right ------------------------------------------
    expect(named.undo?.playerId).toBe(guestId);
    await expect(h.getByTestId('hud-ask')).toHaveText(GUEST);
    await h.waitForTimeout(300);
    await screenshot(h, 'public-named.png');

    // ---- The next press shoots and hits ------------------------------------------------------------------------------
    for (let i = 0; i < 6 && (await debug(g))!.myHealth === 100; i++) {
      await waitForDebug(h, (s) => s.firingAllowed && s.tracks.some((t) => t.playerId === guestId && t.aimed), 'the host aims at Bob');
      await pressFire(h);
      await h.waitForTimeout(450);
    }
    await waitForDebug(g, (s) => s.myHealth < 100, 'Bob was hit', 10_000);

    // ---- Movement: Bob's phone sends, Alice's receives ----------------------------------------------------------------
    await waitForDebug(g, (s) => (s.movement?.sent ?? 0) > 3, 'the guest sends movement', 10_000);
    await waitForDebug(h, (s) => (s.movement?.received ?? 0) > 3, 'the host receives it', 10_000);
    expect((await debug(h))!.movement!.sent).toBe(0); // no sensors here

    // ---- After the match: the host changes the place, names come back without a question --------------------------------
    await h.getByTestId('hud-menu').click();
    await h.getByTestId('menu-end').click();
    await h.getByTestId('confirm-ok').click();
    await waitRoute(h, 'results');
    await h.getByTestId('results-back').click();
    await Promise.all([waitRoute(h, 'lobby'), waitRoute(g, 'lobby')]);
    await setPlace(h, 'private');
    await expect(g.getByTestId('lobby-motion')).toBeHidden();
    await startMatch(h);
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    const again = await waitForDebug(h, (s) => s.phase === 'playing' && s.tracks.some((t) => t.playerId === guestId), 'the name without a question', 60_000);
    expect(again.place).toBe('private');
    expect((await debug(g))!.movement!.sent).toBe(0);
    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});

test('public place, motion refused: not asked again, marked in the lobby, playable by tap; "not Bob" and shots at strangers miss', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    guest = await launchPlayer('guest', 'empty_room', LANDSCAPE);
    const h = host.page;
    const g = guest.page;
    await fakeMotion(g, 'denied');
    const code = await createRoom(host, HOST);
    await joinRoom(guest, GUEST, code);
    expect(await asked(g)).toBe(1);
    const guestId = await myPlayerId(g);
    await expect(g.getByTestId('lobby-motion')).toContainText('Motion off');
    await g.getByTestId('lobby-motion').click();
    await expect(g.getByTestId('lobby-motion-text')).toContainText('the others confirm you with a tap');
    await expect(g.getByTestId('lobby-motion-allow')).toBeVisible();
    await closeSheet(g);
    await g.getByTestId('lobby-ready').click();
    const guestRow = h.locator(`[data-testid=lobby-player][data-player-id="${guestId}"]`);
    await expect(guestRow.getByTestId('lobby-player-tap')).toBeVisible();
    // The host has no Ready and no sensors here: marked after a moment for the guest; the host's own phone says it on the Motion button.
    const hostId = await myPlayerId(h);
    await expect(g.locator(`[data-testid=lobby-player][data-player-id="${hostId}"]`).getByTestId('lobby-player-tap')).toBeVisible();
    await expect(h.getByTestId('lobby-motion')).toContainText('Not asked yet');
    // Remembered after a reload, and Ready does not ask again.
    await g.reload();
    await waitRoute(g, 'lobby');
    await g.getByTestId('lobby-ready').click();
    await expect(guestRow.getByTestId('lobby-player-ready')).toHaveText('Ready');
    expect(await asked(g)).toBe(0);
    await g.waitForTimeout(300);
    await screenshot(g, 'public-lobby-refused.png');

    await startMatch(h);
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await expect(g.getByTestId('hud-countdown')).toContainText('GET READY');
    await waitForDebug(h, (s) => s.firingAllowed && s.prompt?.playerId === guestId, 'the host is asked "Bob?"', 90_000);
    // A yes by mistake, taken back with ✕.
    await h.waitForTimeout(500);
    await h.keyboard.press('Space');
    await waitForDebug(h, (s) => s.undo?.playerId === guestId && s.drawn === 1 && s.shotsFired === 0, 'Bob has his name, by mistake', 5_000);
    // "Not Bob": the question goes away for this person; a shot is a miss and shows nothing on them.
    await h.getByTestId('hud-ask-no').click();
    await expect(h.getByTestId('hud-ask')).toBeHidden();
    await h.waitForTimeout(500);
    const no = await waitForDebug(h, (s) => s.crosshair === 'unnamed', 'the ring on somebody without a name');
    expect(no.prompt).toBeNull();
    expectStranger(no);
    await expect(h.getByTestId('hud-countdown')).toBeHidden();
    await screenshot(h, 'public-stranger.png');
    await h.keyboard.press('Space');
    const missed = await waitForDebug(h, (s) => s.shotsFired === 1 && s.pendingShots === 0, 'the shot was answered', 10_000);
    expect(missed.hitsConfirmed).toBe(0);
    expectStranger(missed);
    expect((await debug(g))!).toMatchObject({ myHealth: 100, movement: { sent: 0, received: 0 } });
    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});
