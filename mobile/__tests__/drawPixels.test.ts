// The test load drawn by the real Skia: the WebAssembly build that react-native-skia brings for the web. It shows that the calls are valid
// and that the canvas stays transparent. It says nothing about the native part, which only a phone or an emulator runs.

import { readFileSync } from 'fs';
import { join } from 'path';
import { loadRealSkia, type RealSkia } from './helpers/realSkia';
import { NativeMatchFx } from '../src/draw/NativeMatchFx';
import { buildDroneBody, createDroneBody } from '../src/logic';
import { hudState, label, target } from './helpers/matchScene';
import { TEST_NAMES, createTestLoad } from '../src/draw/testLoad';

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

it('covers a small part of the picture and leaves the rest transparent', () => {
  const { module } = real;
  const { Skia } = module;
  const painter = createTestLoad(module);
  const surface = Skia.Surface.Make(W, H);
  if (!surface) throw new Error('no surface');
  const recorder = Skia.PictureRecorder();
  painter.paint(recorder.beginRecording(), W, H, 1234);
  const picture = recorder.finishRecordingAsPicture();
  surface.getCanvas().drawPicture(picture);
  surface.flush();
  const image = surface.makeImageSnapshot();
  const pixels = image.readPixels() as Uint8Array;
  expect(pixels).toHaveLength(W * H * 4);
  const alpha = (x: number, y: number): number => pixels[4 * (y * W + x) + 3];

  let covered = 0;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 0) covered++;
  const share = covered / (W * H);
  expect(share).toBeGreaterThan(0.05);
  expect(share).toBeLessThan(0.25);
  // Corners: nothing. Beside the middle: the crosshair. In the middle: its gap.
  for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]]) expect(alpha(x, y)).toBe(0);
  expect(alpha(W / 2 + 10, H / 2)).toBe(255);
  expect(alpha(W / 2 + 2, H / 2 + 2)).toBe(0);

  expect(real.texts()).toEqual([...TEST_NAMES]);
  painter.dispose();
});

it('draws a whole match: a plate, a drone, the scope and the edges, and leaves the rest of the picture free', () => {
  const { module } = real;
  const { Skia } = module;
  let now = 5000;
  const fx = new NativeMatchFx(() => now);
  const detach = fx.attach(module);
  fx.resize(W, H);
  const surface = Skia.Surface.Make(W, H);
  if (!surface) throw new Error('no surface');
  const pixels = (hud: Parameters<typeof hudState>[0]): Uint8Array => {
    const recorder = Skia.PictureRecorder();
    fx.beginFrame(recorder.beginRecording());
    fx.render(
      now,
      [
        target({ aimed: true, label: label({ confidence: 0.4, shield: { frac: 0.5, timeFrac: 0.5 } }) }),
        target({ trackId: 2, body: buildDroneBody(200, 180, 80, 0.2, createDroneBody()), drone: { warp: 1, bank: 0.2, damage: 0.5 }, label: label({ name: 'Drone', relation: 'dummy' }) }),
      ],
      hudState(hud),
    );
    fx.endFrame();
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color('transparent'));
    canvas.drawPicture(recorder.finishRecordingAsPicture());
    surface.flush();
    return surface.makeImageSnapshot().readPixels() as Uint8Array;
  };
  const alpha = (p: Uint8Array, x: number, y: number): number => p[4 * (y * W + x) + 3];

  const calm = pixels({ crosshair: 'enemy' });
  let covered = 0;
  for (let i = 3; i < calm.length; i += 4) if (calm[i] > 0) covered++;
  expect(covered / (W * H)).toBeGreaterThan(0.01);
  expect(covered / (W * H)).toBeLessThan(0.1);
  expect(alpha(calm, 2, 2)).toBe(0);
  // The core of the drone, and the dot in the middle of the crosshair.
  expect(alpha(calm, 200, 180)).toBe(255);
  expect(alpha(calm, W / 2, H / 2)).toBe(255);

  fx.damageTaken(60);
  now += 20;
  expect(alpha(pixels({}), 2, 200)).toBeGreaterThan(80);
  now += 5000;
  const scoped = pixels({ zoom: 1.5 });
  expect(alpha(scoped, 20, 20)).toBeGreaterThan(200);
  expect(alpha(scoped, W / 2 + 60, H / 2 + 60)).toBe(0);
  detach();
});
