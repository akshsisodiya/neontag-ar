// VisionPipelineApi (client/src/types.ts) on top of the native detector, so the reused Tracker, outfit scan and
// IdentityResolver work as on the web. The native side does GPU -> CPU fallback and detector rebuilds; this class adds
// what needs the whole picture: generations, the hang watchdog and the restart budget (ADR-0023).

import type { NeonTagVisionSpec } from '../../modules/neontag-native/src';
import {
  RollingStats,
  normalizeCrop,
  type CropRect,
  type DetectionFrame,
  type FinderStats,
  type ModelVariant,
  type VisionInitResult,
  type VisionOptions,
  type VisionPipelineApi,
  type VisionStats,
} from '../logic';
import { ClockSync } from './clock';
import { FrameBuffer } from './frameBuffer';

export type DetectorPort = Pick<
  NeonTagVisionSpec,
  | 'nowMs'
  | 'loadDetector'
  | 'releaseDetector'
  | 'startDetection'
  | 'stopDetection'
  | 'setCrop'
  | 'readFrame'
  | 'onFrameReady'
  | 'onDetectorError'
>;

export interface NativeVisionOptions extends VisionOptions {
  delegate: 'auto' | 'GPU' | 'CPU';
}

export const DEFAULT_NATIVE_VISION_OPTIONS: Readonly<NativeVisionOptions> = Object.freeze({
  model: 'lite',
  maxPoses: 4,
  detectMaxSize: 640,
  delegate: 'auto',
});

const STAGE_MODEL = 'Loading pose model';
const STAGE_READY = 'Warming up';
const INIT_TIMEOUT_MS = 45_000;
const WATCHDOG_TICK_MS = 1000;
/** Ticks (not wall time: timers stop in the background) without a frame from a running camera = a hung detector. */
const HANG_TICKS = 10;
const HANG_INFERENCE_FACTOR = 20;
const MAX_RECOVERIES = 3;
const RECOVERY_WINDOW_MS = 60_000;

type Progress = (stage: string, fraction: number) => void;

export class NativeVisionPipeline implements VisionPipelineApi {
  private readonly opts: NativeVisionOptions;
  private readonly clock: ClockSync;
  private readonly frame = new FrameBuffer();
  private readonly rolling = new RollingStats();
  private readonly frameListeners = new Set<(frame: DetectionFrame) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly progressListeners = new Set<Progress>();
  private readonly subscriptions: Array<{ remove(): void }>;
  private initPromise: Promise<VisionInitResult> | null = null;
  private result: VisionInitResult | null = null;
  private modelChain: Promise<void> = Promise.resolve();
  private isRunning = false;
  private generation = 0;
  private crop: Readonly<CropRect> = normalizeCrop(null);
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private idleTicks = 0;
  /** Work of the person detector, which the native side loads by itself after the first pictures. */
  private finder: FinderStats | null = null;
  private readonly recoveryTimes: number[] = [];
  private disposed = false;

  /**
   * @param camera tells whether frames can be expected at all (NativeCamera).
   * @param now performance.now(), injectable for tests.
   */
  constructor(
    private readonly native: DetectorPort,
    private readonly camera: { readonly active: boolean },
    opts: Partial<NativeVisionOptions> = {},
    private readonly now: () => number = () => performance.now(),
  ) {
    this.opts = { ...DEFAULT_NATIVE_VISION_OPTIONS, ...opts };
    this.clock = new ClockSync(() => native.nowMs(), now);
    this.subscriptions = [
      native.onFrameReady(() => this.onFrameReady()),
      native.onDetectorError((e) => this.fail(new Error(`Pose detection stopped (${e.message}).`))),
    ];
  }

  get running(): boolean {
    return this.isRunning;
  }

  get stats(): VisionStats {
    return { ...this.rolling.snapshot(this.now()), finder: this.finder };
  }

  init(onProgress?: Progress): Promise<VisionInitResult> {
    if (this.disposed) return Promise.reject(new Error('NativeVisionPipeline was disposed'));
    if (this.result) return Promise.resolve(this.result);
    if (onProgress) {
      this.progressListeners.add(onProgress);
      onProgress(STAGE_MODEL, 0);
    }
    if (this.initPromise) return this.initPromise;
    const attempt = this.load(this.opts.model).then(
      (result) => {
        // Failed, released or disposed in the meantime.
        if (this.initPromise !== attempt) throw new Error('initialisation cancelled');
        this.result = result;
        for (const cb of this.progressListeners) cb(STAGE_READY, 1);
        this.progressListeners.clear();
        if (this.isRunning) this.begin();
        return result;
      },
      (err: unknown) => {
        if (this.initPromise === attempt) this.initPromise = null;
        this.progressListeners.clear();
        throw err;
      },
    );
    this.initPromise = attempt;
    return attempt;
  }

  /** Starts analysing the camera's frames (NativeCamera has to be started separately). */
  start(): void {
    if (this.disposed || this.isRunning) return;
    this.isRunning = true;
    this.rolling.reset();
    if (this.result) this.begin();
    // Not loaded yet: load now. The error reaches whoever calls init().
    else this.init().catch(() => undefined);
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.generation++;
    this.stopWatchdog();
    this.native.stopDetection();
  }

