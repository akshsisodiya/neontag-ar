// Hidden movement test page (issue #94, ADR-0043): one filming phone and two player phones against the production build.
// The people in the fake camera stand still, so a phone that moves must speak AGAINST them and a resting phone must say
// nothing. That a phone in moving hands fits is tested with made-up recordings (scripts/motion-test, page.test.ts).
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BODY_POINTS } from '../shared/motionMatch';
import { recordingProblem, type Recording } from '../shared/motionTest';
import type { FilmDebug } from '../client/motion-test/filmPage';
import { BASE_URL, LANDSCAPE, ROOT, closePlayers, expectNoErrors, launchPlayer, type Player } from './helpers';

/** The address in links and QR codes. */
const PAGE = '/motion-test/index.html';

const film = (page: Page): Promise<FilmDebug> => page.evaluate(() => (window as unknown as { __motionTest: () => FilmDebug }).__motionTest());

/** Sensor events of a phone held sideways, like Android: a turn with a free zero and one against north. */
async function moveSensors(page: Page, moving: boolean): Promise<void> {
  await page.evaluate((mv) => {
    const w = window as unknown as { sensorTimer?: number };
    clearInterval(w.sensorTimer);
    w.sensorTimer = window.setInterval(() => {
      const t = performance.now();
      const turn = mv ? 40 * Math.sin(t / 600) : 0.2 * Math.sin(t / 600);
      const send = (type: string, alpha: number, absolute: boolean): void =>
        void window.dispatchEvent(new DeviceOrientationEvent(type, { alpha: (alpha + 720) % 360, beta: 1, gamma: -80 + (mv ? 6 * Math.sin(t / 430) : 0), absolute }));
      send('deviceorientation', turn, false);
      send('deviceorientationabsolute', turn + 120, true);
    }, 16);
  }, moving);
}

async function startFilm(p: Player): Promise<string> {
  await p.page.goto(PAGE);
  await p.page.getByTestId('choose-film').click();
  await expect(p.page.getByTestId('consent')).toContainText('never sent and never saved');
  await moveSensors(p.page, false);
  // The speed check needs to know the phone: no start without it.
  await p.page.getByTestId('film-start').click();
  await expect(p.page.getByTestId('film-error')).toContainText('what kind of phone');
  await p.page.getByTestId('film-class').selectOption('cheap-android');
  await p.page.getByTestId('film-start').click();
  await expect(p.page.getByTestId('film-code')).toHaveText(/^[A-HJ-NP-Z2-9]{6}$/);
  return (await p.page.getByTestId('film-code').textContent()) ?? '';
}

async function joinPhone(p: Player, code: string, name: string, moving: boolean): Promise<void> {
  await p.page.goto(`${PAGE}#${code}`);
  await expect(p.page.getByTestId('join-code')).toHaveValue(code);
  await expect(p.page.getByTestId('consent')).toContainText('close the page');
  if (name) await p.page.getByTestId('join-name').fill(name);
  await moveSensors(p.page, moving);
  await p.page.getByTestId('join-go').click();
  await expect(p.page.getByTestId('player')).toHaveAttribute('data-state', 'sending');
}

/** Answers the next question of the page and returns its text. */
const answer = (page: Page, yes: boolean): Promise<string> =>
  new Promise((resolve) => page.once('dialog', (d) => void (yes ? d.accept() : d.dismiss()).then(() => resolve(d.message()))));

