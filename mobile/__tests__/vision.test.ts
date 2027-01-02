import { uprightPose } from '../../client/src/ar/test-helpers';
import { DESCRIPTOR_LENGTH, OUTFIT_BYTES, ScanGuide, Tracker, type DetectionFrame } from '../src/logic';
import { ClockSync } from '../src/vision/clock';
import { FRAME_CAPACITY, FrameBuffer } from '../src/vision/frameBuffer';
import { CameraCancelled, NativeCamera, NativeCameraError } from '../src/vision/NativeCamera';
import { NativeVisionPipeline } from '../src/vision/NativeVisionPipeline';
import { FakeVision, encodeFrame, type FakePose } from './helpers/fakeVision';

const landmarks = uprightPose({ cx: 0.5, shoulderY: 0.35, shoulderW: 0.12, torsoH: 0.25, thighH: 0.2 });
const descriptor = Array.from({ length: DESCRIPTOR_LENGTH }, (_, i) => (i === 3 || i === 30 ? 1 : 0));
const person: FakePose = { landmarks, kind: 1, descriptor };

function setup(camera = { active: true }) {
  const native = new FakeVision();
  let now = 100;
  const pipeline = new NativeVisionPipeline(native, camera, {}, () => now);
  const frames: DetectionFrame[] = [];
  pipeline.onFrame((f) => frames.push(f));
  const advance = (ms: number): void => {
    now += ms;
    native.clock += ms;
  };
  return { native, pipeline, frames, advance, now: () => now };
}

describe('FrameBuffer', () => {
  const read = (f: Parameters<typeof encodeFrame>[0]) => {
    const fb = new FrameBuffer();
    const bytes = encodeFrame(f);
    new Uint8Array(fb.buffer).set(bytes);
    return { fb, bytes, frame: fb.read(bytes.length) };
  };
  const base = { generation: 7, captureMs: 123.25, width: 1280, height: 720, inferenceMs: 21, gpu: false };

  it('maps landmarks from the analysed crop to the full frame', () => {
    const { frame } = read({ ...base, crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, poses: [person, { ...person, kind: 2 }, { ...person, kind: 0 }] });
    expect(frame).toMatchObject({ generation: 7, captureMs: 123.25, videoWidth: 1280, videoHeight: 720, delegate: 'CPU' });
    expect(frame?.poses).toHaveLength(3);
    expect(frame?.poses[0].landmarks[11].x).toBeCloseTo(0.25 + landmarks[11].x * 0.5, 6);
    expect(frame?.poses[0].descriptor).toEqual(descriptor);
    expect(frame?.poses.map((p) => p.descriptorPartial)).toEqual([false, true, false]);
    expect(frame?.poses[2].descriptor).toBeNull();
  });

  it('carries the newer description and the light', () => {
    const outfit = Uint8Array.from({ length: OUTFIT_BYTES }, (_, i) => 255 - i);
    const { fb, frame } = read({ ...base, crop: { x: 0, y: 0, w: 1, h: 1 }, poses: [person, { ...person, outfit, light: 0.5 }, { ...person, kind: 0, light: 0.25 }] });
    expect(frame?.poses.map((p) => p.light)).toEqual([null, 0.5, 0.25]);
    // A copy: the buffer is used again for the next picture.
    new Uint8Array(fb.buffer).fill(0);
    expect(frame?.poses.map((p) => p.outfit)).toEqual([null, outfit, null]);
  });

  it('rejects truncated data and another layout', () => {
    const { fb, bytes } = read({ ...base, crop: { x: 0, y: 0, w: 1, h: 1 }, poses: [person] });
    expect(fb.read(bytes.length - 4)).toBeNull();
    new Float64Array(fb.buffer)[0] = 99;
    expect(fb.read(FRAME_CAPACITY)).toBeNull();
  });
});

