// Camera element lifecycle (ADR-0030, issue #49): WebKit paints a camera preview small, with black borders, when a
// second getUserMedia stream is given to a <video> that already had one. Every camera start must therefore use a
// fresh element: outfit scan (with a selfie → back → selfie camera flip) → practice → exit → practice, the restart
// after the app returns from the background
// (iOS ends the track there) and the restart when the track ends while visible. Each time the game's video must sit
// in the stage, fill it (object-fit: cover) and feed detection.
import { expect, test, type Page } from '@playwright/test';
import { LANDSCAPE, calibrationState, closePlayers, expectNoErrors, launchPlayer, openHome, waitForDebug, waitRoute, type GameDebugState, type Player } from './helpers';

interface CameraLog {
  assigns: number;
  violations: string[];
}

/**
 * Hooks HTMLMediaElement.srcObject: records a violation whenever a stream is assigned to an element that already had
 * one. Also lets the test fake `document.hidden` (Chromium keeps the page visible under Playwright).
 */
function installHooks(): void {
  const w = window as unknown as { __camLog: CameraLog; __setHidden: (hidden: boolean) => void; __endCamera: () => void };
  const log: CameraLog = { assigns: 0, violations: [] };
  w.__camLog = log;
  const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
  if (!desc?.get || !desc.set) throw new Error('srcObject is not an accessor');
  const get = desc.get;
  const set = desc.set;
  const had = new WeakSet<HTMLMediaElement>();
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return get.call(this);
    },
    set(this: HTMLMediaElement, value: MediaProvider | null) {
      if (value) {
        if (had.has(this)) log.violations.push(`stream #${log.assigns + 1} assigned to an element that already had one`);
        had.add(this);
        log.assigns++;
      }
      set.call(this, value);
    },
  });
  let hidden = false;
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  w.__setHidden = (h: boolean) => {
    hidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  // What iOS does to a backgrounded page's camera: the track ends.
  w.__endCamera = () => {
    const v = document.querySelector('video');
    const stream = v?.srcObject;
    if (!(stream instanceof MediaStream)) throw new Error('no camera stream');
    for (const t of stream.getVideoTracks()) {
      t.stop();
      t.dispatchEvent(new Event('ended'));
    }
  };
}

const camLog = (page: Page): Promise<CameraLog> => page.evaluate(() => (window as unknown as { __camLog: CameraLog }).__camLog);

/** Marks the game's current <video> with `tag`; returns the tag it had before (null: never marked). */
function tagVideo(page: Page, tag: string): Promise<string | null> {
  return page.evaluate((t) => {
    const v = document.querySelector('.nt-game__stage video') as (HTMLVideoElement & { __tag?: string }) | null;
    if (!v) throw new Error('no game video');
    const before = v.__tag ?? null;
    v.__tag = t;
    return before;
  }, tag);
}

/** The outfit scan's current <video>: tag it (null: only look), read its previous tag, its mirroring and whether it is the only one. */
function calVideo(page: Page, tag: string | null): Promise<{ before: string | null; count: number; inStage: boolean; transform: string; streaming: boolean }> {
  return page.evaluate((t) => {
    const v = document.querySelector('.nt-cal__stage video') as (HTMLVideoElement & { __tag?: string }) | null;
    if (!v) return { before: '(no video)', count: document.querySelectorAll('video').length, inStage: false, transform: '', streaming: false };
    const before = v.__tag ?? null;
    if (t !== null) v.__tag = t;
    return {
      before,
      count: document.querySelectorAll('video').length,
      inStage: v.parentElement?.classList.contains('nt-cal__stage') ?? false,
      transform: getComputedStyle(v).transform,
      streaming: v.srcObject instanceof MediaStream && v.srcObject.active && v.videoWidth > 0,
    };
  }, tag);
}

/** The scan analyses frames: it has seen a person (any status past 'no_person'), or finished. */
async function waitScanSeesPerson(page: Page, message: string): Promise<void> {
  await expect
    .poll(async () => {
      const s = await calibrationState(page);
      return !!s && s.status !== 'starting' && s.status !== 'no_person' && s.status !== 'error';
    }, { message, timeout: 90_000 })
    .toBe(true);
}

/** The game's video is the only one, sits in the stage, covers it and fills the screen. */
async function expectVideoFillsStage(page: Page): Promise<void> {
  const box = await page.evaluate(() => {
    const videos = document.querySelectorAll('video');
    const v = document.querySelector('.nt-game__stage video') as HTMLVideoElement | null;
    const stage = document.querySelector('.nt-game__stage');
    if (!v || !stage) return null;
    const r = v.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    return {
      count: videos.length,
      fit: getComputedStyle(v).objectFit,
      hasStream: v.srcObject instanceof MediaStream && v.srcObject.active,
      videoW: v.videoWidth,
      r: [r.x, r.y, r.width, r.height],
      s: [s.x, s.y, s.width, s.height],
      screen: [innerWidth, innerHeight],
    };
  });
  expect(box).not.toBeNull();
  expect(box!.count).toBe(1);
  expect(box!.fit).toBe('cover');
  expect(box!.hasStream).toBe(true);
  expect(box!.videoW).toBeGreaterThan(0);
  expect(box!.r).toEqual(box!.s);
  expect(box!.r).toEqual([0, 0, ...box!.screen]);
}

/**
 * The game's (fresh) video has its stream and frames. After a restart the new element is in the DOM before
 * getUserMedia resolves, and the debug targets may still show the previous stream's dummy for a moment.
 */
