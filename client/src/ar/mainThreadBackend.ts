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
  private readonly engine = new PoseEngine();
  private queue: Promise<unknown> = Promise.resolve();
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
        timestamp,
        crop,
        readPixels: () => frame.ctx.getImageData(0, 0, frame.width, frame.height),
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
