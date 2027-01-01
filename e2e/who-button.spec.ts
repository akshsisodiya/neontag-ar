// WHO? / NOT ANNA beside the crosshair, the list behind it, guessed names and the report for testers (docs/design/recognition.md, step 1),
// and "Still wearing this?" in the lobby. One real browser sees one person; the other players are plain sockets.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESCRIPTOR_LENGTH } from '../shared/constants';
import {
  LANDSCAPE,
  PORTRAIT,
  SMALL_LANDSCAPE,
  bot,
  closePlayers,
  createRoom,
  expectNoErrors,
  launchPlayer,
  openHome,
  startMatch,
  waitForDebug,
  waitRoute,
  type Bot,
  type Player,
} from './helpers';

/** Pictures for a look by eye: set SHOTS to a folder. */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

const SHAPE = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i % 7) / 7);
const HOUR = 3_600_000;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
}

function overlap(a: Box, b: Box): boolean {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0.5;
}

/** A full tap target on the screen, clear of the other controls and of the person under the crosshair. */
async function checkPlace(page: Page, el: Locator, size: { width: number; height: number }, covers: string[] = []): Promise<void> {
  const b = await box(el);
  const at = `${size.width}x${size.height}`;
  expect(Math.min(b.width, b.height), at).toBeGreaterThanOrEqual(43.9);
  expect(b.x, at).toBeGreaterThanOrEqual(0);
  expect(b.y, at).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, at).toBeLessThanOrEqual(size.width);
  for (const id of ['hud-fire', 'hud-scope', 'hud-reload', 'hud-switch', 'hud-weapon', 'hud-menu', 'hud-vitals'].filter((i) => !covers.includes(i))) {
    expect(overlap(b, await box(page.getByTestId(id))), `${id} at ${at}`).toBe(false);
  }
  // Upright the button is above FIRE, over the legs.
  const middle = { x: size.width / 2 - 60, y: 0, width: 120, height: size.height > size.width ? size.height / 2 + 40 : size.height };
  expect(overlap(b, middle), `person at ${at}`).toBe(false);
}

async function setSize(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await waitForDebug(page, (s) => s.screen.w === size.width && s.screen.h === size.height && s.who !== null, `playing at ${size.width}x${size.height}`, 20_000);
}

test('one opponent: a guess has a name and can be hit, one tap takes it away, one tap gives it back; the report', async () => {
  let host: Player | undefined;
  const bots: Bot[] = [];
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    const h = host.page;
    await h.addInitScript(() => localStorage.setItem('neontag.settings', JSON.stringify({ testerReport: true })));
    const code = await createRoom(host, 'Alice');
    bots.push(await bot('Maximilian Weber', code));
    await expect(h.getByTestId('lobby-settings-summary')).toContainText('Normal');
    await startMatch(h);
    await waitRoute(h, 'game');

    // Nobody scanned: the person has the name as a guess, and shots count.
    const s = await waitForDebug(h, (d) => d.firingAllowed && d.who?.kind === 'not' && d.targets.some((t) => t.playerId === bots[0].id), 'the name without a question', 90_000);
    expect(s.targets[0].sure).toBe(false);
    expect(s.crosshair).toBe('enemy');
    const who = h.getByTestId('hud-who');
    await expect(who).toHaveText('NOT MAXIMILIAN WEBER');
    for (const size of [LANDSCAPE, SMALL_LANDSCAPE, PORTRAIT]) {
      await setSize(h, size);
      await checkPlace(h, who, size);
      await shot(h, `not-${size.width}x${size.height}`);
    }
    await setSize(h, LANDSCAPE);

    // The report: one line for the person, and MISSED.
    await expect(h.getByTestId('hud-report-lines')).toContainText('P1?: named');
    await expect(h.getByTestId('hud-report-lines')).not.toContainText('Maximilian');
    await h.getByTestId('hud-missed').click();

    // One tap each way; the list never opens.
    await who.click();
    await waitForDebug(h, (d) => d.who?.kind === 'who' && d.tracks.every((t) => t.playerId === null), 'the name is gone', 5_000);
    await expect(who).toHaveText('WHO?');
    await expect(h.getByTestId('hud-who-list')).toBeHidden();
    await shot(h, 'who-844x390');
    await h.waitForTimeout(500);
    await who.click();
    await waitForDebug(h, (d) => d.who?.kind === 'not' && d.tracks.some((t) => t.playerId === bots[0].id), 'the name is back', 5_000);

    // Share: without a share sheet it is a file.
    await h.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
    await h.getByTestId('hud-menu').click();
    await shot(h, 'menu-report');
    const [file] = await Promise.all([h.waitForEvent('download'), h.getByTestId('menu-report-share').click()]);
    const text = readFileSync(await file.path(), 'utf8');
    expect(text).toContain('MISSED pressed: 1');
    expect(text).toContain('NOT pressed');
    expect(text).not.toMatch(/maximilian|alice/i);
    expect(text).not.toContain(bots[0].id);
    await h.getByTestId('menu-report').click();
    await expect(h.getByTestId('hud-report')).toBeHidden();
    expectNoErrors([host]);
  } finally {
    bots.forEach((b) => b.drop());
    await closePlayers([host]);
  }
});

