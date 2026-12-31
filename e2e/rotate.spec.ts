// Landscape-only app (ADR-0033, issue #52): a phone showing a portrait viewport gets a full-screen "Turn your phone
// sideways" prompt over the app (Android: with a "Play in landscape" button; iPhone: with the Control Center hint);
// desktop windows never get it. A match survives a portrait moment: the prompt covers the game, input pauses, the
// game and the room session go on, and everything works again once the phone is sideways.
import { devices, expect, test, type Page } from '@playwright/test';
import {
  BASE_URL,
  PORTRAIT,
  calibrationState,
  closePlayers,
  createRoom,
  debug,
  expectNoErrors,
  launchPlayer,
  lobbyNames,
  myPlayerId,
  openHome,
  pressFire,
  screenshot,
  setPlace,
  startMatch,
  waitForDebug,
  waitRoute,
  type Player,
} from './helpers';

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
/** An Android phone (touch, no hover); the viewport is given per test. */
const ANDROID = { userAgent: ANDROID_UA, isMobile: true, hasTouch: true } as const;
const ANDROID_PORTRAIT = { width: 360, height: 740 } as const;
const ANDROID_LANDSCAPE = { width: 740, height: 360 } as const;

/**
 * Turns the emulated phone. Buttons that start something enter fullscreen on Android (ADR-0033), and Chromium does
 * not resize a fullscreen window: leave fullscreen first (as the system does when the phone rotates).
 */
async function turn(page: Page, size: { width: number; height: number }): Promise<void> {
  // Fullscreen can still be on its way after the tap: try again then.
  await expect(async () => {
    await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen() : undefined));
    await page.setViewportSize(size);
  }).toPass({ timeout: 10_000 });
}

async function promptShown(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-testid=rotate-prompt]');
    return !!el && !el.hidden && document.getElementById('app')?.inert === true;
  });
}

/** Every element is fully inside the viewport and is what a tap at its centre hits. */
async function expectInView(page: Page, testids: readonly string[]): Promise<void> {
  const bad = await page.evaluate(
    (ids) =>
      ids.filter((id) => {
        const el = document.querySelector(`[data-testid=${id}]`);
        if (!el) return true;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return true;
        return !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    [...testids],
  );
  expect(bad).toEqual([]);
}

test('rotate prompt: portrait phone → prompt; sideways → app; desktop portrait → no prompt', async ({ browser }) => {
  // Android phone held upright: the prompt covers Home, with the fullscreen + lock button.
  const android = await browser.newContext({ ...ANDROID, viewport: ANDROID_PORTRAIT, baseURL: BASE_URL, deviceScaleFactor: 1 });
  const page = await android.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByTestId('screen-home').waitFor({ state: 'attached' });
  await expect(page.getByTestId('rotate-prompt')).toBeVisible();
  await expect(page.getByTestId('rotate-prompt')).toContainText('Turn your phone sideways');
  await expect(page.getByTestId('rotate-lock')).toBeVisible();
  await expect(page.getByTestId('rotate-ios-hint')).toBeHidden();
  expect(await promptShown(page)).toBe(true);
  await page.waitForTimeout(900); // The prompt fades in after a short delay.
  await screenshot(page, 'rotate-prompt.png');
  // The button asks for fullscreen, then the landscape lock (which headless Chromium may refuse: ignored).
  await page.getByTestId('rotate-lock').click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);

  // Turned sideways: the app, usable.
  await turn(page, ANDROID_LANDSCAPE);
  await expect(page.getByTestId('rotate-prompt')).toBeHidden();
  expect(await promptShown(page)).toBe(false);
  await page.getByTestId('home-name').fill('Sideways');
  await expect(page.getByTestId('home-name')).toHaveValue('Sideways');
  // Back upright: the prompt again (and the focused field lost focus, closing the keyboard).
  await page.getByTestId('home-name').focus();
  await turn(page, ANDROID_PORTRAIT);
  await expect(page.getByTestId('rotate-prompt')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)).not.toBe('home-name');
  expect(errors).toEqual([]);
  await android.close();

  // iPhone upright (no orientation lock on iOS): the prompt with the Portrait Orientation Lock hint, no button.
  const iphone = await browser.newContext({ ...devices['iPhone 13'], baseURL: BASE_URL });
  const ip = await iphone.newPage();
  await ip.goto('/');
  await expect(ip.getByTestId('rotate-prompt')).toBeVisible();
  await expect(ip.getByTestId('rotate-ios-hint')).toBeVisible();
  await expect(ip.getByTestId('rotate-ios-hint')).toContainText('Portrait Orientation Lock');
  await expect(ip.getByTestId('rotate-lock')).toBeHidden();
  // The install sheet that opens by itself on the first visit stays under the prompt.
  await iphone.close();
  const iphoneSideways = await browser.newContext({ ...devices['iPhone 13 landscape'], baseURL: BASE_URL });
  const ipl = await iphoneSideways.newPage();
  await ipl.goto('/');
  await ipl.getByTestId('screen-home').waitFor();
  await expect(ipl.getByTestId('rotate-prompt')).toBeHidden();
  await iphoneSideways.close();

  // Desktop browser window, narrow and tall: never the prompt.
  const desktop = await browser.newContext({ viewport: PORTRAIT, baseURL: BASE_URL, deviceScaleFactor: 1 });
  const dp = await desktop.newPage();
  await dp.goto('/');
  await dp.getByTestId('screen-home').waitFor();
  await dp.waitForTimeout(500);
  await expect(dp.getByTestId('rotate-prompt')).toBeHidden();
  await expect(dp.getByTestId('home-create')).toBeVisible();
  await desktop.close();
});

