// The match graphics drawn by the real Skia: the WebAssembly build that react-native-skia brings for the web. It shows that the calls are valid
// and that the canvas stays transparent. It says nothing about the native part, which only a phone or an emulator runs.

import { readFileSync } from 'fs';
import { join } from 'path';
import { loadRealSkia, type RealSkia } from './helpers/realSkia';
import { NativeMatchFx } from '../src/draw/NativeMatchFx';
import { graphicsStatus, matchGraphics, resetMatchGraphics, weaponPicture } from '../src/draw/matchGraphics';
import { SkiaGraphics, type SkiaContext } from '../src/draw/skiaCanvas';
import { buildDroneBody, createDroneBody, type HudRenderState, type RenderTarget } from '../src/logic';
import { body, hudState, label, target } from './helpers/matchScene';

const W = 844;
const H = 390;

let real: RealSkia;
beforeAll(async () => {
  real = await loadRealSkia();
}, 60_000);

it('installs the native part once and finds everything the app uses inside the package', () => {
  expect(real.install).toHaveBeenCalledTimes(1);
  const { Skia, SkiaPictureView, PaintStyle, FontWeight } = real.module;
  expect(typeof Skia.PictureRecorder).toBe('function');
  expect(typeof SkiaPictureView).toBe('function');
  expect([PaintStyle.Stroke, FontWeight.SemiBold]).toEqual([1, 600]);
});

const library = join(__dirname, '../node_modules/react-native-skia');

// The types promise dispose() for every object. Without it in the C++ class, the call throws on phones and nowhere else.
it.each([
  ['Paint', true],
  ['Paragraph', true],
  ['Picture', true],
  ['PictureRecorder', true],
  ['ParagraphBuilder', false],
  ['Surface', true],
  ['Image', true],
  ['Path', true],
  ['PathBuilder', true],
  ['PathEffect', true],
  ['Shader', true],
  ['Data', true],
])('knows whether a native %s has dispose()', (name, has) => {
  const source = readFileSync(join(library, `cpp/api/JsiSk${name}.h`), 'utf8');
  expect(source).toContain('definePrototype');
  expect(source.includes('installCommon(')).toBe(has);
});

it('has the notices of the installed library in the app', () => {
  const version = (name: string): string => (JSON.parse(readFileSync(join(library, '..', name, 'package.json'), 'utf8')) as { version: string }).version;
  const notices = readFileSync(join(__dirname, '../modules/neontag-native/notices/third-party-notices.txt'), 'utf8');
  // A new version can contain other libraries: check them and their licences again before changing the numbers in the file (ADR-0048).
  expect(notices).toContain(`react-native-skia ${version('react-native-skia')} `);
  expect(version('react-native-skia-android')).toBe(version('react-native-skia-apple-ios'));
  expect(notices).toContain(`react-native-skia-apple-ios ${version('react-native-skia-apple-ios')})`);
  expect(notices).toContain(readFileSync(join(library, 'LICENSE.md'), 'utf8').trim());
});