test('several opponents: WHO? opens the list, a tap names the person, FIRE works meanwhile; left-handed too', async () => {
  let host: Player | undefined;
  const bots: Bot[] = [];
  try {
    host = await launchPlayer('host', 'solo_landscape', LANDSCAPE);
    const h = host.page;
    const code = await createRoom(host, 'Alice');
    for (const name of ['Bob', 'Chris', 'Dana', 'Eli', 'Farah', 'Gita', 'Maximilian Weber']) bots.push(await bot(name, code));
    await startMatch(h);
    await waitRoute(h, 'game');
    await waitForDebug(h, (d) => d.firingAllowed && d.who?.kind === 'who', 'WHO? is offered', 90_000);
    const who = h.getByTestId('hud-who');
    const list = h.getByTestId('hud-who-list');
    for (const size of [LANDSCAPE, SMALL_LANDSCAPE, PORTRAIT]) {
      await setSize(h, size);
      await checkPlace(h, who, size);
      await shot(h, `who-many-${size.width}x${size.height}`);
      await who.click();
      await expect(list.getByTestId('hud-who-choice')).toHaveCount(7);
      await h.waitForTimeout(400); // a double tap names nobody
      // On the smallest phone a full list goes over the menu button for its few seconds.
      await checkPlace(h, list, size, size.height < 360 ? ['hud-menu'] : []);
      for (const b of await list.getByRole('button').all()) expect((await box(b)).height).toBeGreaterThanOrEqual(43.9);
      await shot(h, `list-${size.width}x${size.height}`);
      await h.getByTestId('hud-who-close').click();
      await expect(list).toBeHidden();
      await h.waitForTimeout(450);
    }
    await setSize(h, LANDSCAPE);

    const at = await box(who);
    await h.mouse.dblclick(at.x + 8, at.y + at.height / 2);
    await h.waitForTimeout(200);
    await expect(list.getByTestId('hud-who-choice')).toHaveCount(7);
    const before = (await waitForDebug(h, (d) => d.firingAllowed, 'free to shoot')).shotsFired;
    await h.getByTestId('hud-fire').click();
    await waitForDebug(h, (d) => d.shotsFired > before, 'FIRE shoots while the list is open', 5_000);
    await expect(list).toBeVisible();
    await h.waitForTimeout(400);
    await list.locator(`[data-player="${bots[3].id}"]`).click();
    await waitForDebug(h, (d) => d.who?.kind === 'not' && d.who.name === 'Eli' && d.tracks.some((t) => t.playerId === bots[3].id), 'Eli has his name', 5_000);
    await expect(who).toHaveText('NOT ELI');
    await shot(h, 'picked-844x390');

    await h.getByTestId('hud-menu').click();
    await h.getByTestId('menu-lefthand').click();
    await h.getByTestId('menu-resume').click();
    for (const size of [SMALL_LANDSCAPE, LANDSCAPE]) {
      await setSize(h, size);
      await checkPlace(h, who, size);
      await shot(h, `left-${size.width}x${size.height}`);
    }
    // NOT: the name goes at once, and the others are offered.
    await who.click();
    await waitForDebug(h, (d) => d.tracks.every((t) => t.playerId === null), 'the name is gone', 5_000);
    await expect(list.getByTestId('hud-who-choice')).toHaveCount(6);
    // Full list, left-handed: over the health panel for its few seconds.
    await checkPlace(h, list, LANDSCAPE, ['hud-vitals']);
    await shot(h, 'left-list-844x390');
    expectNoErrors([host]);
  } finally {
    bots.forEach((b) => b.drop());
    await closePlayers([host]);
  }
});