test('rotate prompt: a match survives a portrait moment (input paused, session kept)', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('rotating', 'solo_landscape', ANDROID_LANDSCAPE, ANDROID);
    const page = player.page;
    // People only: the dummy under the crosshair is the target.
    await page.addInitScript(() => {
      const w = window as unknown as { __neontag?: Record<string, unknown> };
      w.__neontag = { ...(w.__neontag ?? {}), practiceOptions: { drones: 0, bonus: false } };
    });

    // A room: turning the phone upright in the lobby keeps it.
    const code = await createRoom(player, 'Turner');
    const id = await myPlayerId(page);
    await turn(page, ANDROID_PORTRAIT);
    await expect(page.getByTestId('rotate-prompt')).toBeVisible();
    await page.waitForTimeout(1_000);
    await turn(page, ANDROID_LANDSCAPE);
    await expect(page.getByTestId('rotate-prompt')).toBeHidden();
    await waitRoute(page, 'lobby');
    await expect(page.getByTestId('lobby-code')).toHaveText(code);
    expect(await myPlayerId(page)).toBe(id);
    await page.getByTestId('lobby-leave').click();
    await waitRoute(page, 'home');

    // Practice: aim at the dummy with the (automatic) rifle, then hold FIRE while turning the phone upright. Only an
    // automatic weapon shows a stuck trigger: it would start firing again by itself once the phone is sideways.
    await openHome(player, 'Turner');
    await page.getByTestId('home-practice').click();
    await waitRoute(page, 'game');
    const ready = await waitForDebug(page, (s) => s.firingAllowed && s.targets.some((t) => t.relation === 'dummy' && t.aimed), 'dummy aimed', 90_000);
    expect(ready.inputBlocked).toBe(false);
    await page.getByTestId('hud-switch').click();
    await waitForDebug(page, (s) => s.weapon === 'rifle' && !s.switching && !s.reloading && s.firingAllowed, 'rifle in hand', 10_000);
    const box = await page.getByTestId('hud-fire').boundingBox();
    expect(box).not.toBeNull();
    const before = (await debug(page))!.shotsFired;
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await waitForDebug(page, (s) => s.shotsFired >= before + 2, 'the rifle fires while FIRE is held', 10_000);
    await turn(page, ANDROID_PORTRAIT);
    await expect(page.getByTestId('rotate-prompt')).toBeVisible();
    const blocked = await waitForDebug(page, (s) => s.inputBlocked && !s.firingAllowed, 'input blocked under the prompt', 5_000);
    // The game goes on under the prompt: same mode, detection keeps running, no extra shots after the turn.
    const shots = blocked.shotsFired;
    await page.waitForTimeout(1_200);
    const still = await waitForDebug(page, (s) => s.frames > blocked.frames, 'the game keeps running under the prompt', 10_000);
    expect(still.mode).toBe('practice');
    expect(still.shotsFired).toBe(shots);
    expect(still.overlay).toBeNull();

    // Sideways again, the finger still down (no new press): the trigger was released when the prompt appeared, so
    // the rifle does not resume firing by itself.
    await turn(page, ANDROID_LANDSCAPE);
    await expect(page.getByTestId('rotate-prompt')).toBeHidden();
    await waitForDebug(page, (s) => !s.inputBlocked && s.firingAllowed, 'input allowed again', 10_000);
    await page.waitForTimeout(1_000);
    expect((await debug(page))!.shotsFired).toBe(shots);
    await page.mouse.up();

    // A new press fires.
    const again = await waitForDebug(page, (s) => !s.inputBlocked && s.firingAllowed && s.targets.some((t) => t.relation === 'dummy' && t.aimed), 'dummy aimed again', 30_000);
    await pressFire(page);
    await waitForDebug(page, (s) => s.shotsFired > again.shotsFired, 'a shot after the turn', 10_000);
    await page.getByTestId('hud-exit').click();
    await waitRoute(page, 'home');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('landscape layout: no sideways overflow on the smallest phone (568×320)', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('small', 'solo_landscape', { width: 568, height: 320 }, ANDROID);
    const page = player.page;
    const noSideways = async (): Promise<void> => {
      const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      expect(w[0]).toBeLessThanOrEqual(w[1]);
    };
    await openHome(player, 'Tiny');
    await noSideways();
    // Create and Join are on screen without scrolling (even with the AR download row on the first visit).
    for (const id of ['home-create', 'home-join']) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b, id).not.toBeNull();
      expect(b!.y + b!.height, id).toBeLessThanOrEqual(320);
    }
    await page.getByTestId('home-practice').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('home-practice')).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId('home-create').click();
    await waitRoute(page, 'lobby');
    await turn(page, { width: 568, height: 320 }); // out of the fullscreen that Create entered
    await noSideways();
    const start = await page.getByTestId('lobby-start').boundingBox();
    expect(start!.y + start!.height).toBeLessThanOrEqual(320);
    await expect(page.getByTestId('lobby-code')).toBeInViewport();
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});


