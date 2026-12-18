// Continuous pose detection on a <video> (SPEC §5.2).
//
// Main thread: grabs the current crop of the camera frame into one reusable canvas (longest side ≤
// detectMaxSize), turns it into an ImageBitmap and transfers it to a module worker running MediaPipe.
// Exactly one frame is in flight; the next frame is grabbed as soon as the result is back and the video has
// presented a newer frame (requestVideoFrameCallback, or requestAnimationFrame polling as a fallback).
//
// Fallbacks: GPU → CPU delegate (inside the engine); worker → main thread when the worker cannot be created or
// initialised (e.g. no WebGL in workers). A crashed worker is replaced automatically (a few times at most).

import type {
  CropRect,
  DetectionFrame,
  ModelVariant,
  VisionInitResult,
  VisionOptions,
  VisionPipelineApi,
  VisionStats,
} from '../types';
import { RollingStats, cropGeometry, normalizeCrop } from './frameMath';
import {
  AssetError,
  STAGE_MODEL,
  STAGE_RUNTIME,
  errorMessage,
  type BackendResult,
  type Delegate,
  type DelegatePreference,
  type DetectorBackend,
  type EngineConfig,
  type GrabbedFrame,
  type MainToWorker,
  type ProgressFn,
  type WorkerToMain,
} from './visionProtocol';

export type { Delegate, DelegatePreference } from './visionProtocol';

/** Where detection may run: 'auto' = worker with main-thread fallback. */
export type VisionThread = 'auto' | 'worker' | 'main';

export interface VisionPipelineOptions extends VisionOptions {
  delegate: DelegatePreference;
  thread: VisionThread;
  /** An initialisation attempt fails when it reports no progress for this long (ms). */
  initTimeoutMs: number;
}

export const DEFAULT_VISION_OPTIONS: Readonly<VisionPipelineOptions> = Object.freeze({
  model: 'lite',
  maxPoses: 4,
  detectMaxSize: 640,
  delegate: 'auto',
  thread: 'auto',
  initTimeoutMs: 45_000,
});

/** Without requestVideoFrameCallback, assume a new camera frame at least this often (ms). */
const RAF_FRAME_MS = 33;
/** Switch from requestVideoFrameCallback to rAF polling when it has not fired for this long (ms). */
const VFC_STALL_MS = 1500;
const WATCHDOG_MS = 500;
const MAX_RETRY_MS = 2000;
/** How often a dead backend (crashed worker) is replaced before giving up. */
const MAX_RECOVERIES = 3;

type PendingRequest =
  | { kind: 'init'; resolve: (d: Delegate) => void; reject: (e: Error) => void; onProgress: ProgressFn }
  | { kind: 'frame'; resolve: (r: BackendResult) => void; reject: (e: Error) => void };

/** Runs the pose engine in a module worker. */
class WorkerBackend implements DetectorBackend {
  readonly inWorker = true;
  private readonly worker: Worker;
  private nextReq = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private failure: Error | null = null;

  constructor() {
    // Literal form required: Vite detects `new Worker(new URL(..., import.meta.url))` and bundles the worker.
    this.worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module', name: 'neontag-vision' });
    this.worker.onmessage = (ev: MessageEvent<WorkerToMain>) => this.onMessage(ev.data);
    this.worker.onerror = (ev: ErrorEvent) => {
      ev.preventDefault();
      this.fail(new Error(ev.message ? `vision worker crashed: ${ev.message}` : 'the vision worker could not be started'));
    };
    this.worker.onmessageerror = () => this.fail(new Error('unreadable message from the vision worker'));
  }

  get alive(): boolean {
    return this.failure === null;
  }