test('shots at nobody: after a few a hint, in place of the kill feed', async () => {
  let host: Player | undefined;
  let other: Bot | undefined;
  try {
    host = await launchPlayer('host', 'empty_room', SMALL_LANDSCAPE);
    const h = host.page;
    other = await bot('Bob', await createRoom(host, 'Alice'));
    await startMatch(h);
    await waitRoute(h, 'game');
    await waitForDebug(h, (d) => d.firingAllowed && d.overlay === null && d.detections > 0, 'the match runs', 90_000);
    await expect(h.getByTestId('hud-who')).toBeHidden();
    const hint = h.getByTestId('hud-hint');
    for (let i = 0; i < 10 && !(await hint.isVisible()); i++) {
      await h.getByTestId('hud-fire').click();
      await h.waitForTimeout(350);
    }
    await expect(hint).toHaveText('Step closer or find more light');
    const b = await box(hint);
    for (const id of ['hud-vitals', 'hud-menu', 'hud-timer']) expect(overlap(b, await box(h.getByTestId(id))), id).toBe(false);
    await shot(h, 'hint-568x320');
    await expect(hint).toBeHidden({ timeout: 8_000 });
    expectNoErrors([host]);
  } finally {
    other?.drop();
    await closePlayers([host]);
  }
});

test('lobby: an old scan is used only after "Still wearing this?"; a scan made offline replaces the one on the server', async () => {
  let host: Player | undefined;
  let guest: Player | undefined;
  const save = (page: Page, swatch: string, hoursAgo: number, signature: number[] = SHAPE): Promise<void> =>
    page.evaluate(([sig, s, at]) => localStorage.setItem('neontag.signature', JSON.stringify({ signature: sig, swatch: s, savedAt: at })), [signature, swatch, Date.now() - hoursAgo * HOUR] as const);
  try {
    host = await launchPlayer('host', 'empty_room', LANDSCAPE);
    const h = host.page;
    await h.goto('/');
    await save(h, '#a63d30', 14);
    await createRoom(host, 'Alice');
    const ask = h.getByTestId('lobby-old-scan');
    await expect(ask).toContainText('Still wearing this?');
    await expect(ask).toContainText('14 hours old');
    await expect(h.getByTestId('lobby-scan')).toContainText('Outfit scan');
    await h.waitForTimeout(300);
    await shot(h, 'lobby-old-scan-844x390');
    await h.setViewportSize(SMALL_LANDSCAPE);
    await shot(h, 'lobby-old-scan-568x320');
    await h.setViewportSize(LANDSCAPE);

    // Closed without an answer: the scan button asks again.
    await h.getByTestId('sheet-close').click();
    await expect(ask).toHaveCount(0);
    await h.getByTestId('lobby-scan').click();
    await h.getByTestId('lobby-old-scan-yes').click();
    // Used again, but an older version of the app made it.
    await expect(h.getByTestId('lobby-scan')).toContainText('Scan again');
    await expect(ask).toHaveCount(0);

    // A newer scan on the phone than on the server (saved without a connection) is sent after the reconnect.
    const other = SHAPE.map((v) => 1 - v);
    await save(h, '#3f6f5b', 0, other);
    await h.reload();
    await waitRoute(h, 'lobby');
    await expect(h.locator('.lob-scan .lob-swatch')).toHaveCSS('background-color', 'rgb(63, 111, 91)');
    await expect(ask).toHaveCount(0);

    // "No": scan again, and the old one is forgotten.
    guest = await launchPlayer('guest', 'empty_room', LANDSCAPE);
    const g = guest.page;
    await g.goto('/');
    await save(g, '#a63d30', 72);
    await createRoom(guest, 'Bob');
    await g.getByTestId('lobby-old-scan-no').click();
    await waitRoute(g, 'calibrate');
    expect(await g.evaluate(() => localStorage.getItem('neontag.signature'))).toBeNull();
    expectNoErrors([host, guest]);
  } finally {
    await closePlayers([host, guest]);
  }
});

