// The test load drawn by the real Skia: the WebAssembly build that react-native-skia brings for the web. It shows that the calls are valid
// and that the canvas stays transparent. It says nothing about the native part, which only a phone or an emulator runs.

import { loadRealSkia, type RealSkia } from './helpers/realSkia';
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