async function waitGameVideoStreams(page: Page, message: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const v = document.querySelector('.nt-game__stage video') as HTMLVideoElement | null;
          return !!v && v.srcObject instanceof MediaStream && v.srcObject.active && v.videoWidth > 0;
        }),
      { message, timeout: 20_000 },
    )
    .toBe(true);
}

/** Detection runs: a person dummy ("DUMMY n") is seen. Practice drones (ADR-0031) are dummies too but need no camera. */
const seesPerson = (s: GameDebugState): boolean => s.targets.some((t) => t.relation === 'dummy' && /^DUMMY \d+$/.test(t.name));

async function startPractice(page: Page): Promise<void> {
  await page.getByTestId('home-practice').click();
  await waitRoute(page, 'game');
  await waitForDebug(page, (s) => s.mode === 'practice' && seesPerson(s), 'detection runs (a dummy is seen)', 90_000);
}

async function exitPractice(page: Page): Promise<void> {
  await page.getByTestId('hud-exit').click();
  const confirm = page.getByTestId('confirm-sheet-ok');
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await waitRoute(page, 'home');
}

test('camera: every stream gets a fresh <video> that fills the stage', async () => {
  let player: Player | undefined;
  try {
    player = await launchPlayer('solo', 'solo_landscape', LANDSCAPE);
    const page = player.page;
    await page.addInitScript(installHooks);
    await openHome(player, 'Solo');

    // Outfit scan (selfie camera, mirrored).
    await page.getByTestId('home-scan').click();
    await waitRoute(page, 'calibrate');
    await waitScanSeesPerson(page, 'the outfit scan sees the person (selfie camera)');
    const selfie = await calVideo(page, 'selfie');
    expect(selfie).toMatchObject({ count: 1, inStage: true, streaming: true });
    expect(selfie.transform).not.toBe('none'); // scaleX(-1)

    // Flip to the back camera: a fresh element in the stage, not mirrored, and the scan keeps detecting on it.
    await page.getByTestId('cal-flip').click();
    await expect.poll(async () => (await calibrationState(page))?.facing).toBe('environment');
    await expect
      .poll(async () => {
        const v = await calVideo(page, null);
        return v.before === null && v.streaming;
      }, { message: 'a fresh, streaming element for the back camera', timeout: 20_000 })
      .toBe(true);
    await waitScanSeesPerson(page, 'the outfit scan sees the person (back camera)');
    const back = await calVideo(page, 'back');
    expect(back).toMatchObject({ count: 1, inStage: true, streaming: true, transform: 'none' });

    // And back to the selfie camera: fresh again, mirrored again.
    await page.getByTestId('cal-flip').click();
    await expect.poll(async () => (await calibrationState(page))?.facing).toBe('user');
    await expect
      .poll(async () => {
        const v = await calVideo(page, null);
        return v.before === null && v.streaming && v.transform !== 'none';
      }, { message: 'a fresh, mirrored element for the selfie camera', timeout: 20_000 })
      .toBe(true);
    expect((await calVideo(page, 'selfie-2')).count).toBe(1);

    // Cancelled once it analyses frames.
    await expect
      .poll(async () => (await calibrationState(page))?.samples ?? 0, { message: 'the outfit scan sees the person', timeout: 90_000 })
      .toBeGreaterThan(0);
    await page.getByTestId('cal-cancel').click();
    await waitRoute(page, 'home');

    // Practice right after the scan, then again.
    await startPractice(page);
    await expectVideoFillsStage(page);
    expect(await tagVideo(page, 'practice-1')).toBeNull();
    await exitPractice(page);
    await startPractice(page);
    await expectVideoFillsStage(page);
    expect(await tagVideo(page, 'practice-2')).toBeNull();

    // Background → the track ends (iOS) → foreground: the restarted camera uses a fresh element.
    await page.evaluate(() => {
      const w = window as unknown as { __setHidden: (h: boolean) => void; __endCamera: () => void };
      w.__setHidden(true);
      w.__endCamera();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => (window as unknown as { __setHidden: (h: boolean) => void }).__setHidden(false));
    await expect.poll(() => tagVideo(page, 'probe'), { message: 'a fresh element after the foreground restart', timeout: 20_000 }).toBeNull();
    await tagVideo(page, 'resumed');
    await waitGameVideoStreams(page, 'the foreground restart attached its stream');
    await waitForDebug(page, (s) => seesPerson(s), 'detection runs on the new element', 60_000);
    await expectVideoFillsStage(page);

    // The track ends while visible (camera taken by another app): the health check restarts it, again fresh.
    await page.evaluate(() => (window as unknown as { __endCamera: () => void }).__endCamera());
    await expect.poll(() => tagVideo(page, 'probe'), { message: 'a fresh element after the health-check restart', timeout: 20_000 }).toBeNull();
    await waitGameVideoStreams(page, 'the health-check restart attached its stream');
    await waitForDebug(page, (s) => seesPerson(s), 'detection runs after the health-check restart', 60_000);
    await expectVideoFillsStage(page);

    const log = await camLog(page);
    expect(log.violations).toEqual([]);
    // Scan (three facings) + two practice runs + two restarts.
    expect(log.assigns).toBeGreaterThanOrEqual(7);
    await exitPractice(page);
    expectNoErrors([player]);
  } finally {
    await closePlayers([player]);
  }
});
