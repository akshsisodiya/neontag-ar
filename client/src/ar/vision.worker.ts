// Vision module worker: runs MediaPipe pose detection + outfit descriptors off the main thread (SPEC §5.2).
// Created by VisionPipeline with `new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' })`.
//
// Messages are handled strictly one after another (promise queue): a model switch finishes before the
// next frame is analysed, and the pipeline keeps exactly one frame in flight anyway.

import type { ImageDataLike } from './descriptor';
import { PoseEngine } from './poseEngine';
import { AssetError, errorMessage, type MainToWorker, type WorkerToMain } from './visionProtocol';

/** The parts of DedicatedWorkerGlobalScope used here (the project compiles against the DOM lib). */
interface WorkerScope {
  postMessage(message: WorkerToMain): void;
  onmessage: ((ev: MessageEvent<MainToWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;
const engine = new PoseEngine();
let queue: Promise<void> = Promise.resolve();

// Reusable 2D canvas for reading frame pixels (descriptor). willReadFrequently keeps it CPU-backed so
// getImageData does not stall on a GPU readback.
let pixelCanvas: OffscreenCanvas | null = null;
let pixelCtx: OffscreenCanvasRenderingContext2D | null = null;

function readPixels(bitmap: ImageBitmap): ImageDataLike | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const w = bitmap.width;
  const h = bitmap.height;
  if (!pixelCanvas) {
    pixelCanvas = new OffscreenCanvas(w, h);
    pixelCtx = pixelCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!pixelCtx) return null;
  if (pixelCanvas.width !== w || pixelCanvas.height !== h) {
    pixelCanvas.width = w;
    pixelCanvas.height = h;
  }
  pixelCtx.drawImage(bitmap, 0, 0);
  return pixelCtx.getImageData(0, 0, w, h);
}

async function handle(msg: MainToWorker): Promise<void> {
  if (msg.type === 'init') {
    const { reqId } = msg;
    try {
      const delegate = await engine.load(msg.config, (stage, fraction) =>
        scope.postMessage({ type: 'progress', reqId, stage, fraction }),
      );
      scope.postMessage({ type: 'ready', reqId, delegate });
    } catch (err) {
      scope.postMessage({ type: 'error', reqId, message: errorMessage(err), asset: err instanceof AssetError });
    }
    return;
  }
  if (msg.type === 'frame') {
    const { reqId, bitmap } = msg;
    try {
      const out = await engine.detect({
        source: bitmap,
        timestamp: msg.timestamp,
        crop: msg.crop,
        readPixels: () => readPixels(bitmap),
      });
      scope.postMessage({ type: 'result', reqId, poses: out.poses, inferenceMs: out.inferenceMs, delegate: out.delegate });
    } catch (err) {
      scope.postMessage({ type: 'error', reqId, message: errorMessage(err) });
    } finally {
      bitmap.close();
    }
  }
}

scope.onmessage = (ev) => {
  const msg = ev.data;
  // handle() reports its own errors; the catch only keeps the queue alive if posting a reply failed.
  queue = queue
    .then(() => handle(msg))
    .catch((err: unknown) => console.error('[vision worker]', errorMessage(err)));
};