test('rotate prompt: an online match goes on while the guest holds the phone upright', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  try {
    host = await launchPlayer('rot-host', 'solo_landscape', ANDROID_LANDSCAPE, ANDROID);
    guest = await launchPlayer('rot-guest', 'solo_landscape', ANDROID_LANDSCAPE, ANDROID);
    const h = host.page;
    const g = guest.page;
    const code = await createRoom(host, 'Hosty');
    await turn(h, ANDROID_LANDSCAPE); // out of the fullscreen that Create entered
    // The guest joins with the keyboard's Go key (no tap on Join): that too enters fullscreen for the landscape lock.
    await openHome(guest, 'Guesty');
    const input = g.getByTestId('home-code');
    await input.click();
    await input.pressSequentially(code.toLowerCase(), { delay: 40 });
    await input.press('Enter');
    await waitRoute(g, 'lobby');
    await expect.poll(() => g.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
    await turn(g, ANDROID_LANDSCAPE);
    for (const p of [h, g]) await expect.poll(() => lobbyNames(p)).toEqual(['Hosty', 'Guesty']);
    const guestId = await myPlayerId(g);
    await setPlace(h, 'private');

    await startMatch(h);
    await turn(h, ANDROID_LANDSCAPE);
    await Promise.all([waitRoute(h, 'game'), waitRoute(g, 'game')]);
    await waitForDebug(h, (s) => s.phase === 'playing', 'the match runs on the host', 20_000);
    const playing = await waitForDebug(g, (s) => s.phase === 'playing', 'the match runs on the guest', 20_000);

    // The guest turns the phone upright for a moment: the prompt covers the game, input is paused, the session is
    // kept (same player, socket open, match still running).
    await turn(g, ANDROID_PORTRAIT);
    await expect(g.getByTestId('rotate-prompt')).toBeVisible();
    const blocked = await waitForDebug(g, (s) => s.inputBlocked && !s.firingAllowed, 'guest input blocked', 5_000);
    await g.waitForTimeout(1_500);
    const under = (await debug(g))!;
    expect(under.mode).toBe('online');
    expect(under.myId).toBe(guestId);
    expect(under.connection).toBe('open');
    expect(under.phase).toBe('playing');
    expect(under.myHealth).toBe(playing.myHealth);
    expect(under.shotsFired).toBe(blocked.shotsFired);
    expect(await myPlayerId(g)).toBe(guestId);

    // Sideways again: the guest plays on, and the host can still hit the guest.
    await turn(g, ANDROID_LANDSCAPE);
    await expect(g.getByTestId('rotate-prompt')).toBeHidden();
    await waitForDebug(g, (s) => !s.inputBlocked && s.phase === 'playing' && s.connection === 'open', 'guest back in the match', 10_000);
    const aimed = await waitForDebug(h, (s) => s.firingAllowed && s.tracks.some((t) => t.playerId === guestId && t.aimed), 'host aims at the guest', 90_000);
    for (let i = 0; i < 20; i++) {
      await pressFire(h);
      await h.waitForTimeout(450);
      const s = await debug(g);
      if (s && s.myHealth < 100) break;
    }
    await waitForDebug(g, (s) => s.myHealth < 100, 'the guest was hit after the turn', 10_000);
    expect((await debug(h))!.hitsConfirmed).toBeGreaterThan(aimed.hitsConfirmed);
    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});

test('outfit scan: works upright and sideways, without the rotate prompt', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('scan-upright', 'solo_portrait', ANDROID_LANDSCAPE, ANDROID);
    const page = player.page;
    await openHome(player, 'Scanner');
    await page.getByTestId('home-scan').click();
    await waitRoute(page, 'calibrate');
    // Held upright: the scan goes on and finishes, at the first try.
    await turn(page, ANDROID_PORTRAIT);
    await expect(page.getByTestId('rotate-prompt')).toBeHidden();
    await expect(page.getByTestId('cal-panel')).toContainText('Prop the phone up');
    await expect(page.getByText('Upright fits you better')).toBeHidden();
    await expect.poll(async () => (await calibrationState(page))?.done ?? null, { timeout: 90_000 }).toBe(true);
    expect(await promptShown(page)).toBe(false);
    expect((await calibrationState(page))!.paused).toBe(false);
    await screenshot(page, 'scan-upright-result.png');
    await expectInView(page, ['cal-cancel', 'cal-flip', 'cal-save', 'cal-retry']);
    // Turned both ways during a second scan: it still finishes.
    await page.getByTestId('cal-retry').click();
    await turn(page, ANDROID_LANDSCAPE);
    await expect(page.getByText('Upright fits you better')).toBeVisible();
    await turn(page, ANDROID_PORTRAIT);
    await expect.poll(async () => (await calibrationState(page))?.done ?? null, { timeout: 90_000 }).toBe(true);
    // The smallest phone upright.
    await turn(page, { width: 320, height: 568 });
    await expectInView(page, ['cal-cancel', 'cal-flip', 'cal-save', 'cal-retry']);
    // Saved; every other screen is still landscape-only.
    await page.getByTestId('cal-save').click();
    await waitRoute(page, 'home');
    // Save asks for fullscreen + the landscape lock, like every button that leads to a landscape-only screen.
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await turn(page, ANDROID_PORTRAIT);
    await expect(page.getByTestId('rotate-prompt')).toBeVisible();
    await turn(page, ANDROID_LANDSCAPE);
    await expect(page.getByTestId('home-scan')).toContainText('Saved on this phone');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('outfit scan: the installed Android app unlocks the screen for the scan and locks it again after', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('scan-lock', 'solo_portrait', ANDROID_LANDSCAPE, ANDROID);
    const page = player.page;
    await page.addInitScript(() => {
      const w = window as unknown as { __locks: string[] };
      w.__locks = [];
      // An installed app, on a phone that accepts the lock (headless Chromium refuses it).
      Object.defineProperty(navigator, 'standalone', { value: true });
      Object.defineProperty(ScreenOrientation.prototype, 'lock', {
        configurable: true,
        value: (o: string) => {
          w.__locks.push(o);
          return Promise.resolve();
        },
      });
    });
    const lastLock = (): Promise<string | null> =>
      page.evaluate(() => (window as unknown as { __locks: string[] }).__locks.at(-1) ?? null);
    await openHome(player, 'Scanner');
    for (const leave of ['cancel', 'back'] as const) {
      await page.getByTestId('home-scan').click();
      await waitRoute(page, 'calibrate');
      await expect.poll(lastLock).toBe('any');
      if (leave === 'cancel') await page.getByTestId('cal-cancel').click();
      else await page.goBack();
      await waitRoute(page, 'home');
      await expect.poll(lastLock).toBe('landscape');
    }
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});
