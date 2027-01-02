// VisionPipeline frame loop with an injected fake backend (no MediaPipe, no worker): hung-frame deadline
// (VIS-2), recovery budget + onError (VIS-3) and the tracking-reset flag (VIS-4). Browser globals are stubbed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CropRect, DetectionFrame, FinderStats } from '../types';
import { VisionPipeline } from './VisionPipeline';
import type { BackendResult, Delegate, DetectorBackend, EngineConfig, GrabbedFrame } from './visionProtocol';

class FakeBackend implements DetectorBackend {
  readonly inWorker = true;
  alive = true;
  finder: FinderStats | null = null;
  disposed = false;
  /** 'ok': answer every frame; 'hang': never settle; 'crash': die on the next frame. */
  mode: 'ok' | 'hang' | 'crash' = 'ok';
  readonly frames: GrabbedFrame[] = [];
  config: EngineConfig | null = null;
  load(config: EngineConfig): Promise<Delegate> {
    this.config = config;
    return Promise.resolve('CPU');
  }
  detect(frame: GrabbedFrame, _ts: number, _crop: CropRect): Promise<BackendResult> {
    this.frames.push({ ...frame });
    if (this.mode === 'hang') return new Promise<BackendResult>(() => undefined);
    if (this.mode === 'crash') {
      this.alive = false;
      return Promise.reject(new Error('worker crashed'));
    }
    return Promise.resolve({ poses: [], inferenceMs: 20, delegate: 'CPU', finder: this.finder });
  }
  dispose(): void {
    this.disposed = true;
    this.alive = false;
  }
}

function fakeVideo(): HTMLVideoElement {
  return { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 0, paused: false, srcObject: { id: 'stream-1' } } as unknown as HTMLVideoElement;
}

function setup(modes: FakeBackend['mode'][] = []) {
  const backends: FakeBackend[] = [];
  const pipeline = new VisionPipeline(
    { thread: 'worker' },
    {
      memory: { finderBroke: false },
      createBackend: () => {
        const b = new FakeBackend();
        b.mode = modes[backends.length] ?? 'ok';
        backends.push(b);
        return b;
      },
    },
  );
  const frames: DetectionFrame[] = [];
  pipeline.onFrame((f) => frames.push(f));
  const errors: Error[] = [];
  pipeline.onError((e) => errors.push(e));
  return { pipeline, backends, frames, errors };
}

