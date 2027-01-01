// The guided outfit scan (docs/design/recognition.md, 3b) and what the lobby says about scans: a better scan, two players who look alike.
// The person in the fake camera never turns, so the test turns the body points on their way from the detector to the page.
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DESCRIPTOR_LENGTH } from '../shared/constants';
import { LANDSCAPE, PORTRAIT, SMALL_LANDSCAPE, bot, calibrationState, checkLobby, closePlayers, createRoom, expectNoErrors, finishScan, joinRoom, launchPlayer, openHome, waitRoute, type Bot, type Player } from './helpers';

type Side = 'front' | 'left' | 'back' | 'right';

/** Pictures for a look by eye: set SHOTS to a folder. */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

/** Runs in the page before its scripts: `__side` is the side that the detector sees. */
function installTurn(): void {
  const w = window as unknown as { __side: string; Worker: typeof Worker };
  w.__side = 'front';
  interface Point {
    x: number;
  }
  const turn = (landmarks: Point[]): void => {
    const side = w.__side;
    if (side === 'front') return;
    const middle = (landmarks[11].x + landmarks[12].x) / 2;
    const width = Math.abs(landmarks[11].x - landmarks[12].x);
    for (const l of landmarks) l.x = middle + (l.x - middle) * (side === 'back' ? -1 : 0.2);
    if (side !== 'back') landmarks[0].x = middle + (side === 'left' ? -0.25 : 0.25) * width;
  };
  w.Worker = class extends Worker {
    override set onmessage(fn: (ev: MessageEvent) => void) {
      super.onmessage = (ev: MessageEvent) => {
        const poses = (ev.data as { poses?: { landmarks: Point[] }[] }).poses;
        for (const p of poses ?? []) turn(p.landmarks);
        fn(ev);
      };
    }
  };
}

const show = (page: Page, side: Side): Promise<void> => page.evaluate((s) => void ((window as unknown as { __side: string }).__side = s), side);

async function waitStep(page: Page, step: string | null): Promise<void> {
  await expect.poll(async () => (await calibrationState(page))?.step, { message: `step ${step}`, timeout: 90_000 }).toBe(step);
}

/** The instruction is large, on the screen, and covers neither the buttons, the panel nor (sideways) the person in the middle. */
async function checkScan(page: Page, size: { width: number; height: number }): Promise<void> {
  const at = `${size.width}x${size.height}`;
  const box = async (id: string) => (await page.getByTestId(id).boundingBox())!;
  const say = await box('cal-status');
  for (const id of ['cal-status', 'cal-panel', 'cal-cancel', 'cal-flip', 'cal-finish']) {
    const b = await box(id);
    expect(b.x, `${id} ${at}`).toBeGreaterThanOrEqual(0);
    expect(b.y, `${id} ${at}`).toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, `${id} ${at}`).toBeLessThanOrEqual(size.width);
    expect(b.y + b.height, `${id} ${at}`).toBeLessThanOrEqual(size.height);
    if (id === 'cal-status') continue;
    const over = Math.min(say.x + say.width - b.x, b.x + b.width - say.x, say.y + say.height - b.y, b.y + b.height - say.y);
    expect(over, `instruction and ${id} ${at}`).toBeLessThanOrEqual(0);
  }
  const text = await page.getByTestId('cal-status').evaluate((el) => ({ font: parseFloat(getComputedStyle(el).fontSize), cut: el.scrollWidth > el.clientWidth + 1 }));
  expect(text.cut, at).toBe(false);
  expect(text.font, at).toBeGreaterThanOrEqual(size.width < size.height ? 32 : 24);
  if (size.width > size.height) {
    expect(say.x + say.width, at).toBeLessThan(size.width / 2 - 60);
    expect((await box('cal-panel')).x, at).toBeGreaterThan(size.width / 2 + 60);
  }
}