test('one phone films, two send: live table, marks, recording, saved file, evaluation', async ({}, info) => {
  const players: Player[] = [];
  try {
    const cam = await launchPlayer('film', 'duo_landscape', LANDSCAPE);
    players.push(cam);
    const code = await startFilm(cam);
    const a = await launchPlayer('A', 'empty_room', LANDSCAPE);
    players.push(a);
    await joinPhone(a, code, '', true);
    const b = await launchPlayer('B', 'empty_room', LANDSCAPE);
    players.push(b);
    await joinPhone(b, code, 'Resting', false);
    await expect(a.page.getByTestId('player-letter')).toHaveText('A');
    await expect(a.page.getByTestId('player-name')).toHaveText('Player A');
    await expect(b.page.getByTestId('player-letter')).toHaveText('B');
    await expect(a.page.getByTestId('player-numbers')).toHaveText(/compass \d+° · clock ±\d+ ms/);
    await expect(cam.page.getByTestId('film-phones')).toContainText('A · Player A: sending');
    await expect(cam.page.getByTestId('film-phones')).toContainText('B · Resting: sending');

    // Two people seen; the moving phone is contradicted, the resting one gives no evidence.
    await expect.poll(async () => (await film(cam.page)).people.length, { timeout: 90_000 }).toBe(2);
    await expect
      .poll(async () => (await film(cam.page)).rows.map((r) => [r.fits[0]?.status, (r.fits[0]?.score ?? 0) < 0, r.fits[1]?.status]), { timeout: 60_000 })
      .toEqual([['compared', true, 'still'], ['compared', true, 'still']]);
    await expect(cam.page.getByTestId('film-table').locator('tbody tr')).toHaveCount(2);
    await expect(cam.page.getByTestId('film-speed')).toHaveText(/[1-9][\d.]* detections per second, \d+ ms each, looks for up to 4/);

    // The filming phone comes to rest, for example on a tripod: Chrome then sends no more events. Its position still counts.
    await cam.page.evaluate(() => clearInterval((window as unknown as { sensorTimer: number }).sensorTimer));
    await cam.page.waitForTimeout(5500);

    // Record and mark.
    await cam.page.getByTestId('film-record').click();
    await expect(a.page.getByTestId('player-state')).toHaveText('Sending · being recorded');
    await expect(cam.page.getByTestId('film-hint')).toContainText('2 people without a mark');
    const [left, right] = (await film(cam.page)).positions.sort((x, y) => x.x - y.x);
    await cam.page.mouse.click(left.x, left.y);
    await cam.page.getByTestId('mark-0').click();
    await cam.page.mouse.click(right.x, right.y);
    await cam.page.getByTestId('mark-bystander').click();
    await expect(cam.page.getByTestId('film-hint')).not.toContainText('without a mark');
    await cam.page.waitForTimeout(6000);

    // A phone that opens the link again in a new tab gets its letter back.
    const tab = await b.page.context().newPage();
    await b.page.close();
    b.page = tab;
    await joinPhone(b, code, 'Resting', false);
    await expect(b.page.getByTestId('player-letter')).toHaveText('B');
    await expect(cam.page.getByTestId('film-phones').locator('.dot')).toHaveCount(2);

    await cam.page.getByTestId('film-record').click();
    await expect(cam.page.getByTestId('film-rec-state')).toContainText('Recording ready');
    await expect(a.page.getByTestId('player-state')).toHaveText('Sending');
    const [download] = await Promise.all([cam.page.waitForEvent('download'), cam.page.getByTestId('film-save').click()]);
    expect(download.suggestedFilename()).toMatch(/^lightops-motion-\d{8}-\d{4}\.json$/);
    const file = info.outputPath('recording.json');
    await download.saveAs(file);
    const text = readFileSync(file, 'utf8');
    const rec = JSON.parse(text) as Recording;
    expect(recordingProblem(rec, BODY_POINTS.length)).toBeNull();
    expect(text).not.toContain('Resting');
    expect(rec.film).toMatchObject({ phoneClass: 'cheap-android', facing: 'environment' });
    expect(rec.film.samples.length).toBeGreaterThan(50);
    expect(rec.film.samples[rec.film.samples.length - 1][0]).toBeGreaterThan(rec.durationMs - 1500);
    expect(rec.phones.map((p) => [p.slot, p.compass, p.samples.length > 40])).toEqual([[0, 'absolute', true], [1, 'absolute', true]]);
    expect(rec.truth.map((m) => m[2])).toEqual([0, 'bystander']);
    expect(rec.people.length).toBeGreaterThan(20);
    expect(Math.max(...rec.phones[0].samples.map((s) => s[0]))).toBeGreaterThan(5000);
    const out = execFileSync('npx', ['tsx', 'scripts/motion-test/evaluate.ts', file], { cwd: ROOT, encoding: 'utf8' });
    expect(out).toContain('OVERALL (first four rows): TOO LITTLE DATA');

    // A phone whose sensors stop says so.
    await a.page.evaluate(() => clearInterval((window as unknown as { sensorTimer: number }).sensorTimer));
    await expect(a.page.getByTestId('player')).toHaveAttribute('data-state', 'problem', { timeout: 15_000 });
    await expect(a.page.getByTestId('player-state')).toHaveText('The sensors give nothing');

    // The page cannot know whether the file was written: it keeps it and asks before it throws it away.
    await expect(cam.page.getByTestId('film-rec-state')).toContainText('is in your downloads');
    const asked = answer(cam.page, false);
    await cam.page.getByTestId('film-record').click();
    expect(await asked).toContain('really in your downloads');
    await expect(cam.page.getByTestId('film-save')).toBeVisible();
    expect((await film(cam.page)).recording).toBe(false);

    // The end is the end for everybody.
    const last = answer(cam.page, true);
    await cam.page.getByTestId('film-end').click();
    await last;
    await expect(b.page.getByTestId('player-state')).toHaveText('Not sending');
    expectNoErrors(players);
  } finally {
    await closePlayers(players);
  }
});

test('looks for up to 8 people: more than 4 are found', async () => {
  const cam = await launchPlayer('film', 'crowd_landscape', LANDSCAPE);
  try {
    await startFilm(cam);
    // `poses` is what the limit controls. The tracker holds people for a moment, so `people` can be more.
    await expect.poll(async () => (await film(cam.page)).poses, { timeout: 90_000 }).toBe(4);
    for (let i = 0; i < 10; i++) {
      await cam.page.waitForTimeout(300);
      expect((await film(cam.page)).poses).toBeLessThanOrEqual(4);
    }
    await cam.page.getByTestId('film-max8').click();
    await expect.poll(async () => (await film(cam.page)).poses, { timeout: 90_000 }).toBeGreaterThan(4);
    await expect(cam.page.getByTestId('film-speed')).toContainText('up to 8 people');
    expectNoErrors([cam]);
  } finally {
    await closePlayers([cam]);
  }
});