/** Lets promise callbacks run, then advances fake time (rAF polling marks a new video frame every 33 ms). */
async function run(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 50) {
    await vi.advanceTimersByTimeAsync(50);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }) };
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', { createElement: () => canvas, visibilityState: 'visible' });
  vi.stubGlobal('location', { href: 'http://localhost/' });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VisionPipeline', () => {
  it('delivers frames and asks for a tracking reset only on the first frame after start()', async () => {
    const { pipeline, backends, frames } = setup();
    await pipeline.init();
    const video = fakeVideo();
    pipeline.start(video);
    await run(300);
    expect(frames.length).toBeGreaterThan(3);
    const sent = backends[0].frames;
    expect(sent[0].resetTracking).toBe(true);
    expect(sent.slice(1).every((f) => !f.resetTracking)).toBe(true);
    // A new camera stream on the same <video> (camera flip / restart): reset once more.
    (video as unknown as { srcObject: unknown }).srcObject = { id: 'stream-2' };
    const before = sent.length;
    await run(100);
    expect(sent[before].resetTracking).toBe(true);
    expect(sent.slice(before + 1).every((f) => !f.resetTracking)).toBe(true);
    // Rotation: the frame size changes.
    (video as unknown as { videoWidth: number; videoHeight: number }).videoWidth = 480;
    (video as unknown as { videoWidth: number; videoHeight: number }).videoHeight = 640;
    const before2 = sent.length;
    await run(100);
    expect(sent[before2].resetTracking).toBe(true);
    pipeline.dispose();
  });

  it('says where the person detector is, and hands on what it costs; it can be left out', async () => {
    const { pipeline, backends } = setup();
    await pipeline.init();
    expect(backends[0].config?.finderUrl).toBe('http://localhost/models/efficientdet_lite0_int8_v1.tflite');
    pipeline.start(fakeVideo());
    await run(200);
    expect(pipeline.stats.finder).toBeNull();
    backends[0].finder = { every: 2, poseMs: 30, detectorMs: 20, cropMs: 10 };
    await run(200);
    expect(pipeline.stats.finder).toEqual(backends[0].finder);
    pipeline.dispose();

    const backend = new FakeBackend();
    const without = new VisionPipeline({ thread: 'worker', finder: false }, { createBackend: () => backend });
    await without.init();
    expect(backend.config?.finderUrl).toBeNull();
    without.dispose();
  });

  it('replaces a backend whose frame never settles instead of waiting forever', async () => {
    const { pipeline, backends, frames, errors } = setup(['hang', 'ok']);
    await pipeline.init();
    pipeline.start(fakeVideo());
    await run(2000);
    expect(frames.length).toBe(0);
    expect(backends.length).toBe(1);
    await run(9000); // past the 10 s deadline
    expect(backends[0].disposed).toBe(true);
    expect(backends.length).toBe(2);
    await run(300);
    expect(frames.length).toBeGreaterThan(3);
    expect(errors).toEqual([]);
    // The replacement starts from a fresh MediaPipe tracking state.
    expect(backends[1].frames[0].resetTracking).toBe(true);
    pipeline.dispose();
  });

  it('goes on without the person detector, also in later matches, after it hung or crashed the worker', async () => {
    for (const mode of ['hang', 'crash'] as const) {
      const memory = { finderBroke: false };
      const backends: FakeBackend[] = [];
      const errors: Error[] = [];
      const make = (): VisionPipeline => {
        const pipeline = new VisionPipeline({ thread: 'worker' }, {
          memory,
          createBackend: () => {
            const b = new FakeBackend();
            const detect = b.detect.bind(b);
            b.detect = (frame, ts, crop) => {
              if (b.config?.finderUrl && b.frames.length >= 5) b.mode = mode;
              return detect(frame, ts, crop);
            };
            backends.push(b);
            return b;
          },
        });
        pipeline.onError((e) => errors.push(e));
        return pipeline;
      };
      const pipeline = make();
      await pipeline.init();
      pipeline.start(fakeVideo());
      await run(30_000);
      expect(backends.map((b) => b.config?.finderUrl != null)).toEqual([true, false]);
      expect(backends[1].frames.length).toBeGreaterThan(100);
      expect(pipeline.stats.finder).toBeNull();
      pipeline.dispose();
      const next = make();
      await next.init();
      expect(backends[2].config?.finderUrl).toBeNull();
      expect(errors).toEqual([]);
      next.dispose();
    }
  });

  it('does not blame the person detector for a fault before it was loaded', async () => {
    const { pipeline, backends } = setup(['crash', 'ok']);
    await pipeline.init();
    pipeline.start(fakeVideo());
    await run(500);
    expect(backends.map((b) => b.config?.finderUrl != null)).toEqual([true, true]);
    pipeline.dispose();
  });

  it('keeps recovering occasional crashes over a long session, but reports a crash loop once', async () => {
    const { pipeline, backends, frames, errors } = setup(['crash', 'crash', 'ok']);
    await pipeline.init();
    pipeline.start(fakeVideo());
    await run(500);
    expect(backends.length).toBe(3);
    expect(frames.length).toBeGreaterThan(0);
    // Much later, more crashes: the old ones have left the 60 s window, so these are recovered too.
    await run(61_000);
    for (let i = 0; i < 2; i++) {
      backends[backends.length - 1].mode = 'crash';
      await run(200);
    }
    expect(errors).toEqual([]);
    expect(backends.length).toBe(5);
    // A crash loop: every new backend dies at once.
    const loop = (): void => {
      for (const b of backends) if (b.mode === 'ok') b.mode = 'crash';
    };
    for (let i = 0; i < 10; i++) {
      loop();
      await run(100);
    }
    expect(errors.length).toBe(1);
    expect(errors[0].message).toMatch(/failed repeatedly/);
    // Retry (the screen calls init() again) starts a fresh detector that works.
    const n = backends.length;
    await pipeline.init();
    expect(backends.length).toBe(n + 1);
    const delivered = frames.length;
    await run(300);
    expect(frames.length).toBeGreaterThan(delivered);
    pipeline.dispose();
  });
});
