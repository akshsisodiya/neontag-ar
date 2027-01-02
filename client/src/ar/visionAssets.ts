// The files the vision pipeline downloads (SPEC §5.2, §7.5, ADR-0027): one place for their URLs and approximate
// sizes, shared by VisionPipeline (engine config), poseEngine (progress without Content-Length) and the first-load
// prefetch (client/src/ar/assetPrefetch.ts), so the prefetch always fetches exactly what AR will load.
//
// MediaPipe's FilesetResolver picks `vision_wasm_module_internal.{js,wasm}` for the module-worker loader and
// `vision_wasm_internal.{js,wasm}` for the classic loader (main-thread fallback); visionAssets.test.ts checks these
// names against the installed @mediapipe/tasks-vision.

import type { ModelVariant } from '../types';

/** Approximate sizes in bytes (progress when the server sends no usable Content-Length, e.g. compressed). */
export const EXPECTED_BYTES = { wasm: 14_800_000, loader: 337_000, lite: 5_800_000, full: 9_400_000, finder: 4_602_795 } as const;

export interface VisionAssetUrls {
  /** Directory handed to FilesetResolver.forVisionTasks (no trailing slash). */
  wasmBaseUrl: string;
  /** The Emscripten loader script MediaPipe imports. */
  loaderUrl: string;
  /** The WASM binary poseEngine downloads. */
  wasmUrl: string;
  /** The pose model (.task). */
  modelUrl: string;
}

/** Absolute URLs of everything one landmarker needs. `moduleLoader`: true in the module worker (the normal path). */
export function visionAssetUrls(base: string, model: ModelVariant, moduleLoader: boolean): VisionAssetUrls {
  const wasmBaseUrl = new URL('mediapipe/wasm', base).href;
  const stem = `${wasmBaseUrl}/vision_wasm${moduleLoader ? '_module' : ''}_internal`;
  return {
    wasmBaseUrl,
    loaderUrl: `${stem}.js`,
    wasmUrl: `${stem}.wasm`,
    modelUrl: new URL(`models/pose_landmarker_${model}.task`, base).href,
  };
}

/** The person detector (personFinder.ts). Not in prefetchAssets(): nothing ever waits for it. */
export function finderModelUrl(base: string): string {
  return new URL('models/efficientdet_lite0_int8_v1.tflite', base).href;
}

export interface PrefetchAsset {
  url: string;
  /** Expected size in bytes (replaced by Content-Length when the server sends a usable one). */
  bytes: number;
  /** Short label for logs and errors. */
  label: string;
}

/** Which MediaPipe runtime the pose pipeline runs: 'module' in the module worker (normal), 'classic' on the main thread. */
export type VisionRuntime = 'module' | 'classic';

/** localStorage key: the runtime the last successful AR start used (written by main.ts). */
export const VISION_RUNTIME_KEY = 'neontag.visionRuntime';

/**
 * Which runtime to prefetch (ADR-0027). The one the last AR start on this device used wins. Before any game: the
 * main-thread fallback (classic) when the module worker cannot run MediaPipe, i.e. iOS / iPadOS before 17 (Safari 16
 * has no WebGL in an OffscreenCanvas, STATUS) or no OffscreenCanvas at all; otherwise the module worker.
 */
export function chooseVisionRuntime(stored: string | null, iosMajor: number | null, hasOffscreenCanvas: boolean): VisionRuntime {
  if (stored === 'module' || stored === 'classic') return stored;
  if (!hasOffscreenCanvas) return 'classic';
  if (iosMajor !== null && iosMajor < 17) return 'classic';
  return 'module';
}

/**
 * What the first-load prefetch downloads for `models`: the runtime (loader + WASM) and each model, in this order
 * (the runtime is shared, so it comes first). `runtime` picks the module-worker files (default) or the main-thread
 * fallback's (chooseVisionRuntime); the other runtime is fetched (and cached) on demand if it is ever used.
 */
export function prefetchAssets(base: string, models: readonly ModelVariant[], runtime: VisionRuntime = 'module'): PrefetchAsset[] {
  const out: PrefetchAsset[] = [];
  const seen = new Set<string>();
  const add = (a: PrefetchAsset): void => {
    if (seen.has(a.url)) return;
    seen.add(a.url);
    out.push(a);
  };
  const moduleLoader = runtime === 'module';
  for (const model of models) {
    const u = visionAssetUrls(base, model, moduleLoader);
    add({ url: u.loaderUrl, bytes: EXPECTED_BYTES.loader, label: 'AI runtime loader' });
    add({ url: u.wasmUrl, bytes: EXPECTED_BYTES.wasm, label: 'AI runtime' });
  }
  for (const model of models) {
    add({ url: visionAssetUrls(base, model, moduleLoader).modelUrl, bytes: EXPECTED_BYTES[model], label: `pose model (${model})` });
  }
  return out;
}