test('a running match asks about an old scan too, so that the others can name whoever joins late', async () => {
  let host: Player | undefined;
  let late: Player | undefined;
  let bob: Bot | undefined;
  try {
    host = await launchPlayer('host', 'empty_room', LANDSCAPE);
    const code = await createRoom(host, 'Alice');
    bob = await bot('Bob', code);
    await startMatch(host.page);
    await waitRoute(host.page, 'game');

    late = await launchPlayer('late', 'empty_room', LANDSCAPE);
    const l = late.page;
    await openHome(late, 'Cara');
    await l.evaluate(([sig, at]) => localStorage.setItem('neontag.signature', JSON.stringify({ signature: sig, swatch: '#a63d30', savedAt: at })), [SHAPE, Date.now() - 14 * HOUR] as const);
    await l.getByTestId('home-code').pressSequentially(code.toLowerCase(), { delay: 40 });
    await l.getByTestId('home-join').click();
    await waitRoute(l, 'game');
    const ask = l.getByTestId('confirm');
    await expect(ask).toContainText('Still wearing this?');
    await expect(ask).toContainText('14 hours old');
    await shot(l, 'game-old-scan-844x390');
    const signed = (): boolean => bob!.room().players.find((p) => p.name === 'Cara')?.signature != null;
    expect(signed()).toBe(false);
    await l.getByTestId('confirm-ok').click();
    await expect(ask).toBeHidden();
    await expect.poll(signed).toBe(true);
    expectNoErrors([host, late]);
  } finally {
    bob?.drop();
    await closePlayers([host, late]);
  }
});

test('settings: the report for testers is off by default, and can be switched on and shared', async () => {
  let p: Player | undefined;
  try {
    p = await launchPlayer('p', 'empty_room', LANDSCAPE);
    const g = p.page;
    await g.goto('/');
    await g.getByTestId('home-settings').click();
    const toggle = g.getByTestId('settings-report');
    const share = g.getByTestId('settings-report-share');
    await expect(toggle).not.toBeChecked();
    await expect(share).toBeHidden();
    await toggle.evaluate((el: HTMLElement) => el.click());
    await expect(share).toBeVisible();
    await share.scrollIntoViewIfNeeded();
    await shot(g, 'settings-report-844x390');
    await g.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
    const [file] = await Promise.all([g.waitForEvent('download'), share.click()]);
    expect(readFileSync(await file.path(), 'utf8')).toMatch(/^Light Ops recognition report\nApp: web /);
    await g.reload();
    await g.getByTestId('home-settings').click();
    await expect(toggle).toBeChecked();
    expectNoErrors([p]);
  } finally {
    await closePlayers([p]);
  }
});
