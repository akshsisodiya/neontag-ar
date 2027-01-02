// Main-thread fallback backend (SPEC §5.2), used when the module worker cannot be created or initialised
// (e.g. browsers without WebGL in workers). Loaded lazily by VisionPipeline (separate chunk) so the MediaPipe
// bundle is only fetched on the main thread when needed.
//
// Uses the classic WASM loader: on the main thread MediaPipe injects the loader as a classic <script>, which
// cannot parse the ES-module loader (it contains `export` / `import.meta`).

import type { CropRect } from '../types';
import { PoseEngine } from './poseEngine';
import type { BackendResult, Delegate, DetectorBackend, EngineConfig, GrabbedFrame, ProgressFn } from './visionProtocol';

/** Lets the browser render before a blocking detection call runs on the main thread. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export class MainThreadBackend implements DetectorBackend {
  readonly inWorker = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly engine = new PoseEngine((task) => this.enqueue(task));
  private disposed = false;

  get alive(): boolean {
    return !this.disposed;
  }

  load(config: EngineConfig, onProgress: ProgressFn, signal: AbortSignal): Promise<Delegate> {
    return this.enqueue(() => this.engine.load({ ...config, useModuleLoader: false }, onProgress, signal));
  }

  detect(frame: GrabbedFrame, timestamp: number, crop: CropRect): Promise<BackendResult> {
    return this.enqueue(async () => {
      await yieldToEventLoop();
      if (this.disposed) throw new Error('vision backend disposed');
      // The grab canvas is the detector input; its pixels feed the outfit descriptor (same image).
      return this.engine.detect({
        source: frame.canvas,
        width: frame.width,
        height: frame.height,
        timestamp,
        crop,
        resetTracking: frame.resetTracking === true,
        // Only the rectangle the descriptors sample (a full-frame read allocates ~1 MB per frame).
        readPixels: (rect) => {
          const img = frame.ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
          return { data: img.data, width: rect.w, height: rect.h, x: rect.x, y: rect.y, frameWidth: frame.width, frameHeight: frame.height };
        },
      });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.engine.close();
  }

  /** Serializes engine calls (the engine is not re-entrant). */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