test('camera lost while the page is open: says so, records nothing, comes back by itself', async () => {
  const cam = await launchPlayer('film', 'duo_landscape', LANDSCAPE);
  try {
    await startFilm(cam);
    await expect.poll(async () => (await film(cam.page)).poses, { timeout: 90_000 }).toBeGreaterThan(0);
    await cam.page.getByTestId('film-record').click();
    await expect.poll(async () => (await film(cam.page)).rowsStored).toBeGreaterThan(0);
    // Another app takes the camera, and the next try finds it busy.
    await cam.page.evaluate(() => {
      const md = navigator.mediaDevices, real = md.getUserMedia.bind(md);
      (window as unknown as { cameraFree: () => void }).cameraFree = () => (md.getUserMedia = real);
      md.getUserMedia = () => Promise.reject(new DOMException('busy', 'NotReadableError'));
      const track = (document.querySelector('video')?.srcObject as MediaStream).getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    await expect(cam.page.getByTestId('film-hint')).toContainText('The camera has stopped, nothing is recorded');
    await expect(cam.page.getByTestId('film-hint')).toContainText('busy', { timeout: 10_000 });
    await expect(cam.page.getByTestId('film-speed')).toContainText('No detection');
    const { frames, rowsStored } = await film(cam.page);
    await cam.page.waitForTimeout(1500);
    expect(await film(cam.page)).toMatchObject({ frames, rowsStored, recording: true });
    // A change of the limit in between must not start on a dead picture.
    await cam.page.getByTestId('film-max8').click();
    await cam.page.evaluate(() => (window as unknown as { cameraFree: () => void }).cameraFree());
    await expect.poll(async () => (await film(cam.page)).rowsStored, { timeout: 60_000 }).toBeGreaterThan(rowsStored);
    await expect(cam.page.getByTestId('film-hint')).not.toContainText('camera has stopped');
    expectNoErrors([cam]);
  } finally {
    await closePlayers([cam]);
  }
});

test('hidden from the game: own files, no service worker, not answered by the game, wrong code explained', async () => {
  const p = await launchPlayer('visitor', 'empty_room', LANDSCAPE);
  try {
    // The game installs its service worker first.
    await p.page.goto('/');
    await p.page.getByTestId('screen-home').waitFor();
    await p.page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r));
    });
    const seen: string[] = [];
    p.page.on('request', (r) => seen.push(new URL(r.url()).pathname));
    await p.page.reload();
    await p.page.getByTestId('screen-home').waitFor();
    expect(seen.filter((x) => x.startsWith('/motion-test'))).toEqual([]);
    expect(await p.page.content()).not.toContain('motion-test');
    const cached = await p.page.evaluate(async () => {
      const urls: string[] = [];
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
      return urls;
    });
    expect(cached.some((u) => u.includes('motion-test'))).toBe(false);

    for (const path of ['/motion-test/', '/motion-test', PAGE]) {
      await p.page.goto(path);
      await expect(p.page.getByTestId('choose')).toBeVisible();
      expect(await p.page.locator('meta[name=robots]').getAttribute('content')).toContain('noindex');
    }
    const cachedAfter = await p.page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat());
    expect(cachedAfter.some((u) => u.includes('motion-test'))).toBe(false);

    let blocked = false;
    await p.page.routeWebSocket('**/motion-test/ws', (ws) => (blocked ? void ws.close({ code: 1011 }) : void ws.connectToServer()));
    await p.page.goto(`${BASE_URL}${PAGE}#ZZZZZZ`);
    // Only the part behind # changes: the page reloads itself.
    await expect(p.page.getByTestId('join-code')).toHaveValue('ZZZZZZ');
    await moveSensors(p.page, true);
    await p.page.getByTestId('join-go').click();
    await expect(p.page.getByTestId('join-error')).toContainText('No test with this code');
    expectNoErrors([p]);

    // No way to the server: said, not hidden. Then the right code in the same page.
    const cam = await launchPlayer('film', 'empty_room', LANDSCAPE);
    try {
      const code = await startFilm(cam);
      await p.page.getByTestId('join-code').fill(code);
      blocked = true;
      await p.page.getByTestId('join-go').click();
      await expect(p.page.getByTestId('join-progress')).toHaveText('Connecting ...');
      await expect(p.page.getByTestId('join-progress')).toContainText('No connection to the server', { timeout: 10_000 });
      blocked = false;
      await expect(p.page.getByTestId('player')).toHaveAttribute('data-state', 'sending', { timeout: 20_000 });
      await expect(cam.page.getByTestId('film-phones')).toContainText('A · Player A: sending');
    } finally {
      await closePlayers([cam]);
    }
  } finally {
    await closePlayers([p]);
  }
});