test('guided scan: front, side, back, other side, one instruction at a time, upright and sideways', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('turn', 'solo_portrait', PORTRAIT, { isMobile: true, hasTouch: true });
    const { page } = player;
    await page.addInitScript(installTurn);
    await page.setViewportSize(LANDSCAPE);
    await openHome(player, 'Turner');
    await page.getByTestId('home-scan').click();
    await waitRoute(page, 'calibrate');
    await page.setViewportSize(PORTRAIT);
    const say = page.getByTestId('cal-status');

    await waitStep(page, 'side');
    await expect(say).toHaveText('Turn to the side');
    await expect(page.getByTestId('cal-panel')).toContainText('A sound tells you when to turn again');
    // Somebody who does not turn is waited for.
    await page.waitForTimeout(3000);
    expect((await calibrationState(page))!.taken).toEqual([3, 0, 0, 0]);
    for (const size of [PORTRAIT, { width: 320, height: 568 }, SMALL_LANDSCAPE, LANDSCAPE]) {
      await page.setViewportSize(size);
      await page.waitForTimeout(300);
      await checkScan(page, size);
      await shot(page, `scan-side-${size.width}x${size.height}`);
    }
    await show(page, 'left');
    await waitStep(page, 'back');
    await expect(say).toHaveText('Turn your back to the camera');
    await checkScan(page, LANDSCAPE);
    await shot(page, 'scan-back-844x390');
    await page.setViewportSize(PORTRAIT);
    await page.waitForTimeout(300);
    await checkScan(page, PORTRAIT);
    await shot(page, 'scan-back-390x844');
    await show(page, 'back');
    await waitStep(page, 'other_side');
    await expect(say).toHaveText('Turn to your other side');
    // The side that was shown before does not count again at once.
    await shot(page, 'scan-other-390x844');
    await show(page, 'right');
    await waitStep(page, null);
    await expect(page.getByTestId('cal-result')).toBeVisible();
    await expect(page.getByTestId('cal-part')).toBeHidden();
    expect(await calibrationState(page)).toMatchObject({ done: true, samples: 12, outfit: true, signatureLength: DESCRIPTOR_LENGTH });
    for (const size of [PORTRAIT, LANDSCAPE, SMALL_LANDSCAPE]) {
      await page.setViewportSize(size);
      await shot(page, `scan-result-${size.width}x${size.height}`);
    }
    await page.getByTestId('cal-save').click();
    await waitRoute(page, 'home');
    expect(await page.evaluate(() => (JSON.parse(localStorage.getItem('neontag.signature') ?? '{}') as { outfit?: string }).outfit)).toMatch(/^1:.{96}$/);
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('no person: the scan says so, and can be left', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('empty', 'empty_room', LANDSCAPE, { isMobile: true, hasTouch: true });
    const { page } = player;
    await openHome(player, 'Nobody');
    await page.getByTestId('home-scan').click();
    await waitRoute(page, 'calibrate');
    await expect.poll(async () => (await calibrationState(page))?.status, { timeout: 90_000 }).toBe('no_person');
    await expect(page.getByTestId('cal-status')).toHaveText('Stand in front of the camera');
    await expect(page.getByTestId('cal-finish')).toBeHidden();
    for (const size of [LANDSCAPE, SMALL_LANDSCAPE, PORTRAIT]) {
      await page.setViewportSize(size);
      await shot(page, `scan-empty-${size.width}x${size.height}`);
    }
    await page.getByTestId('cal-cancel').click();
    await waitRoute(page, 'home');
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});