describe('ClockSync', () => {
  it('uses the call with the shortest round trip and never returns a future time', () => {
    let js = 1000;
    const costs = [40, 40, 2, 40, 40];
    let i = 0;
    // native = js + 500; the reading is taken at the end of a slow call.
    const clock = new ClockSync(() => {
      js += costs[i++ % costs.length];
      return js + 500;
    }, () => js);
    clock.sync();
    expect(Math.abs(clock.toJs(js + 500 - 100) - (js - 100))).toBeLessThanOrEqual(1);
    expect(clock.toJs(js + 5000)).toBe(js);
  });

  it('measures again when the clocks may have drifted apart', () => {
    let js = 1000;
    let ahead = 500;
    const clock = new ClockSync(() => js + ahead, () => js);
    clock.sync();
    js += 60_000;
    ahead = 300;
    expect(clock.toJs(js + ahead - 50)).toBe(js - 50);
  });
});

describe('NativeVisionPipeline', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('delivers frames in performance.now() time that the reused Tracker understands', async () => {
    const { native, pipeline, frames, advance, now } = setup();
    await pipeline.init();
    pipeline.start();
    const tracker = new Tracker();
    pipeline.onFrame((f) => tracker.update(f));
    for (let i = 0; i < 5; i++) {
      advance(40);
      native.publish({ captureMs: native.clock - 30, poses: [person] });
    }
    expect(frames).toHaveLength(5);
    expect(frames[4].captureTime).toBeCloseTo(now() - 30, 6);
    const [track] = tracker.tracks(now());
    expect(track.matchedFrames).toBe(5);
    expect(track.descriptor?.[3]).toBeCloseTo(1, 6);
    expect(pipeline.stats.latencyMs).toBeCloseTo(30, 6);
    pipeline.dispose();
  });

  it('hands on how people were found and what the person detector costs', async () => {
    const { native, pipeline, frames } = setup();
    await pipeline.init();
    pipeline.start();
    expect(pipeline.stats.finder).toBeNull();
    const box = { x: 0.25, y: 0.125, w: 0.25, h: 0.5 };
    const finder = { every: 2, poseMs: 20, detectorMs: 15, cropMs: 12 };
    native.publish({ finder, poses: [{ ...person, foundBy: 1, box }, { ...person, kind: 0, foundBy: 2, box }] });
    expect(pipeline.stats.finder).toEqual(finder);
    expect(frames[0].poses.map((p) => [p.box, p.cropped, p.guessed])).toEqual([[box, true, undefined], [box, undefined, true]]);
    // Without it, as before.
    native.publish({ poses: [person] });
    expect(pipeline.stats.finder).toBeNull();
    expect(frames[1].poses[0]).not.toHaveProperty('box');
    pipeline.dispose();
  });

  it('is accepted by the reused outfit scan', async () => {
    const { native, pipeline, advance } = setup();
    await pipeline.init();
    pipeline.start();
    const scan = new ScanGuide();
    pipeline.onFrame((f) => scan.add(f));
    for (let i = 0; i < 20 && !scan.state.canFinish; i++) {
      advance(100);
      native.publish({ poses: [person] });
    }
    expect(scan.result()?.signature).toHaveLength(DESCRIPTOR_LENGTH);
    pipeline.dispose();
  });

  it('skips frames while the JS thread is busy, and those of an older generation', async () => {
    const { native, pipeline, frames } = setup();
    await pipeline.init();
    pipeline.start();
    native.publish({ inferenceMs: 1 }, false);
    native.publish({ inferenceMs: 2 }, false);
    native.publish({ inferenceMs: 3 });
    expect(frames.map((f) => f.inferenceMs)).toEqual([3]);
    const old = native.generation;
    pipeline.stop();
    pipeline.start();
    native.publish({ generation: old });
    expect(frames).toHaveLength(1);
    native.publish();
    expect(frames).toHaveLength(2);
    pipeline.dispose();
    expect(native.frameReady.size + native.detectorError.size).toBe(0);
  });

  it('sends the crop only when it changes', async () => {
    const { native, pipeline } = setup();
    await pipeline.init();
    pipeline.start();
    native.calls.length = 0;
    const crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    pipeline.setCrop(crop);
    pipeline.setCrop({ ...crop });
    expect(native.calls).toEqual(['crop 0.25 0.25 0.5 0.5']);
    pipeline.dispose();
  });

  it('starts by itself once loaded, retries after a failed init, and switches the model', async () => {
    const { native, pipeline } = setup();
    native.loadDetectorImpl = () => Promise.reject(new Error('no GPU'));
    pipeline.start();
    await expect(pipeline.init()).rejects.toThrow('no GPU');
    native.loadDetectorImpl = (o) => Promise.resolve({ delegate: 'CPU', model: o.model });
    await expect(pipeline.init()).resolves.toEqual({ delegate: 'CPU', inWorker: true, model: 'lite' });
    expect(native.detecting).toBe(true);
    await pipeline.setModel('full');
    expect(native.calls).toContain('init full');
    await expect(pipeline.init()).resolves.toMatchObject({ model: 'full' });
    pipeline.dispose();
  });

  it('restarts a hung detector three times, then reports it', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { native, pipeline, advance } = setup();
    const errors: string[] = [];
    pipeline.onError((e) => errors.push(e.message));
    await pipeline.init();
    pipeline.start();
    for (let i = 0; i < 45; i++) {
      advance(1000);
      await jest.advanceTimersByTimeAsync(1000);
    }
    expect(native.calls.filter((c) => c === 'init lite')).toHaveLength(4);
    expect(errors).toEqual(['Pose detection stopped: the detector failed repeatedly.']);
    // Retry.
    await pipeline.init();
    expect(native.calls.at(-1)).toMatch(/^start /);
    pipeline.dispose();
  });

  it('does not take a stopped or interrupted camera for a hang', async () => {
    const { native, pipeline, advance } = setup({ active: false });
    await pipeline.init();
    pipeline.start();
    advance(60_000);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(native.calls).not.toContain('release');
    pipeline.dispose();
  });

  it('reports a detector that gave up', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { native, pipeline } = setup();
    const errors: string[] = [];
    pipeline.onError((e) => errors.push(e.message));
    await pipeline.init();
    pipeline.start();
    native.detectorError.emit({ code: 'detector_failed', message: 'GPU lost' });
    expect(errors).toEqual(['Pose detection stopped (GPU lost).']);
    pipeline.dispose();
  });
});