  load(config: EngineConfig, onProgress: ProgressFn, signal: AbortSignal): Promise<Delegate> {
    return new Promise<Delegate>((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      if (signal.aborted) return reject(new Error('initialisation cancelled'));
      const reqId = this.nextReq++;
      const onAbort = (): void => {
        this.pending.delete(reqId);
        reject(new Error('initialisation cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const done = <T>(fn: (v: T) => void) => (v: T): void => {
        signal.removeEventListener('abort', onAbort);
        fn(v);
      };
      this.pending.set(reqId, { kind: 'init', resolve: done(resolve), reject: done(reject), onProgress });
      this.post({ type: 'init', reqId, config }, []);
    });
  }

  async detect(frame: GrabbedFrame, timestamp: number, crop: CropRect): Promise<BackendResult> {
    if (this.failure) throw this.failure;
    const bitmap = await createImageBitmap(frame.canvas);
    return new Promise<BackendResult>((resolve, reject) => {
      if (this.failure) {
        bitmap.close();
        return reject(this.failure);
      }
      const reqId = this.nextReq++;
      this.pending.set(reqId, { kind: 'frame', resolve, reject });
      if (!this.post({ type: 'frame', reqId, bitmap, timestamp, crop }, [bitmap])) bitmap.close();
    });
  }

  dispose(): void {
    if (!this.failure) this.worker.terminate();
    this.fail(new Error('vision worker stopped'));
  }

  private post(msg: MainToWorker, transfer: Transferable[]): boolean {
    try {
      this.worker.postMessage(msg, transfer);
      return true;
    } catch (err) {
      const p = this.pending.get(msg.reqId);
      this.pending.delete(msg.reqId);
      p?.reject(new Error(`could not send to the vision worker: ${errorMessage(err)}`));
      return false;
    }
  }

  private onMessage(msg: WorkerToMain): void {
    const p = this.pending.get(msg.reqId);
    if (!p) return;
    if (msg.type === 'progress') {
      if (p.kind === 'init') p.onProgress(msg.stage, msg.fraction);
      return;
    }
    this.pending.delete(msg.reqId);
    if (msg.type === 'error') p.reject(msg.asset ? new AssetError(msg.message) : new Error(msg.message));
    else if (msg.type === 'ready' && p.kind === 'init') p.resolve(msg.delegate);
    else if (msg.type === 'result' && p.kind === 'frame') {
      p.resolve({ poses: msg.poses, inferenceMs: msg.inferenceMs, delegate: msg.delegate });
    } else p.reject(new Error(`unexpected "${msg.type}" reply from the vision worker`));
  }

  private fail(err: Error): void {
    if (!this.failure) this.failure = err;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(err);
  }
}

async function createMainThreadBackend(): Promise<DetectorBackend> {
  const mod = await import('./mainThreadBackend');
  return new mod.MainThreadBackend();
}

function clampInt(v: number | undefined, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
}

/**
 * Pose detection pipeline. Typical use: `await pipeline.init(progress)`, `pipeline.onFrame(cb)`,
 * `pipeline.start(video)`; `stop()` pauses (model kept), `dispose()` releases everything.
 */
export class VisionPipeline implements VisionPipelineApi {
  private readonly opts: VisionPipelineOptions;
  private backend: DetectorBackend | null = null;
  private initPromise: Promise<VisionInitResult> | null = null;
  private result: VisionInitResult | null = null;
  private readonly progressListeners = new Set<ProgressFn>();
  private lastProgress: { stage: string; fraction: number } | null = null;
  private readonly lifetime = new AbortController();
  private disposed = false;
  private modelChain: Promise<void> = Promise.resolve();
  private recoveries = 0;

  private video: HTMLVideoElement | null = null;
  private isRunning = false;
  /** Incremented by start()/stop(): results of frames grabbed in an older generation are dropped. */
  private generation = 0;
  private crop: Readonly<CropRect> = normalizeCrop(null);
  private readonly listeners = new Set<(frame: DetectionFrame) => void>();
  private readonly rolling = new RollingStats();
  /** Last frame-analysis error (for debug UIs); null after a successful frame. */
  lastError: string | null = null;

  // Frame loop state.
  private inFlight = false;
  /** Incremented whenever the video has (probably) presented a new frame. */
  private frameSeq = 0;
  private grabbedSeq = -1;
  private useVfc = false;
  private vfcHandle = 0;
  private vfcVideo: HTMLVideoElement | null = null;
  private rafHandle = 0;
  private lastVfcAt = 0;
  private lastMediaTime = -1;
  private lastFrameMark = 0;
  private watchdog = 0;
  private retryTimer = 0;
  private consecutiveErrors = 0;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private ctxReadable = false;

  constructor(opts: Partial<VisionPipelineOptions> = {}) {
    const d = DEFAULT_VISION_OPTIONS;
    this.opts = {
      model: opts.model === 'full' ? 'full' : 'lite',
      maxPoses: clampInt(opts.maxPoses, 1, 8, d.maxPoses),
      detectMaxSize: clampInt(opts.detectMaxSize, 128, 1920, d.detectMaxSize),
      delegate: opts.delegate === 'GPU' || opts.delegate === 'CPU' ? opts.delegate : 'auto',
      thread: opts.thread === 'worker' || opts.thread === 'main' ? opts.thread : 'auto',
      initTimeoutMs:
        typeof opts.initTimeoutMs === 'number' && opts.initTimeoutMs > 0 ? opts.initTimeoutMs : d.initTimeoutMs,
    };
  }

  /** Result of the last successful initialisation (delegate may switch to CPU later), or null. */
  get initResult(): VisionInitResult | null {
    return this.result;
  }

  get running(): boolean {
    return this.isRunning;
  }

  get stats(): VisionStats {
    return this.rolling.snapshot(performance.now());
  }

  init(onProgress?: (stage: string, fraction: number) => void): Promise<VisionInitResult> {
    if (this.disposed) return Promise.reject(new Error('VisionPipeline was disposed'));
    if (this.backend && this.result) return this.initPromise ?? Promise.resolve(this.result);
    if (onProgress) {
      this.progressListeners.add(onProgress);
      if (this.lastProgress) safeProgress(onProgress, this.lastProgress.stage, this.lastProgress.fraction);
    }
    if (!this.initPromise) {
      const attempt = this.runInit();
      this.initPromise = attempt;
      attempt.then(
        () => this.progressListeners.clear(),
        () => {
          // Allow a later init() call to retry (e.g. after a network error).
          if (this.initPromise === attempt) this.initPromise = null;
          this.progressListeners.clear();
          this.lastProgress = null;
        },
      );
    }
    return this.initPromise;
  }

  start(video: HTMLVideoElement): void {
    if (this.disposed) return;
    if (this.isRunning && this.video === video) return;
    this.stopLoop();
    this.video = video;
    this.isRunning = true;
    this.generation++;
    this.consecutiveErrors = 0;
    this.rolling.reset();
    if (this.backend) this.startFrameSource();
    // Not initialised yet: load now; frames start flowing when ready (errors surface through init()).
    else this.init().catch(() => undefined);
  }

  stop(): void {
    this.isRunning = false;
    this.generation++;
    this.stopLoop();
  }

  setCrop(crop: CropRect): void {
    this.crop = normalizeCrop(crop);
  }

  onFrame(cb: (frame: DetectionFrame) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  setModel(model: ModelVariant): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('VisionPipeline was disposed'));
    const target: ModelVariant = model === 'full' ? 'full' : 'lite';
    this.opts.model = target;
    const run = async (): Promise<void> => {
      // Not initialised yet: the next init() loads opts.model.
      if (!this.initPromise && !this.backend) return;
      await this.init();
      const backend = this.backend;
      // Skip when already loaded, or superseded by a newer setModel() call.
      if (!backend || this.result?.model === target || this.opts.model !== target) return;
      const delegate = await this.guardedLoad(backend, target);
      if (this.backend === backend) this.result = { delegate, inWorker: backend.inWorker, model: target };
    };
    const next = this.modelChain.then(run, run);
    this.modelChain = next.catch(() => undefined);
    return next;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.lifetime.abort();
    this.backend?.dispose();
    this.backend = null;
    this.listeners.clear();
    this.progressListeners.clear();
    this.video = null;
    this.canvas = null;
    this.ctx = null;
  }

  // -------------------------------------------------------------------------------------------------------
  // Initialisation
  // -------------------------------------------------------------------------------------------------------

  private async runInit(): Promise<VisionInitResult> {
    const model = this.opts.model;
    const kinds: Array<'worker' | 'main'> =
      this.opts.thread === 'worker' ? ['worker'] : this.opts.thread === 'main' ? ['main'] : ['worker', 'main'];
    const reasons: string[] = [];
    for (const kind of kinds) {
      let backend: DetectorBackend | null = null;
      try {
        backend = kind === 'worker' ? new WorkerBackend() : await createMainThreadBackend();
        const delegate = await this.guardedLoad(backend, model);
        if (this.disposed) throw new Error('VisionPipeline was disposed');
        this.backend = backend;
        this.result = { delegate, inWorker: backend.inWorker, model };
        if (this.isRunning) this.startFrameSource();
        return this.result;
      } catch (err) {
        backend?.dispose();
        if (this.disposed) throw new Error('VisionPipeline was disposed');
        const where = kind === 'worker' ? 'in a worker' : 'on the main thread';
        reasons.push(`${where}: ${errorMessage(err)}`);
        console.warn(`[vision] pose detection could not start ${where}: ${errorMessage(err)}`);
        // Missing or unreachable files fail the same way on every thread: do not try the next one.
        if (err instanceof AssetError) break;
      }
    }
    throw new Error(`Pose detection could not start (${reasons.join('; ')}).`);
  }

  /**
   * backend.load() with a stall timeout (reset by every progress report) and cancellation on dispose(). A
   * stall while downloading is an AssetError (the network, not the thread, is the problem).
   */
  private guardedLoad(backend: DetectorBackend, model: ModelVariant): Promise<Delegate> {
    const signal = this.lifetime.signal;
    const timeoutMs = this.opts.initTimeoutMs;
    return new Promise<Delegate>((resolve, reject) => {
      let timer = 0;
      let stage = '';
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        finish();
        reject(new Error('initialisation cancelled'));
      };
      const arm = (): void => {
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          finish();
          const seconds = Math.round(timeoutMs / 1000);
          reject(
            stage === STAGE_RUNTIME || stage === STAGE_MODEL
              ? new AssetError(`download stalled (no progress for ${seconds} s while "${stage}")`)
              : new Error(`timed out (no progress for ${seconds} s)`),
          );
        }, timeoutMs);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort);
      arm();
      const onProgress: ProgressFn = (s, fraction) => {
        stage = s;
        arm();
        this.emitProgress(s, fraction);
      };
      backend.load(this.engineConfig(model, backend.inWorker), onProgress, signal).then(
        (delegate) => {
          finish();
          resolve(delegate);
        },
        (err: unknown) => {
          finish();
          reject(err instanceof Error ? err : new Error(errorMessage(err)));
        },
      );
    });
  }

  private engineConfig(model: ModelVariant, inWorker: boolean): EngineConfig {
    // Absolute URLs (the worker and MediaPipe's loader resolve them from other base URLs).
    const base = new URL(import.meta.env.BASE_URL || '/', location.href);
    return {
      wasmBaseUrl: new URL('mediapipe/wasm', base).href,
      modelUrl: new URL(`models/pose_landmarker_${model}.task`, base).href,
      model,
      maxPoses: this.opts.maxPoses,
      delegate: this.opts.delegate,
      useModuleLoader: inWorker,
    };
  }

  private emitProgress(stage: string, fraction: number): void {
    this.lastProgress = { stage, fraction };
    for (const cb of this.progressListeners) safeProgress(cb, stage, fraction);
  }

  /** Replaces a dead backend (e.g. crashed worker) by initialising again. */
  private recoverBackend(dead: DetectorBackend): void {
    if (this.backend !== dead || this.disposed) return;
    dead.dispose();
    this.backend = null;
    this.result = null;
    this.initPromise = null;
    if (this.recoveries >= MAX_RECOVERIES) {
      console.error('[vision] pose detection stopped: the detector failed repeatedly');
      return;
    }
    this.recoveries++;
    this.init().catch((err: unknown) => console.error(`[vision] could not restart pose detection: ${errorMessage(err)}`));
  }

  // -------------------------------------------------------------------------------------------------------
  // Frame loop
  // -------------------------------------------------------------------------------------------------------

  private startFrameSource(): void {
    const video = this.video;
    if (!video || !this.isRunning) return;
    this.stopLoop();
    this.useVfc = typeof video.requestVideoFrameCallback === 'function';
    this.lastVfcAt = performance.now();
    this.frameSeq++; // analyse the current frame right away
    if (this.useVfc) this.requestVfc();
    else this.rafHandle = requestAnimationFrame(this.onAnimationFrame);
    this.watchdog = window.setInterval(this.checkWatchdog, WATCHDOG_MS);
    this.tryGrab();
  }

  private stopLoop(): void {
    this.cancelVfc();
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
    this.rafHandle = 0;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = 0;
  }

  private requestVfc(): void {
    const v = this.video;
    if (!v || this.vfcHandle) return;
    this.vfcVideo = v;
    this.vfcHandle = v.requestVideoFrameCallback(this.onVideoFrame);
  }

  private cancelVfc(): void {
    if (this.vfcHandle && this.vfcVideo) this.vfcVideo.cancelVideoFrameCallback(this.vfcHandle);
    this.vfcHandle = 0;
    this.vfcVideo = null;
  }

  private readonly onVideoFrame = (): void => {
    this.vfcHandle = 0;
    if (!this.isRunning || !this.useVfc || this.video !== this.vfcVideo) return;
    this.lastVfcAt = performance.now();
    this.frameSeq++;
    this.requestVfc();
    this.tryGrab();
  };

  private readonly onAnimationFrame = (): void => {
    this.rafHandle = 0;
    const v = this.video;
    if (!this.isRunning || !v) return;
    const now = performance.now();
    // A changed currentTime marks a new frame; some browsers do not advance currentTime for camera streams,
    // so a new frame is also assumed every RAF_FRAME_MS.
    if (v.currentTime !== this.lastMediaTime || now - this.lastFrameMark >= RAF_FRAME_MS) {
      this.lastMediaTime = v.currentTime;
      this.lastFrameMark = now;
      this.frameSeq++;
    }
    this.rafHandle = requestAnimationFrame(this.onAnimationFrame);
    this.tryGrab();
  };

  /** requestVideoFrameCallback may never fire for a video that is not rendered: fall back to rAF polling. */
  private readonly checkWatchdog = (): void => {
    const v = this.video;
    if (!this.isRunning || !v || !this.useVfc) return;
    if (document.visibilityState === 'hidden' || v.readyState < 2 || v.paused) return;
    if (performance.now() - this.lastVfcAt < VFC_STALL_MS) return;
    this.cancelVfc();
    this.useVfc = false;
    if (!this.rafHandle) this.rafHandle = requestAnimationFrame(this.onAnimationFrame);
  };

  private tryGrab(): void {
    const backend = this.backend;
    if (!this.isRunning || this.inFlight || !backend || this.retryTimer) return;
    if (this.frameSeq === this.grabbedSeq) return;
    const v = this.video;
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    this.grabbedSeq = this.frameSeq;
    this.grab(v, backend);
  }

  private grab(video: HTMLVideoElement, backend: DetectorBackend): void {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const crop = this.crop;
    const g = cropGeometry(crop, vw, vh, this.opts.detectMaxSize);
    // The main-thread backend reads pixels back from this canvas, the worker gets an ImageBitmap of it.
    const ctx = this.ensureCanvas(!backend.inWorker, g.dw, g.dh);
    const canvas = this.canvas;
    if (!ctx || !canvas) {
      this.onDetectError(new Error('2D canvas unavailable'), backend);
      return;
    }
    const captureTime = performance.now();
    try {
      ctx.drawImage(video, g.sx, g.sy, g.sw, g.sh, 0, 0, g.dw, g.dh);
    } catch (err) {
      this.onDetectError(err, backend);
      return;
    }
    this.inFlight = true;
    const gen = this.generation;
    const frame: GrabbedFrame = { canvas, ctx, width: g.dw, height: g.dh };
    backend.detect(frame, captureTime, crop).then(
      (res) => {
        this.inFlight = false;
        if (backend !== this.backend) return;
        this.consecutiveErrors = 0;
        this.lastError = null;
        if (gen === this.generation) this.deliver(res, captureTime, vw, vh, crop);
        this.tryGrab();
      },
      (err: unknown) => {
        this.inFlight = false;
        if (backend !== this.backend) return;
        this.onDetectError(err, backend);
      },
    );
  }

  private ensureCanvas(readable: boolean, w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.canvas || this.ctxReadable !== readable) {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { alpha: false, willReadFrequently: readable });
      this.ctxReadable = readable;
    }
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    return this.ctx;
  }

  private deliver(res: BackendResult, captureTime: number, vw: number, vh: number, crop: Readonly<CropRect>): void {
    const now = performance.now();
    this.rolling.record(now, res.inferenceMs, now - captureTime);
    if (this.result && this.result.delegate !== res.delegate) this.result = { ...this.result, delegate: res.delegate };
    const frame: DetectionFrame = {
      poses: res.poses,
      captureTime,
      videoWidth: vw,
      videoHeight: vh,
      crop,
      inferenceMs: res.inferenceMs,
    };
    for (const cb of this.listeners) {
      try {
        cb(frame);
      } catch (err) {
        console.error('[vision] onFrame listener failed', err);
      }
    }
  }

  private onDetectError(err: unknown, backend: DetectorBackend): void {
    this.consecutiveErrors++;
    this.lastError = errorMessage(err);
    if (this.consecutiveErrors <= 3 || this.consecutiveErrors % 100 === 0) {
      console.warn(`[vision] frame analysis failed (${this.consecutiveErrors}x): ${this.lastError}`);
    }
    if (!backend.alive) {
      this.recoverBackend(backend);
      return;
    }
    // Back off exponentially so a persistent failure does not spin.
    const delay = Math.min(MAX_RETRY_MS, 50 * 2 ** Math.min(6, this.consecutiveErrors));
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = 0;
      this.frameSeq++;
      this.tryGrab();
    }, delay);
  }
}

function safeProgress(cb: ProgressFn, stage: string, fraction: number): void {
  try {
    cb(stage, fraction);
  } catch (err) {
    console.error('[vision] progress callback failed', err);
  }
}
