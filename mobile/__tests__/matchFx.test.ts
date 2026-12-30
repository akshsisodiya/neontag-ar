// The match graphics on a pretended library: what they do when something is missing, slow or broken, and that nothing stays behind. What
// they draw is tested with the web app (client/src/fx) and, on the real Skia, in drawPixels.test.ts.

jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import { NativeMatchFx, forgetSlowPhone } from '../src/draw/NativeMatchFx';
import { graphicsStatus, matchGraphics, onGraphicsStatus, preloadMatchGraphics, resetMatchGraphics, weaponPicture } from '../src/draw/matchGraphics';
import { loadSkia } from '../src/draw/skia';
import type { HudRenderState, RenderTarget } from '../src/logic';
import { Canvas, Skia, fake } from './helpers/fakeSkia';
import { H, W, body, hudState, label, target } from './helpers/matchScene';

const HIT = { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' as const };
let now: number;
let fx: NativeMatchFx;
let detach: () => void;
let warn: jest.SpyInstance;

const start = (): void => {
  fx = new NativeMatchFx(() => now);
  detach = fx.attach(loadSkia());
  fx.resize(W, H, 2);
  fx.prepare('#00ff00', '#ff8800');
};
const loaded = (): Promise<void> => matchGraphics(loadSkia()).load();

beforeEach(() => {
  fake.reset();
  now = 10_000;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  forgetSlowPhone();
});
afterEach(async () => {
  resetMatchGraphics();
  jest.restoreAllMocks();
  jest.useRealTimers();
  // Files that were being read are freed when they arrive.
  await new Promise((r) => setTimeout(r, 0));
  expect(fake.alive.size).toBe(0);
});

function draw(targets: RenderTarget[] = [], hud: Partial<HudRenderState> = {}): string[] {
  const canvas = new Canvas();
  fx.beginFrame(canvas as never);
  fx.render(now, targets, hudState(hud));
  fx.endFrame();
  expect(canvas.depth).toBe(0);
  now += 16;
  return canvas.commands;
}
const frames = (n: number, targets: RenderTarget[] = []): string[] => {
  let last: string[] = [];
  for (let i = 0; i < n; i++) last = draw(targets);
  return last;
};
const count = (commands: string[], what: string): number => commands.filter((c) => c === what).length;
const texts = (commands: string[]): string[] => commands.filter((c) => c.startsWith('text ')).map((c) => c.slice(5));

it('draws the gun from its pictures once they are there, and the name over the head', async () => {
  start();
  expect(count(draw([target()]), 'atlas')).toBe(0);
  await loaded();
  const ready = frames(60, [target()]);
  expect(count(ready, 'atlas')).toBeGreaterThan(2);
  expect(texts(ready)).toContain('ANNA');
  expect(count(draw([target()], { showWeapon: false }), 'atlas')).toBeLessThan(count(ready, 'atlas'));
  expect(graphicsStatus()).toEqual({ state: 'ready', text: 'Match graphics are ready: 52 pictures.' });
});

it('a picture that cannot be read: says which, keeps drawing, and tries again', async () => {
  fake.missing = 'rifle';
  const heard = jest.fn();
  const stop = onGraphicsStatus(heard);
  start();
  await loaded();
  expect(graphicsStatus().state).toBe('incomplete');
  expect(graphicsStatus().text).toMatch(/^\d+ of 52 match pictures are missing \([\w.-]*rifle[\w.-]*: no such file\)\. Simple marks are drawn instead\.$/);
  expect(heard).toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  frames(60);
  // The plain gun: its outline, besides what the idle crosshair needs.
  const without = count(draw([], { showWeapon: false }), 'path');
  expect(count(draw(), 'path')).toBe(without + 2);
  fx.fire('rifle', { x: 400, y: 200 }, HIT, '#00ff00');
  expect(() => frames(60, [target()])).not.toThrow();
  expect(weaponPicture('rifle')).toBeUndefined();
  expect(weaponPicture('rail')).toMatch(/^data:image\/png;base64,/);

  // The next match finds them.
  fake.missing = null;
  fx.release();
  detach();
  start();
  await loaded();
  await new Promise((r) => setTimeout(r, 0));
  expect(graphicsStatus().state).toBe('ready');
  expect(weaponPicture('rifle')).toBeDefined();
  frames(60);
  expect(count(draw(), 'atlas')).toBeGreaterThan(2);
  stop();
});

it('a library that never answers for a file, as on Android, does not wait for ever', async () => {
  jest.useFakeTimers();
  const read = Skia.Data.fromURI;
  jest.spyOn(Skia.Data, 'fromURI').mockImplementation((uri) => (uri.includes('drone.iris') ? new Promise(() => undefined) : read(uri)));
  start();
  await jest.advanceTimersByTimeAsync(5000);
  expect(graphicsStatus().state).toBe('loading');
  await jest.advanceTimersByTimeAsync(15_000);
  expect(graphicsStatus()).toMatchObject({ state: 'incomplete', text: expect.stringContaining('drone.iris.webp: the file cannot be read') });
});

it('says it when the library does not start', () => {
  jest.spyOn(Skia, 'Paint').mockImplementation(() => {
    throw new Error('no Skia');
  });
  expect(() => preloadMatchGraphics()).not.toThrow();
  expect(graphicsStatus()).toEqual({ state: 'broken', text: 'Match graphics do not start on this phone: no Skia' });
  jest.restoreAllMocks();
  preloadMatchGraphics();
  expect(graphicsStatus().state).toBe('loading');
});

it('frees what it makes in a frame, over 5000 frames of heavy fighting', async () => {
  start();
  await loaded();
  frames(100);
  // Pictures of texts that nobody shows any more go with the garbage collector, which knows their size on phones. Everything else is freed at once.
  const others = (): number => [...fake.alive].filter((n) => n.constructor.name !== 'Image').length;
  const people = [0.2, 0.35, 0.5, 0.65, 0.8].map((x) => body(x));
  let most = 0;
  for (let i = 0; i < 5000; i++) {
    const targets = people.map((b, k) =>
      target({ trackId: k + 1, body: b, aimed: k === 2, label: label({ name: `P${(i >> 4) % 300}-${k}`, health: (i * 13) % 101 }) }),
    );
    fx.fire('rifle', { x: 420, y: 190 }, null, '#fff');
    fx.confirmHit({ ...HIT, trackId: 1 + (i % 5), zone: 'head' }, i % 90, i % 7 === 0, i % 11);
    fx.remoteFire(1, '#ff8800');
    if (i % 5 === 0) fx.damageTaken(12, '#ff0000');
    draw(targets, { crosshair: 'enemy', lowHealth: 0.5 });
    most = Math.max(most, others());
  }
  // Four paints, dashes, and the canvases of guns and sheets that were painted on again after they had been read.
  expect(most).toBeLessThan(60);
  fx.release();
  resetMatchGraphics();
  expect(others()).toBe(0);
  fake.alive.clear();
});

it('goes on without a canvas and with a new one', async () => {
  start();
  await loaded();
  frames(60);
  detach();
  expect(() => {
    fx.fire('rail', { x: 1, y: 1 }, null, '#fff');
    fx.render(now, [target()], hudState());
  }).not.toThrow();
  detach = fx.attach(loadSkia());
  expect(texts(draw([target()]))).toContain('ANNA');
});

it('starts anew after an error that repeats, with the size and colours it had', async () => {
  start();
  fx.discard();
  await new Promise((r) => setTimeout(r, 0));
  expect(fake.alive.size).toBe(0);
  expect(draw([target()])).toEqual([]);
  detach = fx.attach(loadSkia());
  await loaded();
  frames(60);
  expect(count(draw(), 'atlas')).toBeGreaterThan(2);
});

describe('on a phone that is too slow', () => {
  const play = (ms: number, step: number): void => {
    for (const end = now + ms; now < end; now += step - 16) draw([target()]);
  };
  const plain = (): boolean => matchGraphics(loadSkia()).engine.plain;

  it('draws less after four slow seconds, also in the next match', () => {
    start();
    play(4000, 33);
    expect(plain()).toBe(false);
    play(8000, 33);
    expect(plain()).toBe(true);
    fx.release();
    resetMatchGraphics();
    start();
    expect(plain()).toBe(true);
  });

  it('but not for one slow moment, nor at 60 pictures a second', () => {
    start();
    play(7000, 17);
    play(2000, 40);
    play(20_000, 17);
    expect(plain()).toBe(false);
  });
});