describe('NativeCamera', () => {
  it('asks for permission and reports the frame size', async () => {
    const native = new FakeVision();
    native.permission = 'denied';
    const camera = new NativeCamera(native);
    await camera.start('environment');
    expect(camera).toMatchObject({ active: true, videoWidth: 1280, videoHeight: 720, facing: 'environment' });
    native.cameraState.emit({ state: 'interrupted', code: '', message: '' });
    expect(camera.active).toBe(false);
    native.cameraState.emit({ state: 'running', code: '', message: '' });
    expect(camera.active).toBe(true);
    camera.stop();
    expect(camera.state).toBe('off');
  });

  it('tells a refusal that only the settings can undo', async () => {
    const native = new FakeVision();
    native.permission = 'denied';
    native.answer = 'blocked';
    const err = await new NativeCamera(native).start('user').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NativeCameraError);
    expect(err).toMatchObject({ code: 'denied', blocked: true });
  });

  it('maps native codes and cancels a replaced start', async () => {
    const native = new FakeVision();
    const camera = new NativeCamera(native);
    native.startCameraImpl = () => Promise.reject(Object.assign(new Error('busy'), { code: 'in_use' }));
    await expect(camera.start('user')).rejects.toMatchObject({ code: 'in_use' });
    expect(camera.state).toBe('failed');
    native.startCameraImpl = (facing) => Promise.resolve({ facing, width: 640, height: 480 });
    const first = camera.start('user');
    const second = camera.start('environment');
    await expect(first).rejects.toBeInstanceOf(CameraCancelled);
    await second;
    expect(camera).toMatchObject({ facing: 'environment', active: true });
  });
});
