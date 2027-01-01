// PoseEngine per-frame logic with a stubbed MediaPipe landmarker: when MediaPipe's tracking state is dropped
// (VIS-4) and that only the descriptor regions are read back (VIS-6).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTFIT_BYTES } from '../../../shared/constants';
import type { CropRect, Landmark } from '../types';
import type { ImageDataLike, PixelRect } from './descriptor';
import { PoseEngine, trackingResetNeeded, type EngineInput } from './poseEngine';
import { makeImage, paintPerson, uprightPose } from './test-helpers';

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const W = 320;
const H = 480;
const POSE = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });

/** Engine whose landmarker records what it analyses: 'blank' for the tracking-reset frame, 'frame' otherwise. */
function engineWithStub(poses: Landmark[][] = [POSE]) {
  const calls: string[] = [];
  const engine = new PoseEngine();
  const landmarker = {
    detectForVideo(source: unknown) {
      const blank = source instanceof FakeImageData;
      calls.push(blank ? 'blank' : 'frame');
      return { landmarks: blank ? [] : poses.map((p) => p.map((l) => ({ x: l.x, y: l.y, z: l.z, visibility: l.v }))), close: () => undefined };
    },
    close: () => undefined,
  };
  (engine as unknown as { landmarker: unknown }).landmarker = landmarker;
  return { engine, calls };
}

class FakeImageData {
  readonly data: Uint8ClampedArray;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

function input(over: Partial<EngineInput> = {}, reads: PixelRect[] = []): EngineInput {
  const img = makeImage(over.width ?? W, over.height ?? H, [200, 200, 200]);
  paintPerson(img, POSE, [196, 22, 28], [52, 78, 140]);
  return {
    source: {} as TexImageSource,
    width: W,
    height: H,
    timestamp: performance.now(),
    crop: FULL,
    readPixels: (r): ImageDataLike => {
      reads.push(r);
      const data = new Uint8ClampedArray(r.w * r.h * 4);
      for (let y = 0; y < r.h; y++) data.set(img.data.subarray(((r.y + y) * img.width + r.x) * 4, ((r.y + y) * img.width + r.x + r.w) * 4), y * r.w * 4);
      return { data, width: r.w, height: r.h, x: r.x, y: r.y, frameWidth: img.width, frameHeight: img.height };
    },
    ...over,
  };
}

beforeEach(() => {
  vi.stubGlobal('ImageData', FakeImageData);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('trackingResetNeeded', () => {
  const prev = { crop: FULL, width: 640, height: 360 };
  it('is needed when the crop, the input size or the scene changes, never before the first frame', () => {
    expect(trackingResetNeeded(null, { ...prev, resetTracking: true })).toBe(false);
    expect(trackingResetNeeded(prev, { ...prev })).toBe(false);
    expect(trackingResetNeeded(prev, { ...prev, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } })).toBe(true);
    expect(trackingResetNeeded(prev, { crop: FULL, width: 360, height: 640 })).toBe(true);
    expect(trackingResetNeeded(prev, { ...prev, resetTracking: true })).toBe(true);
  });
});

describe('PoseEngine.detect', () => {
  it('drops MediaPipe tracking (blank frame) after a size change or a new scene, and only then', async () => {
    const { engine, calls } = engineWithStub();
    await engine.detect(input());
    await engine.detect(input());
    expect(calls).toEqual(['frame', 'frame']);
    await engine.detect(input({ width: H, height: W })); // rotated
    expect(calls.slice(2)).toEqual(['blank', 'frame']);
    await engine.detect(input({ width: H, height: W, resetTracking: true })); // camera flipped
    expect(calls.slice(4)).toEqual(['blank', 'frame']);
    await engine.detect(input({ width: H, height: W }));
    expect(calls.slice(6)).toEqual(['frame']);
  });

  it('reads back only the rectangle the descriptions sample, once per frame', async () => {
    const { engine } = engineWithStub([POSE, POSE]);
    const reads: PixelRect[] = [];
    const out = await engine.detect(input({}, reads));
    expect(reads.length).toBe(1);
    expect(reads[0].w * reads[0].h).toBeLessThan(W * H * 0.7);
    expect(out.poses.length).toBe(2);
    expect(out.poses[0].descriptor).not.toBeNull();
    expect(out.poses[0].outfit).toHaveLength(OUTFIT_BYTES);
    expect(out.poses[0].light).toBeGreaterThan(0);
  });
});
