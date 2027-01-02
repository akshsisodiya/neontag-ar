// Types and constants shared by the vision pipeline (main thread), the vision worker and the main-thread
// fallback backend. Deliberately free of runtime imports so the main bundle does not pull in MediaPipe.

import type { CropRect, DetectedPose, FinderStats, ModelVariant } from '../types';

export type Delegate = 'GPU' | 'CPU';

/**
 * 'auto': GPU delegate first unless the WebGL renderer is a software rasterizer (SwiftShader / llvmpipe),
 * where the CPU (XNNPACK) path is faster; CPU fallback in every case.
 * 'GPU': GPU first, CPU fallback. 'CPU': CPU only.
 */
export type DelegatePreference = 'auto' | 'GPU' | 'CPU';

/** Everything the pose engine needs to load a model (all URLs absolute). */
export interface EngineConfig {
  /** Directory holding vision_wasm[_module]_internal.{js,wasm}. */
  wasmBaseUrl: string;
  modelUrl: string;
  model: ModelVariant;
  maxPoses: number;
  delegate: DelegatePreference;
  /**
   * true: ES-module WASM loader (required in module workers, where importScripts is unavailable).
   * false: classic loader (the only one that works on the main thread: MediaPipe injects a classic <script>).
   */
  useModuleLoader: boolean;
  /** The person detector, loaded after the first pictures; null = do without it. */
  finderUrl?: string | null;
}

export type ProgressFn = (stage: string, fraction: number) => void;

/** Progress stage labels (SPEC §5.2). */
export const STAGE_RUNTIME = 'Loading AI runtime';
export const STAGE_MODEL = 'Loading pose model';
export const STAGE_WARMUP = 'Warming up';

/**
 * Failure caused by the runtime / model files (unreachable, missing, or not what they should be). Running
 * detection on another thread cannot fix it, so the pipeline does not retry on the main thread.
 */
export class AssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssetError';
  }
}

/** Result of one analysed frame, before the pipeline adds frame metadata. */
export interface BackendResult {
  poses: DetectedPose[];
  inferenceMs: number;
  /** Delegate actually used (may change from GPU to CPU after a runtime failure). */
  delegate: Delegate;
  finder?: FinderStats | null;
}

/** A frame drawn by the pipeline into its reusable canvas (the crop region, scaled to ≤ detectMaxSize). */
export interface GrabbedFrame {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** A new scene starts with this frame (first after start(), new camera stream / size): drop MediaPipe tracking. */
  resetTracking?: boolean;
}

/** Where detection runs: a module worker, or the main thread as a fallback. */
export interface DetectorBackend {
  readonly inWorker: boolean;
  /** False once the backend can no longer analyse frames (worker crashed, disposed): it must be replaced. */
  readonly alive: boolean;
  /** Loads (or switches to) the model in `config`. Keeps the previous model working if loading fails. */
  load(config: EngineConfig, onProgress: ProgressFn, signal: AbortSignal): Promise<Delegate>;
  detect(frame: GrabbedFrame, timestamp: number, crop: CropRect): Promise<BackendResult>;
  dispose(): void;
}

// ---------------------------------------------------------------------------------------------------------
// Worker messages
// ---------------------------------------------------------------------------------------------------------

export type MainToWorker =
  | { type: 'init'; reqId: number; config: EngineConfig }
  /** `bitmap` is transferred; the worker closes it. `timestamp` = main-thread capture time (ms). */
  | { type: 'frame'; reqId: number; bitmap: ImageBitmap; timestamp: number; crop: CropRect; resetTracking?: boolean };

export type WorkerToMain =
  | { type: 'progress'; reqId: number; stage: string; fraction: number }
  | { type: 'ready'; reqId: number; delegate: Delegate }
  | { type: 'result'; reqId: number; poses: DetectedPose[]; inferenceMs: number; delegate: Delegate; finder?: FinderStats | null }
  /** `asset`: the failure is an AssetError (see above). */
  | { type: 'error'; reqId: number; message: string; asset?: boolean };

/** Human-readable message for anything thrown (Errors, DOM Events from failed script loads, strings...). */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  if (typeof Event !== 'undefined' && err instanceof Event) {
    const target = err.target as { src?: unknown } | null;
    const src = target && typeof target.src === 'string' ? ` (${target.src})` : '';
    return `failed to load a resource${src}`;
  }
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}