test('lobby: a scan of an older app works and a better one is offered; who looks alike; the front alone is enough', async () => {
  let host: Player | undefined;
  const bots: Bot[] = [];
  const shape = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i % 7) / 7);
  const other = shape.map((v) => 1 - v);
  try {
    host = await launchPlayer('host', 'solo_red_landscape', LANDSCAPE, { reducedMotion: 'reduce' });
    const h = host.page;
    await h.goto('/');
    await h.evaluate(([signature, at]) => localStorage.setItem('neontag.signature', JSON.stringify({ signature, swatch: '#3f6f5b', savedAt: at })), [shape, Date.now() - 5 * 60_000] as const);
    const code = await createRoom(host, 'Alice');
    const scan = h.getByTestId('lobby-scan');
    const note = h.getByTestId('lobby-look-alike');
    await expect(scan).toContainText('Scan again');
    await expect(scan).toContainText('For better recognition');
    await expect(note).toBeHidden();

    // Another app of today without the newer description; compared by the old numbers.
    for (const [name, signature] of [['Maximilian Weber', shape], ['Cy', other], ['Dee', other]] as const) {
      const b = await bot(name, code);
      b.send({ t: 'signature', signature: [...signature], swatch: '#3f6f5b' });
      bots.push(b);
    }
    await expect(note).toHaveText('You and Maximilian Weber look alike. One of you could put on a jacket and scan again.');
    for (const size of [LANDSCAPE, SMALL_LANDSCAPE]) {
      await h.setViewportSize(size);
      await h.waitForTimeout(400);
      await checkLobby(h, size);
      const n = (await note.boundingBox())!;
      const top = (await h.getByTestId('lobby-leave').boundingBox())!;
      expect(n.y).toBeGreaterThanOrEqual(top.y + top.height);
      expect(n.x + n.width).toBeLessThanOrEqual(size.width);
      await shot(h, `lobby-alike-${size.width}x${size.height}`);
    }
    await h.setViewportSize(LANDSCAPE);
    await h.locator('[data-testid=lobby-player]', { hasText: 'Dee' }).locator('button').click();
    await expect(h.getByTestId('lobby-player-sheet')).toContainText('Looks like Cy.');
    await shot(h, 'lobby-player-844x390');
    await h.getByTestId('sheet-close').click();

    // A new scan, only from the front.
    await scan.click();
    await waitRoute(h, 'calibrate');
    const made = await finishScan(h);
    expect(made).toMatchObject({ taken: [3, 0, 0, 0], outfit: true });
    await expect(h.getByTestId('cal-part')).toBeVisible();
    await shot(h, 'scan-front-only-844x390');
    await h.setViewportSize(SMALL_LANDSCAPE);
    await shot(h, 'scan-front-only-568x320');
    await h.setViewportSize(LANDSCAPE);
    await h.getByTestId('cal-save').click();
    await waitRoute(h, 'lobby');
    await expect(scan).toContainText('Rescan outfit');
    await expect(scan).toContainText('Scanned just now');
    expect(bots[0].room().players[0].outfit).toMatch(/^1:/);
    await expect(h.locator('.lob-scan .lob-swatch')).toHaveCSS('background-image', /linear-gradient/);
    // The others are told about each other.
    await expect(note).toHaveText('Cy and Dee look alike. One of them could put on a jacket and scan again.');
    for (const size of [LANDSCAPE, SMALL_LANDSCAPE]) {
      await h.setViewportSize(size);
      await h.waitForTimeout(400);
      await checkLobby(h, size);
      await shot(h, `lobby-scanned-${size.width}x${size.height}`);
    }
    expectNoErrors([host]);
  } finally {
    for (const b of bots) b.drop();
    await closePlayers([host]);
  }
});

test('the host starts while somebody scans: the front is kept; the screen stays on during the scan', async () => {
  let guest: Player | undefined;
  let host: Bot | undefined;
  try {
    host = await bot('Hosty');
    guest = await launchPlayer('guest', 'solo_red_landscape', LANDSCAPE);
    const g = guest.page;
    await g.addInitScript(() => {
      const locks = { asked: 0, released: 0 };
      (window as unknown as { __locks: typeof locks }).__locks = locks;
      const request = async (): Promise<unknown> => (locks.asked++, { addEventListener: () => undefined, release: async () => void locks.released++ });
      Object.defineProperty(navigator, 'wakeLock', { value: { request } });
    });
    const locks = (): Promise<unknown> => g.evaluate(() => ({ ...(window as unknown as { __locks: object }).__locks }));
    await joinRoom(guest, 'Gwen', host.room().code);
    await g.getByTestId('lobby-scan').click();
    await waitRoute(g, 'calibrate');
    expect(await locks()).toEqual({ asked: 1, released: 0 });
    await expect.poll(async () => (await calibrationState(g))?.canFinish ?? false, { timeout: 90_000 }).toBe(true);
    host.send({ t: 'start' });
    await waitRoute(g, 'game');
    await expect(g.getByText('The match starts. Your scan is saved.')).toBeVisible();
    await expect.poll(() => host!.room().players.find((p) => p.name === 'Gwen')?.outfit).toMatch(/^1:/);
    expect(await g.evaluate(() => localStorage.getItem('neontag.signature'))).toContain('"outfit":"1:');
    expect(await locks()).toEqual({ asked: 2, released: 1 });
    expectNoErrors([guest]);
  } finally {
    host?.drop();
    await closePlayers([guest]);
  }
});
