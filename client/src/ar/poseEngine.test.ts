// PoseEngine per-frame logic with a stubbed MediaPipe landmarker: when MediaPipe's tracking state is dropped
// (VIS-4) and that only the descriptor regions are read back (VIS-6).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTFIT_BYTES } from '../../../shared/constants';
import type { CropRect, Landmark } from '../types';
import type { ImageDataLike, PixelRect } from './descriptor';
import { FinderEngine } from './finderEngine';
import { PoseEngine, trackingResetNeeded, type EngineInput } from './poseEngine';
import type { EngineConfig } from './visionProtocol';
import { makeImage, paintPerson, uprightPose } from './test-helpers';

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const W = 320;
const H = 480;
const POSE = uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.3, torsoH: 0.25, thighH: 0.18 });

/** Engine whose landmarker records what it analyses: 'blank' for the tracking-reset frame, 'frame' otherwise. */
function engineWithStub(poses: Landmark[][] = [POSE], enqueue?: (task: () => Promise<void>) => Promise<unknown>) {
  const calls: string[] = [];
  const engine = new PoseEngine(enqueue);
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
    source: {} as ImageBitmap,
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

describe('PoseEngine and the person detector', () => {
  const CONFIG = { finderUrl: 'https://x.test/models/d.tflite', useModuleLoader: false } as EngineConfig;
  const raw = (p: Landmark[]) => p.map((l) => ({ x: l.x, y: l.y, z: l.z, visibility: l.v }));

  async function afterDownload(answer: () => Promise<Response>) {
    const fetched = vi.fn(answer);
    vi.stubGlobal('fetch', fetched);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { engine } = engineWithStub([POSE], (task) => task());
    Object.assign(engine, { config: CONFIG, modelBytes: new Uint8Array(8), wasm: new Blob() });
    for (let i = 0; i < 4; i++) await engine.detect(input());
    expect(fetched).not.toHaveBeenCalled();
    await engine.detect(input());
    expect(fetched).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 10; i++) expect((await engine.detect(input())).poses).toHaveLength(1);
    const out = await engine.detect(input());
    info.mockRestore();
    expect(fetched).toHaveBeenCalledTimes(1);
    return out;
  }

  it('is asked for once after the first pictures; the game goes on when the file is missing, blocked or no model', async () => {
    const plain = await engineWithStub().engine.detect(input());
    for (const answer of [
      () => Promise.reject(new Error('offline')),
      () => Promise.resolve(new Response('', { status: 404 })),
      () => Promise.resolve(new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } })),
      () => Promise.resolve(new Response(new Uint8Array(1_200_000))), // creating the detector fails: no canvas here
    ]) {
      const out = await afterDownload(answer);
      expect(out.finder).toBeNull();
      expect(out.poses).toEqual(plain.poses);
    }
  });

  function withFinder(detect: () => unknown, crop: () => unknown) {
    const s = engineWithStub();
    const finder = new FinderEngine();
    const canvas = { el: {}, ctx: { drawImage: () => undefined, fillRect: () => undefined } };
    const close = vi.fn();
    Object.assign(finder, { tile: canvas, crop: canvas, detector: { detect, close }, closeLook: { detect: crop, close } });
    Object.assign(s.engine, { finder });
    return { ...s, finder, close };
  }

  it('marks people found by a closer look or by a box only, with places in the whole camera picture', async () => {
    // Somebody at the left, 90 px high, in the first tile (270 x 480 upright picture: tiles above each other, 320 wide).
    const box = { boundingBox: { originX: 10, originY: 20, width: 40, height: 100 }, categories: [{ score: 0.8 }] };
    const { engine } = withFinder(() => ({ detections: [box] }), () => ({ landmarks: [], close: () => undefined }));
    const crop = { x: 0.5, y: 0.5, w: 0.5, h: 0.5 };
    const first = await engine.detect(input({ crop }));
    expect(first.finder).toMatchObject({ every: 2 });
    for (let i = 0; i < 3; i++) await engine.detect(input({ crop }));
    const { poses } = await engine.detect(input({ crop }));
    expect(poses[0].guessed).toBeUndefined();
    const guessed = poses.filter((p) => p.guessed);
    expect(guessed.length).toBeGreaterThan(0);
    for (const p of guessed) {
      const mid = (p.landmarks[11].x + p.landmarks[12].x) / 2;
      expect(p.box!.x).toBeGreaterThanOrEqual(0.5);
      expect(mid).toBeGreaterThan(p.box!.x);
      expect(mid).toBeLessThan(p.box!.x + p.box!.w);
      expect(p.landmarks[11].v).toBeCloseTo(0.6);
      expect(p.landmarks[0].v).toBe(0);
    }

    const near = withFinder(() => ({ detections: [box] }), () => ({ landmarks: [raw(uprightPose({ cx: 0.5, shoulderY: 0.3, shoulderW: 0.15, torsoH: 0.25, thighH: 0.2 }))], close: () => undefined }));
    expect((await near.engine.detect(input())).poses.some((p) => p.cropped)).toBe(true);
  });

  it('is switched off for good when it fails in a picture, and the skeletons of that picture are kept', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const plain = await engineWithStub().engine.detect(input());
    const { engine, close } = withFinder(() => {
      throw new Error('no memory');
    }, () => null);
    const out = await engine.detect(input());
    expect(out.poses).toEqual(plain.poses);
    expect(out.finder).toBeNull();
    expect(close).toHaveBeenCalledTimes(2);
    await engine.detect(input());
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