const HIT = { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' as const };

/** One match on the real library. */
function scene() {
  const { module } = real;
  const { Skia } = module;
  let now = 5000;
  const fx = new NativeMatchFx(() => now);
  fx.attach(module);
  fx.resize(W, H, 2);
  fx.prepare('#8FD3CA', '#E2C48F');
  const surface = Skia.Surface.Make(W, H);
  if (!surface) throw new Error('no surface');
  const recorder = Skia.PictureRecorder();
  /** `ms` later; returns the calls into the library that the frame took. */
  const frame = (ms: number, targets: RenderTarget[] = [], hud: Partial<HudRenderState> = {}) => {
    now += ms;
    real.takeCalls();
    const start = process.hrtime.bigint();
    fx.beginFrame(recorder.beginRecording());
    fx.render(now, targets, hudState(hud));
    fx.endFrame();
    const picture = recorder.finishRecordingAsPicture();
    const took = Number(process.hrtime.bigint() - start) / 1e6;
    const calls = [...real.takeCalls().values()].reduce((a, b) => a + b, 0);
    return { picture, calls, took };
  };
  const pixels = (...args: Parameters<typeof frame>): Uint8Array => {
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color('transparent'));
    canvas.drawPicture(frame(...args).picture);
    surface.flush();
    return surface.makeImageSnapshot().readPixels() as Uint8Array;
  };
  return { fx, frame, pixels };
}
const alpha = (p: Uint8Array, x: number, y: number): number => p[4 * (y * W + x) + 3];
/** Share of a part of the picture where something is drawn. */
const covered = (p: Uint8Array, x0 = 0, y0 = 0, x1 = W, y1 = H): number => {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (alpha(p, x, y) > 40) n++;
  return n / ((x1 - x0) * (y1 - y0));
};
/** Above the gun, which always moves a little. */
const changed = (a: Uint8Array, b: Uint8Array): number => {
  let n = 0;
  for (let i = 0; i < 4 * W * (H / 2 - 5); i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 40) n++;
  return n / (W * H);
};

describe('a match', () => {
  let s: ReturnType<typeof scene>;
  beforeAll(async () => {
    s = scene();
    await matchGraphics(real.module).load();
    // Sheets and guns are prepared one per frame.
    for (let i = 0; i < 60; i++) s.frame(16);
  }, 60_000);
  afterAll(resetMatchGraphics);

  it('decodes every picture of the web app', () => {
    expect(graphicsStatus()).toEqual({ state: 'ready', text: 'Match graphics are ready: 52 pictures.' });
    expect(Buffer.from(weaponPicture('rail')?.split(',')[1] ?? '', 'base64').toString('latin1', 1, 4)).toBe('PNG');
  });

  it.each(['blaster', 'rifle', 'rail', 'nova'] as const)('%s: a gun at the lower edge, and nothing over the rest of the camera picture', (weapon) => {
    s.fx.clear();
    s.pixels(1000, [], { weapon });
    const p = s.pixels(1000, [], { weapon });
    expect(covered(p, W / 2, H / 2, (W * 3) / 4, H)).toBeGreaterThan(0.15);
    for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]]) expect(alpha(p, x, y)).toBe(0);
    expect(covered(p, 0, 0, W / 2 - 60, H)).toBe(0);
    expect(covered(p, W / 2, H / 2, (W * 3) / 4, H)).toBeGreaterThan(5 * covered(s.pixels(16, [], { weapon, showWeapon: false }), W / 2, H / 2, (W * 3) / 4, H));
  });

  it('a shot: flash, recoil, damage; gone after two seconds', () => {
    const people = [target({ aimed: true })];
    s.fx.clear();
    s.pixels(2000, people);
    const calm = s.pixels(16, people, { reducedMotion: true });
    s.fx.fire('rifle', { x: W / 2, y: H / 2 }, HIT, '#8FD3CA');
    s.fx.confirmHit(HIT, 20, false);
    s.frame(16, people);
    const shot = s.pixels(33, people);
    expect(changed(shot, calm)).toBeGreaterThan(0.001);
    s.frame(2500, people);
    expect(changed(s.pixels(16, people, { reducedMotion: true }), calm)).toBeLessThan(changed(shot, calm) / 4);
  });

  it('a drone, the edges after damage, the scope', () => {
    s.fx.clear();
    const drone = target({ trackId: 2, body: buildDroneBody(200, 180, 80, 0.2, createDroneBody()), drone: { warp: 1, bank: 0.2, damage: 0.5 }, label: label({ name: 'Drone', relation: 'dummy' }) });
    expect(alpha(s.pixels(3000, [drone]), 200, 180)).toBe(255);
    s.fx.damageTaken(60, '#ff0000');
    s.frame(1);
    expect(alpha(s.pixels(30), 2, 200)).toBeGreaterThan(20);
    s.frame(5000, [], { zoom: 1.5 });
    const scoped = s.pixels(1000, [], { zoom: 1.5 });
    expect(alpha(scoped, 20, 20)).toBeGreaterThan(200);
    expect(alpha(scoped, W / 2 + 60, H / 2 + 60)).toBeLessThan(20);
    // No bright seams: the cover is even.
    for (let y = 0; y < H; y++) expect(Math.abs(alpha(scoped, 20, y) - 235)).toBeLessThan(3);
    for (let x = 0; x < W; x++) expect(Math.abs(alpha(scoped, x, 3) - 235)).toBeLessThan(3);
  });

  // Calls cost time on the JS thread of a phone. MEASURE=1 prints the numbers of docs/decisions/0055.
  it.each([
    ['nobody in view', 0, false, 45],
    ['one person', 1, false, 85],
    ['one person, automatic fire', 1, true, 210],
    ['seven people', 7, false, 270],
    ['seven people, everybody shoots', 7, true, 400],
  ])('%s: few calls into the library per frame', (name, n, fight, limit) => {
    const people = Array.from({ length: n }, (_, i) => body(0.2 + 0.1 * i)).map((b, i) => target({ trackId: i + 1, body: b, aimed: i === 0, label: label({ playerId: `p${i}`, name: `Player ${i}` }) }));
    s.fx.clear();
    for (let i = 0; i < 40; i++) s.frame(100, people, { crosshair: 'enemy' });
    let calls = 0;
    let took = 0;
    let most = 0;
    for (let i = 0; i < 300; i++) {
      if (fight && i % 7 === 0) {
        s.fx.fire('rifle', { x: W / 2, y: H / 2 }, HIT, '#8FD3CA');
        s.fx.confirmHit(HIT, 10, false);
      }
      if (fight && n > 1 && i % 5 === 0) s.fx.remoteFire(1 + (i % n), '#E5867A');
      const f = s.frame(16.7, people, { crosshair: n > 0 ? 'enemy' : 'idle' });
      f.picture.dispose();
      calls += f.calls;
      took += f.took;
      most = Math.max(most, f.calls);
    }
    if (process.env.MEASURE) process.stdout.write(`${name}: ${(calls / 300).toFixed(0)} calls per frame, at most ${most}; ${(took / 300).toFixed(2)} ms\n`);
    expect(calls / 300).toBeLessThan(limit);
  });
});

