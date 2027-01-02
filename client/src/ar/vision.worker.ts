// Vision module worker: runs MediaPipe pose detection + outfit descriptors off the main thread (SPEC §5.2).
// Created by VisionPipeline with `new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' })`.
//
// Messages are handled strictly one after another (promise queue): a model switch finishes before the
// next frame is analysed, and the pipeline keeps exactly one frame in flight anyway.

import type { ImageDataLike, PixelRect } from './descriptor';
import { PoseEngine } from './poseEngine';
import { AssetError, errorMessage, type MainToWorker, type WorkerToMain } from './visionProtocol';

/** The parts of DedicatedWorkerGlobalScope used here (the project compiles against the DOM lib). */
interface WorkerScope {
  postMessage(message: WorkerToMain): void;
  onmessage: ((ev: MessageEvent<MainToWorker>) => void) | null;
}

const scope = self as unknown as WorkerScope;
let queue: Promise<void> = Promise.resolve();
// The person detector is set up between two pictures, in the same queue.
const engine = new PoseEngine((task) => (queue = queue.then(task).catch((err: unknown) => console.error('[vision worker]', errorMessage(err)))));

// Reusable 2D canvas for reading frame pixels (descriptor). willReadFrequently keeps it CPU-backed so
// getImageData does not stall on a GPU readback.
let pixelCanvas: OffscreenCanvas | null = null;
let pixelCtx: OffscreenCanvasRenderingContext2D | null = null;

/** Pixels of `rect` only (the regions the descriptors sample), not the whole bitmap. */
function readPixels(bitmap: ImageBitmap, rect: PixelRect): ImageDataLike | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const w = rect.w;
  const h = rect.h;
  if (!(w > 0 && h > 0)) return null;
  if (!pixelCanvas) {
    pixelCanvas = new OffscreenCanvas(w, h);
    pixelCtx = pixelCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!pixelCtx) return null;
  if (pixelCanvas.width !== w || pixelCanvas.height !== h) {
    pixelCanvas.width = w;
    pixelCanvas.height = h;
  }
  pixelCtx.drawImage(bitmap, rect.x, rect.y, w, h, 0, 0, w, h);
  const img = pixelCtx.getImageData(0, 0, w, h);
  return { data: img.data, width: w, height: h, x: rect.x, y: rect.y, frameWidth: bitmap.width, frameHeight: bitmap.height };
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
        width: bitmap.width,
        height: bitmap.height,
        timestamp: msg.timestamp,
        crop: msg.crop,
        resetTracking: msg.resetTracking === true,
        readPixels: (rect) => readPixels(bitmap, rect),
      });
      scope.postMessage({ type: 'result', reqId, poses: out.poses, inferenceMs: out.inferenceMs, delegate: out.delegate, finder: out.finder });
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
