// A NeonTagVision module in JS that keeps the native contract: newest result only, one signal until it is read.

import type { CameraInfo, CameraStateEvent, DetectorInfo, DetectorOptions, NativeFailure } from '../../modules/neontag-native/src';
import type { CropRect, FinderStats, Landmark } from '../../src/logic';
import { HEADER_VALUES, LANDMARK_FLOATS, LAYOUT_VERSION, POSE_FLOATS } from '../../src/vision/frameBuffer';
import type { CameraPort } from '../../src/vision/NativeCamera';
import type { DetectorPort } from '../../src/vision/NativeVisionPipeline';

class Emitter<T> {
  private readonly listeners = new Set<(v: T) => void>();
  readonly on = (cb: (v: T) => unknown): { remove(): void } => {
    this.listeners.add(cb);
    return { remove: () => this.listeners.delete(cb) };
  };
  emit(v: T): void {
    for (const cb of [...this.listeners]) cb(v);
  }
  get size(): number {
    return this.listeners.size;
  }
}

export interface FakePose {
  landmarks: Landmark[];
  kind: 0 | 1 | 2;
  descriptor: number[];
  outfit?: Uint8Array;
  light?: number;
  /** Of the person finder: 0 = by the pose model, 1 = in a closer look, 2 = only a box. */
  foundBy?: 0 | 1 | 2;
  box?: CropRect;
}

export interface FakeFrame {
  generation: number;
  captureMs: number;
  width: number;
  height: number;
  crop: { x: number; y: number; w: number; h: number };
  inferenceMs: number;
  gpu: boolean;
  /** Absent = not loaded. */
  finder?: FinderStats;
  poses: FakePose[];
}

export function encodeFrame(f: FakeFrame): Uint8Array {
  const buf = new ArrayBuffer(HEADER_VALUES * 8 + f.poses.length * POSE_FLOATS * 4);
  new Float64Array(buf, 0, HEADER_VALUES).set([
    LAYOUT_VERSION, f.generation, f.captureMs, f.width, f.height, f.crop.x, f.crop.y, f.crop.w, f.crop.h, f.inferenceMs,
    f.gpu ? 1 : 0, f.finder?.every ?? -1, f.finder?.poseMs ?? 0, f.finder?.detectorMs ?? 0, f.finder?.cropMs ?? 0, f.poses.length,
  ]);
  const floats = new Float32Array(buf, HEADER_VALUES * 8);
  f.poses.forEach((p, i) => {
    const o = i * POSE_FLOATS;
    p.landmarks.forEach((l, k) => floats.set([l.x, l.y, l.z, l.v], o + k * 4));
    floats[o + LANDMARK_FLOATS] = p.kind;
    floats.set(p.descriptor, o + LANDMARK_FLOATS + 1);
    const light = o + LANDMARK_FLOATS + 1 + p.descriptor.length;
    floats[light] = p.light ?? -1;
    floats[light + 1] = p.foundBy ?? 0;
    if (p.box) floats.set([p.box.x, p.box.y, p.box.w, p.box.h], light + 2);
    if (p.outfit) new Uint8Array(buf).set(p.outfit, HEADER_VALUES * 8 + (light + 6) * 4);
  });
  return new Uint8Array(buf);
}

export class FakeVision implements CameraPort, DetectorPort {
  readonly frameReady = new Emitter<void>();
  readonly detectorError = new Emitter<NativeFailure>();
  readonly cameraState = new Emitter<CameraStateEvent>();
  readonly onFrameReady = this.frameReady.on;
  readonly onDetectorError = this.detectorError.on;
  readonly onCameraState = this.cameraState.on;

  /** Native clock. */
  clock = 5000;
  permission = 'granted';
  answer = 'granted';
  generation = 0;
  detecting = false;
  readonly calls: string[] = [];
  loadDetectorImpl: (o: DetectorOptions) => Promise<DetectorInfo> = (o) => Promise.resolve({ delegate: 'GPU', model: o.model });
  startCameraImpl: (facing: string) => Promise<CameraInfo> = (facing) => Promise.resolve({ facing, width: 1280, height: 720 });

  private unread: Uint8Array | null = null;
  private signalled = false;
  signals = 0;

  nowMs(): number {
    return this.clock;
  }
  getCameraPermission(): string {
    return this.permission;
  }
  requestCameraPermission(): Promise<string> {
    this.permission = this.answer;
    return Promise.resolve(this.answer);
  }
  startCamera(facing: string): Promise<CameraInfo> {
    this.calls.push(`startCamera ${facing}`);
    return this.startCameraImpl(facing);
  }
  stopCamera(): void {
    this.calls.push('stopCamera');
  }
  loadDetector(options: DetectorOptions): Promise<DetectorInfo> {
    this.calls.push(`init ${options.model}`);
    return this.loadDetectorImpl(options);
  }
  releaseDetector(): void {
    this.calls.push('release');
  }
  startDetection(generation: number): void {
    this.calls.push(`start ${generation}`);
    this.generation = generation;
    this.detecting = true;
    this.unread = null;
    this.signalled = false;
  }
  stopDetection(): void {
    this.calls.push('stop');
    this.detecting = false;
  }
  setCrop(x: number, y: number, w: number, h: number): void {
    this.calls.push(`crop ${x} ${y} ${w} ${h}`);
  }
  readFrame(target: ArrayBuffer): number {
    this.signalled = false;
    const bytes = this.unread;
    this.unread = null;
    if (!bytes) return 0;
    new Uint8Array(target).set(bytes);
    return bytes.length;
  }

  /** The detector finished a frame. With `signal: false` the JS thread is busy and gets the signal later. */
  publish(frame: Partial<FakeFrame> = {}, signal = true): void {
    this.unread = encodeFrame({
      generation: this.generation,
      captureMs: this.clock,
      width: 1280,
      height: 720,
      crop: { x: 0, y: 0, w: 1, h: 1 },
      inferenceMs: 20,
      gpu: true,
      poses: [],
      ...frame,
    });
    if (signal) this.deliver();
  }
  deliver(): void {
    if (this.signalled) return;
    this.signalled = true;
    this.signals++;
    this.frameReady.emit();
  }
}