describe('the canvas for the web code', () => {
  /** What was drawn on a canvas of 40 x 40, red green blue alpha of a pixel. */
  const paint = (draw: (ctx: SkiaContext, g: SkiaGraphics) => void): ((x: number, y: number) => number[]) => {
    const g = new SkiaGraphics(real.module);
    const canvas = g.createCanvas(40, 40) as unknown as { sk: { readPixels(): Uint8Array }; getContext(kind: '2d'): SkiaContext };
    draw(canvas.getContext('2d'), g);
    const p = canvas.sk.readPixels();
    g.dispose();
    return (x, y) => [...p.slice(4 * (y * 40 + x), 4 * (y * 40 + x) + 4)];
  };
  const RED = [255, 0, 0, 255];
  const NONE = [0, 0, 0, 0];

  it('matrix, save and restore', () => {
    const at = paint((c) => {
      c.fillStyle = '#ff0000';
      c.save();
      c.translate(20, 20);
      c.rotate(Math.PI / 2);
      c.scale(2, 1);
      c.fillRect(0, 0, 5, 5); // to x 15..20, y 20..30
      c.restore();
      c.fillRect(0, 0, 3, 3);
    });
    expect([at(17, 28), at(1, 1), at(22, 22), at(17, 32)]).toEqual([RED, RED, NONE, NONE]);
  });

  it('a path keeps the matrix it was made with, and even-odd leaves the hole', () => {
    const at = paint((c) => {
      c.beginPath();
      c.rect(0, 0, 40, 40);
      c.arc(20, 20, 10, 0, Math.PI * 2);
      c.scale(0.01, 0.01);
      c.fillStyle = '#ff0000';
      c.fill('evenodd');
    });
    expect([at(2, 2), at(20, 20), at(20, 5)]).toEqual([RED, NONE, RED]);
  });

  it('clips until restore', () => {
    const at = paint((c) => {
      c.fillStyle = '#ff0000';
      c.save();
      c.beginPath();
      c.rect(0, 0, 10, 40);
      c.clip();
      c.fillRect(0, 0, 40, 10);
      c.restore();
      c.fillRect(0, 30, 40, 10);
    });
    expect([at(5, 5), at(20, 5), at(20, 35)]).toEqual([RED, NONE, RED]);
  });

  it('source-in also clears what the shape does not cover', () => {
    const at = paint((c) => {
      c.fillStyle = '#00ff00';
      c.fillRect(0, 0, 40, 20);
      c.globalCompositeOperation = 'source-in';
      c.fillStyle = '#ff0000';
      c.fillRect(0, 0, 20, 40);
    });
    expect([at(5, 5), at(30, 5), at(5, 30)]).toEqual([RED, NONE, NONE]);
  });

  it('gradients: a line, and a circle that begins inside', () => {
    const line = paint((c) => {
      const g = c.createLinearGradient(0, 0, 40, 0);
      g.addColorStop(0, '#000');
      g.addColorStop(1, '#ff0000');
      c.fillStyle = g;
      c.fillRect(0, 0, 40, 40);
    });
    expect(line(20, 20)[0]).toBeGreaterThan(110);
    expect(line(20, 20)[0]).toBeLessThan(150);
    const round = paint((c) => {
      const g = c.createRadialGradient(20, 20, 10, 20, 20, 20);
      g.addColorStop(0, '#ff0000');
      g.addColorStop(1, '#000');
      c.fillStyle = g;
      c.fillRect(0, 0, 40, 40);
    });
    expect(round(20, 26)[0]).toBeGreaterThan(245);
    expect(round(20, 35)[0]).toBeLessThan(140);
  });

  it('pictures: turned ones in one call with their own opacity, mirrored ones too', () => {
    const at = paint((c, g) => {
      const sheet = g.createCanvas(10, 10);
      const s = sheet.getContext('2d') as unknown as SkiaContext;
      s.fillStyle = '#ff0000';
      s.fillRect(0, 0, 5, 10); // left half
      real.takeCalls();
      for (const [x, y, a] of [[10, 10, 1], [30, 10, 0.5]]) {
        c.save();
        c.translate(x, y);
        c.rotate(Math.PI);
        c.globalAlpha = a;
        c.drawImage(sheet, -5, -5, 10, 10); // the left half is on the right now
        c.restore();
      }
      c.save();
      c.translate(10, 30);
      c.scale(-1, 1);
      c.drawImage(sheet, -5, -5, 10, 10);
      c.restore();
      c.fillRect(0, 0, 0, 0);
      expect(real.takeCalls().get('Canvas.drawAtlas')).toBe(1);
    });
    expect([at(12, 10), at(7, 10), at(12, 30), at(7, 30)]).toEqual([RED, NONE, RED, NONE]);
    expect(at(32, 10)[3]).toBeGreaterThan(120);
    expect(at(32, 10)[3]).toBeLessThan(135);
  });

  it('text: around the middle, with an outline', () => {
    const at = paint((c) => {
      c.font = "600 30px 'Inter Tight Variable'";
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = '#ff0000';
      c.fillText('I', 20, 20);
    });
    expect(at(20, 20)).toEqual(RED);
    expect([at(20, 6), at(20, 34), at(8, 20)]).toEqual([NONE, NONE, NONE]);
  });
});