  setCrop(crop: CropRect): void {
    const next = normalizeCrop(crop);
    const c = this.crop;
    // The game calls this every frame; only a change crosses the bridge.
    if (next.x === c.x && next.y === c.y && next.w === c.w && next.h === c.h) return;
    this.crop = next;
    if (this.isRunning && this.result) this.native.setCrop(next.x, next.y, next.w, next.h);
  }

  onFrame(cb: (frame: DetectionFrame) => void): () => void {
    this.frameListeners.add(cb);
    return () => {
      this.frameListeners.delete(cb);
    };
  }

  onError(cb: (err: Error) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  setModel(model: ModelVariant): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('NativeVisionPipeline was disposed'));
    this.opts.model = model;
    const run = async (): Promise<void> => {
      // Not loaded yet: the next init() uses opts.model.
      if (!this.initPromise) return;
      const loaded = await this.init();
      if (loaded.model === model || this.opts.model !== model) return;
      const owner = this.initPromise;
      const result = await this.load(model);
      if (this.initPromise === owner) this.result = result;
    };
    const next = this.modelChain.then(run, run);
    this.modelChain = next.catch(() => undefined);
    return next;
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.initPromise = null;
    this.result = null;
    this.native.releaseDetector();
    for (const s of this.subscriptions) s.remove();
    this.frameListeners.clear();
    this.errorListeners.clear();
    this.progressListeners.clear();
  }

  // -------------------------------------------------------------------------------------------------------

  private load(model: ModelVariant): Promise<VisionInitResult> {
    const { maxPoses, detectMaxSize, delegate } = this.opts;
    return new Promise<VisionInitResult>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pose detection could not start (timed out).')), INIT_TIMEOUT_MS);
      this.native
        .loadDetector({ model, maxPoses, detectMaxSize, delegate })
        .then((info) => resolve({ delegate: info.delegate === 'GPU' ? 'GPU' : 'CPU', inWorker: true, model }), reject)
        .finally(() => clearTimeout(timer));
    });
  }

  private begin(): void {
    this.clock.sync();
    this.generation++;
    const c = this.crop;
    this.native.setCrop(c.x, c.y, c.w, c.h);
    this.native.startDetection(this.generation);
    this.idleTicks = 0;
    this.stopWatchdog();
    this.watchdog = setInterval(() => this.checkHang(), WATCHDOG_TICK_MS);
  }

  private stopWatchdog(): void {
    if (this.watchdog !== null) clearInterval(this.watchdog);
    this.watchdog = null;
  }

  private onFrameReady(): void {
    // Always read, even when stopped: reading allows the next signal.
    const bytes = this.native.readFrame(this.frame.buffer);
    if (bytes <= 0 || !this.isRunning || !this.result) return;
    const f = this.frame.read(bytes);
    if (!f || f.generation !== this.generation) return;
    this.idleTicks = 0;
    const captureTime = this.clock.toJs(f.captureMs);
    const now = this.now();
    this.finder = f.finder;
    this.rolling.record(now, f.inferenceMs, now - captureTime);
    if (this.result.delegate !== f.delegate) this.result = { ...this.result, delegate: f.delegate };
    const frame: DetectionFrame = {
      poses: f.poses,
      captureTime,
      videoWidth: f.videoWidth,
      videoHeight: f.videoHeight,
      crop: f.crop,
      inferenceMs: f.inferenceMs,
    };
    for (const cb of [...this.frameListeners]) {
      try {
        cb(frame);
      } catch (err) {
        console.error('[vision] onFrame listener failed', err);
      }
    }
  }

  private checkHang(): void {
    if (!this.camera.active) {
      this.idleTicks = 0;
      return;
    }
    this.idleTicks++;
    const limit = Math.max(HANG_TICKS, (HANG_INFERENCE_FACTOR * this.rolling.snapshot(this.now()).inferenceMs) / WATCHDOG_TICK_MS);
    if (this.idleTicks < limit) return;
    console.warn(`[vision] no result for ${this.idleTicks} s: restarting the detector`);
    this.release();
    const now = this.now();
    while (this.recoveryTimes.length > 0 && now - this.recoveryTimes[0] > RECOVERY_WINDOW_MS) this.recoveryTimes.shift();
    if (this.recoveryTimes.length >= MAX_RECOVERIES) {
      // An explicit retry starts with a fresh budget.
      this.recoveryTimes.length = 0;
      this.report(new Error('Pose detection stopped: the detector failed repeatedly.'));
      return;
    }
    this.recoveryTimes.push(now);
    this.init().catch((err: unknown) => {
      if (!this.disposed) this.report(new Error(`Pose detection could not restart (${err instanceof Error ? err.message : String(err)}).`));
    });
  }

  private release(): void {
    this.stopWatchdog();
    this.initPromise = null;
    this.result = null;
    this.finder = null;
    this.native.releaseDetector();
  }

  /** The native side gave up. `running` stays true, so the init() of a Retry button continues where it was. */
  private fail(err: Error): void {
    if (this.disposed || !this.result) return;
    this.release();
    this.report(err);
  }

  private report(err: Error): void {
    console.warn(`[vision] ${err.message}`);
    for (const cb of [...this.errorListeners]) cb(err);
  }
}
