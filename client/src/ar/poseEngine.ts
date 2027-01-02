// MediaPipe PoseLandmarker wrapper shared by the vision worker and the main-thread fallback (SPEC §5.2).
//
// - Downloads the WASM binary and the model itself (parallel, with byte progress) and hands them to
//   MediaPipe as a blob URL / buffer, so progress is real and nothing is downloaded twice.
// - Creates the landmarker GPU-first with CPU fallback (creation, warm-up or a later detection failure).
// - After the first pictures: loads the person detector (finderEngine.ts), which then finds people whom the pose model misses.
// - Per frame: detectForVideo, outfit descriptor from the same pixels (bitmap-relative landmarks), then
//   landmarks mapped from the analysed crop to full-frame coordinates.

import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import type { CropRect, DetectedPose, Landmark } from '../types';
import { LM, NUM_LANDMARKS } from '../types';
import { describeOutfit, outfitSampleBounds, pictureLight } from './outfit';
import { computeDescriptor, descriptorSampleBounds, isPartialView, unionRect, type ImageDataLike, type PixelRect } from './descriptor';
import { FinderEngine, type CreateTask, type PictureSource, type WasmFiles } from './finderEngine';
import { mapToFullFrame, toLandmark } from './frameMath';
import type { FoundPerson } from './personFinder';
import {
  AssetError,
  STAGE_MODEL,
  STAGE_RUNTIME,
  STAGE_WARMUP,
  errorMessage,
  type BackendResult,
  type Delegate,
  type EngineConfig,
  type ProgressFn,
} from './visionProtocol';
import { EXPECTED_BYTES } from './visionAssets';

/** Fraction of the progress bar used by the downloads; the rest is landmarker creation + warm-up. */
const DOWNLOAD_SHARE = 0.8;
const CREATED_FRACTION = 0.92;
/** Warm-up frame size (a realistic size so GPU buffers are allocated before the first real frame). */
const WARMUP_W = 320;
const WARMUP_H = 180;
/** Max detector rebuilds after detection failures (GPU driver errors, lost WebGL context). */
const MAX_REBUILDS = 3;
/** Size of the empty frame used to drop MediaPipe's tracking state. */
const BLANK_SIZE = 64;
/** Shoulder visibility below which no descriptor can be computed (mirrors descriptor.ts). */
const DESCRIPTOR_MIN_SHOULDER_V = 0.5;
/** The person detector is loaded after this many analysed pictures, so it never delays the first ones. */
const FINDER_AFTER = 5;

/** One frame to analyse. */
export interface EngineInput {
  /** ImageBitmap (worker) or canvas (main thread) holding the crop region. */
  source: PictureSource;
  /** Size of `source` in px. */
  width: number;
  height: number;
  timestamp: number;
  /** Region of the full camera frame shown in `source` (normalized). */
  crop: CropRect;
  /**
   * The frame shows a different scene than the previous one (first frame after start(), new camera stream):
   * MediaPipe's tracking state must be dropped first.
   */
  resetTracking?: boolean;
  /**
   * RGBA pixels of `rect` (pixels of `source`), as a window ImageDataLike (x/y = rect origin, frameWidth /
   * frameHeight = source size). Called at most once per frame, only when some pose can get a descriptor, with
   * the union of the regions the descriptors sample — not the whole frame (VIS-6).
   */
  readPixels(rect: PixelRect): ImageDataLike | null;
}

/** What the previous frame's MediaPipe tracking state refers to. */
export interface TrackingContext {
  crop: CropRect;
  width: number;
  height: number;
}

/**
 * Whether MediaPipe's tracking state must be dropped before analysing `next` (pure). Its tracked regions are in
 * input-image coordinates of the previous frame: when the crop (scope zoom), the input size (device rotation)
 * or the scene (camera flip / restart, `resetTracking`) changes, they point at the wrong place and produce
 * displaced or duplicated people. Nothing to drop before the first frame.
 */
export function trackingResetNeeded(prev: TrackingContext | null, next: TrackingContext & { resetTracking?: boolean }): boolean {
  if (!prev) return false;
  return !!next.resetTracking || !sameCrop(prev.crop, next.crop) || prev.width !== next.width || prev.height !== next.height;
}

interface WebGlProbe {
  webgl2: boolean;
  software: boolean;
  renderer: string;
}

/** Checks for WebGL2 and whether it is a software rasterizer (where the GPU delegate is slower than CPU). */
function probeWebGl(): WebGlProbe {
  try {
    const canvas: OffscreenCanvas | HTMLCanvasElement | null =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(1, 1)
        : typeof document !== 'undefined'
          ? document.createElement('canvas')
          : null;
    const gl = canvas ? (canvas.getContext('webgl2') as WebGL2RenderingContext | null) : null;
    if (!gl) return { webgl2: false, software: false, renderer: '' };
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { webgl2: true, software: /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer), renderer };
  } catch {
    return { webgl2: false, software: false, renderer: '' };
  }
}

/**
 * MediaPipe loads the WASM loader with `import()` in module workers and then clears the global
 * `ModuleFactory` the loader defines. Because an ES module is evaluated only once, a second landmarker in
 * the same worker (GPU→CPU fallback, model switch) would fail with "ModuleFactory not set". Re-publish the
 * cached module's default export before every creation.
 */
async function restoreModuleFactory(loaderUrl: string): Promise<void> {
  const g = globalThis as { ModuleFactory?: unknown };
  if (typeof g.ModuleFactory === 'function') return;
  const mod = (await import(/* @vite-ignore */ loaderUrl)) as { default?: unknown };
  if (typeof mod.default === 'function') g.ModuleFactory = mod.default;
}

/**
 * MediaPipe's WASM module binds its stderr to `console.error` when an instance is created, so TFLite's
 * informational "INFO: Created TensorFlow Lite XNNPACK delegate for CPU." would be logged as an error (and
 * trip "no console errors" checks). While a landmarker is created, console.error is swapped for a filter
 * that downgrades "INFO:" lines to console.info. The new instance keeps the filter bound; the global
 * console.error is restored as soon as creation settles.
 */
async function withInfoLogsDowngraded<T>(create: () => Promise<T>): Promise<T> {
  const original = console.error;
  const filter = (...args: unknown[]): void => {
    if (typeof args[0] === 'string' && args[0].startsWith('INFO:')) console.info(...args);
    else original.apply(console, args);
  };
  console.error = filter;
  try {
    return await create();
  } finally {
    // Leave the console alone if someone else replaced console.error in the meantime.
    if (console.error === filter) console.error = original;
  }
}

interface DownloadState {
  loaded: number;
  total: number;
  done: boolean;
}

/** Streams a same-origin file into chunks, reporting bytes as they arrive. Rejects HTML (SPA fallback) responses. */
async function download(
  url: string,
  what: string,
  expected: number,
  state: DownloadState,
  onBytes: () => void,
  signal: AbortSignal | undefined,
): Promise<Uint8Array[]> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', signal });
  } catch (err) {
    signal?.throwIfAborted();
    throw new AssetError(`could not download the ${what} (${errorMessage(err)})`);
  }
  if (!res.ok) throw new AssetError(`could not download the ${what}: HTTP ${res.status} for ${url}`);
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) {
    throw new AssetError(`the ${what} is missing on the server (${url} returned a web page); run "npm run assets"`);
  }
  // Content-Length is the compressed size when Content-Encoding is set, so only trust it without one.
  const length = Number(res.headers.get('content-length'));
  state.total = !res.headers.get('content-encoding') && length > 0 ? length : expected;
  const chunks: Uint8Array[] = [];
  try {
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      chunks.push(buf);
      state.loaded = buf.length;
    } else {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        state.loaded += value.length;
        if (state.loaded > state.total) state.total = state.loaded;
        onBytes();
      }
    }
  } catch (err) {
    // Connection dropped mid-download.
    signal?.throwIfAborted();
    throw new AssetError(`could not download the ${what} (${errorMessage(err)})`);
  }
  state.done = true;
  state.total = state.loaded;
  onBytes();
  return chunks;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

function startsWith(chunks: readonly Uint8Array[], magic: readonly number[]): boolean {
  const first = chunks[0];
  if (!first || first.length < magic.length) return false;
  return magic.every((b, i) => first[i] === b);
}

/** True when the bytes start (after whitespace) with '<', i.e. an HTML / XML document. */
function looksLikeMarkup(bytes: Uint8Array): boolean {
  for (let i = 0; i < Math.min(bytes.length, 64); i++) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0xef || b === 0xbb || b === 0xbf) continue;
    return b === 0x3c;
  }
  return false;
}

/** True when at least one pose could get an outfit descriptor (both shoulders clearly visible). */
function descriptorPossible(lms: readonly Landmark[]): boolean {
  return lms[LM.LEFT_SHOULDER].v >= DESCRIPTOR_MIN_SHOULDER_V && lms[LM.RIGHT_SHOULDER].v >= DESCRIPTOR_MIN_SHOULDER_V;
}

/**
 * Owns one PoseLandmarker. Not re-entrant: callers serialize load() / detect() (the worker and the
 * main-thread backend both run them through a promise queue).
 */
export class PoseEngine {
  private landmarker: PoseLandmarker | null = null;
  private config: EngineConfig | null = null;
  private loaderUrl = '';
  /** WASM binary (kept so the detector can be rebuilt without the network) and the URL it came from. */
  private wasm: Blob | null = null;
  private wasmUrl = '';
  /** Model bytes of the current model (kept for rebuilds). */
  private modelBytes: Uint8Array | null = null;
  private current: Delegate = 'CPU';
  private lastTs = 0;
  private rebuilds = 0;
  /** Crop and input size of the previous frame (tracking state refers to them). */
  private lastInput: TrackingContext | null = null;
  private blank: ImageData | null = null;
  private finder: FinderEngine | null = null;
  /** Milliseconds that reading the clothes took in the last picture. */
  private readMs = 0;
  /** Pictures analysed so far, up to FINDER_AFTER. */
  private pictures = 0;

  /** `enqueue` runs a task when no picture is being analysed; without it there is no person detector. */
  constructor(private readonly enqueue: ((task: () => Promise<void>) => Promise<unknown>) | null = null) {}

  get delegate(): Delegate {
    return this.current;
  }

  get ready(): boolean {
    return this.landmarker !== null;
  }

  /**
   * Loads the runtime (once) and the model in `config`, creates and warms up the landmarker. When a
   * landmarker already exists (model switch) it keeps working until the new one is ready, and stays if
   * loading fails.
   */
  async load(config: EngineConfig, onProgress: ProgressFn, signal?: AbortSignal): Promise<Delegate> {
    const fileset = await FilesetResolver.forVisionTasks(config.wasmBaseUrl, config.useModuleLoader);
    const wasmUrl = fileset.wasmBinaryPath;
    const needWasm = this.wasm === null || this.wasmUrl !== wasmUrl;
    const wasmState: DownloadState = { loaded: 0, total: needWasm ? EXPECTED_BYTES.wasm : 0, done: !needWasm };
    const modelState: DownloadState = { loaded: 0, total: EXPECTED_BYTES[config.model] ?? EXPECTED_BYTES.full, done: false };
    let lastStage = '';
    let lastFraction = -1;
    const report = (): void => {
      const total = wasmState.total + modelState.total;
      const fraction = total > 0 ? (DOWNLOAD_SHARE * (wasmState.loaded + modelState.loaded)) / total : 0;
      const stage = wasmState.done ? STAGE_MODEL : STAGE_RUNTIME;
      // Throttle: report stage changes and ≥ 1 % steps only.
      if (stage === lastStage && fraction - lastFraction < 0.01 && fraction < DOWNLOAD_SHARE) return;
      lastStage = stage;
      lastFraction = fraction;
      onProgress(stage, Math.min(DOWNLOAD_SHARE, fraction));
    };
    report();

    const [wasmChunks, modelChunks] = await Promise.all([
      needWasm ? download(wasmUrl, 'AI runtime (WASM)', EXPECTED_BYTES.wasm, wasmState, report, signal) : Promise.resolve(null),
      download(config.modelUrl, 'pose model', modelState.total, modelState, report, signal),
    ]);
    if (wasmChunks) {
      if (!startsWith(wasmChunks, [0x00, 0x61, 0x73, 0x6d])) {
        throw new AssetError(`${wasmUrl} is not a WebAssembly file; run "npm run assets"`);
      }
      this.wasm = new Blob(wasmChunks as BlobPart[], { type: 'application/wasm' });
      this.wasmUrl = wasmUrl;
    }
    const modelBytes = concat(modelChunks);
    // A page served instead of the model (e.g. an SPA fallback without text/html content type).
    if (modelBytes.length < 1024 || looksLikeMarkup(modelBytes)) {
      throw new AssetError(`${config.modelUrl} is not a pose model (.task) file; run "npm run assets"`);
    }
    signal?.throwIfAborted();

    onProgress(STAGE_WARMUP, DOWNLOAD_SHARE);
    let lastError: unknown = null;
    for (const delegate of this.delegateOrder(config.delegate)) {
      let created: PoseLandmarker | null = null;
      try {
        created = await this.create(fileset.wasmLoaderPath, config.useModuleLoader, modelBytes, delegate, config.maxPoses);
        signal?.throwIfAborted();
        onProgress(STAGE_WARMUP, CREATED_FRACTION);
        this.warmUp(created);
      } catch (err) {
        created?.close();
        if (signal?.aborted) throw err;
        lastError = err;
        console.warn(`[vision] ${delegate} delegate unavailable: ${errorMessage(err)}`);
        continue;
      }
      this.landmarker?.close();
      this.landmarker = created;
      this.config = config;
      this.loaderUrl = fileset.wasmLoaderPath;
      this.modelBytes = modelBytes;
      this.current = delegate;
      this.rebuilds = 0;
      onProgress(STAGE_WARMUP, 1);
      return delegate;
    }
    throw new Error(`could not create the pose detector (${errorMessage(lastError)})`);
  }

  /** Runs detection on one frame. Rebuilds the detector (GPU → CPU) and retries once if detection throws. */
  async detect(input: EngineInput): Promise<BackendResult> {
    if (!this.landmarker) throw new Error('pose detector is not initialised');
    const t0 = performance.now();
    const ctx: TrackingContext = { crop: { ...input.crop }, width: input.width, height: input.height };
    if (trackingResetNeeded(this.lastInput, { ...ctx, resetTracking: input.resetTracking })) this.forgetTracking(input.timestamp);
    if (input.resetTracking) this.finder?.forget();
    this.lastInput = ctx;
    let result: PoseLandmarkerResult;
    try {
      result = this.landmarker.detectForVideo(input.source, this.nextTimestamp(input.timestamp));
    } catch (err) {
      result = await this.recover(err, input);
    }
    const poseMs = performance.now() - t0;
    const poses: DetectedPose[] = [];
    let t1 = t0 + poseMs;
    try {
      // Pass 1: landmarks (still relative to the analysed image) and the union of the regions the descriptors
      // will sample, so only that rectangle is read back (at most once per frame, only when needed).
      const all: Landmark[][] = [];
      for (const raw of result.landmarks) {
        if (!raw || raw.length < NUM_LANDMARKS) continue;
        const lms: Landmark[] = new Array<Landmark>(NUM_LANDMARKS);
        for (let i = 0; i < NUM_LANDMARKS; i++) lms[i] = toLandmark(raw[i]);
        all.push(lms);
      }
      const people = this.finder?.run(input.source, input.width, input.height, input.crop, all, poseMs + this.readMs) ?? null;
      t1 = performance.now();
      const list = people ?? all.map(bySkeleton);
      let rect: PixelRect | null = null;
      for (const { landmarks: lms, readable } of list) {
        if (!readable || !descriptorPossible(lms)) continue;
        rect = unionRect(rect, descriptorSampleBounds(lms, input.width, input.height));
        rect = unionRect(rect, outfitSampleBounds(lms, input.width, input.height));
      }
      const pixels = rect ? safeRead(input, rect) : null;
      // Pass 2: descriptors from the same pixels, then landmarks mapped to full-frame coordinates.
      for (const person of list) {
        const { landmarks: lms, readable } = person;
        const descriptor = pixels && readable && descriptorPossible(lms) ? computeDescriptor(pixels, lms) : null;
        const descriptorPartial = descriptor !== null && isPartialView(lms, input.width, input.height);
        // Both descriptions or only the old one: whether the view is partial holds for both.
        const outfit = pixels && descriptor ? describeOutfit(pixels, lms) : null;
        const light = pixels && readable ? pictureLight(pixels, lms) : null;
        mapToFullFrame(lms, input.crop);
        const pose: DetectedPose = { landmarks: lms, descriptor, descriptorPartial, outfit, light };
        if (person.box) pose.box = boxInFrame(person.box, input);
        if (person.by === 'crop') pose.cropped = true;
        if (person.by === 'box') pose.guessed = true;
        poses.push(pose);
      }
    } finally {
      result.close();
    }
    this.readMs = performance.now() - t1;
    this.loadFinder();
    const finder = this.finder;
    return { poses, inferenceMs: poseMs + (finder?.lastMs ?? 0), delegate: this.current, finder: finder?.stats ?? null };
  }

  /** Once, after the first pictures. The game goes on meanwhile, and stays as it is when this fails. */
  private loadFinder(): void {
    const { config, enqueue, modelBytes, wasm } = this;
    if (this.pictures >= FINDER_AFTER || ++this.pictures < FINDER_AFTER) return;
    if (!enqueue || !config?.finderUrl || !modelBytes || !wasm) return;
    const finder = new FinderEngine();
    const create: CreateTask = (make) => this.createTask(this.loaderUrl, config.useModuleLoader, make);
    const gaveUp = (err: unknown): void => {
      finder.close();
      console.info(`[vision] going on without the person detector: ${errorMessage(err)}`);
    };
    downloadFinder(config.finderUrl).then(async (bytes) => {
      let failed: unknown = null;
      for (const step of [() => finder.createDetector(create, bytes), () => finder.createCloseLook(create, modelBytes, this.current)]) {
        // One at a time between two pictures: each takes a moment.
        await enqueue(async () => {
          if (failed || !this.landmarker) return;
          try {
            await step();
          } catch (err) {
            failed = err;
          }
        });
      }
      if (failed || !this.landmarker || !finder.ready) gaveUp(failed ?? 'stopped');
      else this.finder = finder;
    }).catch(gaveUp);
  }

  close(): void {
    this.landmarker?.close();
    this.landmarker = null;
    this.finder?.close();
    this.finder = null;
    this.config = null;
    this.wasm = null;
    this.modelBytes = null;
  }

  private delegateOrder(pref: EngineConfig['delegate']): Delegate[] {
    if (pref === 'CPU') return ['CPU'];
    if (pref === 'GPU') return ['GPU', 'CPU'];
    const gl = probeWebGl();
    if (!gl.webgl2 || gl.software) {
      if (gl.software) console.info(`[vision] software WebGL renderer (${gl.renderer}): using the CPU delegate`);
      return ['CPU'];
    }
    return ['GPU', 'CPU'];
  }

  private async create(
    loaderUrl: string,
    moduleLoader: boolean,
    model: Uint8Array,
    delegate: Delegate,
    maxPoses: number,
  ): Promise<PoseLandmarker> {
    return this.createTask(loaderUrl, moduleLoader, (files) =>
      PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'VIDEO',
        numPoses: maxPoses,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
        outputSegmentationMasks: false,
      }),
    );
  }

  /** Every MediaPipe task gets its own copy of the runtime, made from the bytes that are here already. */
  private async createTask<T>(loaderUrl: string, moduleLoader: boolean, make: (files: WasmFiles) => Promise<T>): Promise<T> {
    if (!this.wasm) throw new Error('AI runtime not downloaded');
    if (moduleLoader) await restoreModuleFactory(loaderUrl);
    const binaryUrl = URL.createObjectURL(this.wasm);
    try {
      return await withInfoLogsDowngraded(() =>
        make({ wasmLoaderPath: loaderUrl, wasmBinaryPath: binaryUrl }),
      );
    } finally {
      URL.revokeObjectURL(binaryUrl);
    }
  }

  /** One detection on a blank frame: compiles kernels / shaders and surfaces delegate failures early. */
  private warmUp(lm: PoseLandmarker): void {
    const img = new ImageData(WARMUP_W, WARMUP_H);
    img.data.fill(128);
    lm.detectForVideo(img, this.nextTimestamp(performance.now())).close();
  }

  /**
   * Between frames MediaPipe follows each person with a region of interest in INPUT-image coordinates. When
   * the analysed crop changes (scope zoom), those regions point at the wrong place and produce displaced
   * landmarks for several frames. Analysing an empty frame drops every tracked person, so the next frame
   * starts from fresh detections. Costs roughly one inference, only when the crop changes.
   */
  private forgetTracking(timestamp: number): void {
    if (!this.landmarker) return;
    if (!this.blank) {
      this.blank = new ImageData(BLANK_SIZE, BLANK_SIZE);
      this.blank.data.fill(128);
    }
    try {
      this.landmarker.detectForVideo(this.blank, this.nextTimestamp(timestamp - 1)).close();
    } catch (err) {
      // Not fatal: a real failure resurfaces on the next detection.
      console.warn(`[vision] could not reset tracking: ${errorMessage(err)}`);
    }
  }

  private async recover(err: unknown, input: EngineInput): Promise<PoseLandmarkerResult> {
    const config = this.config;
    if (!config || !this.modelBytes || this.rebuilds >= MAX_REBUILDS) throw err;
    this.rebuilds++;
    const delegate: Delegate = this.current === 'GPU' ? 'CPU' : this.current;
    console.warn(`[vision] detection failed on ${this.current} (${errorMessage(err)}); rebuilding on ${delegate}`);
    const created = await this.create(this.loaderUrl, config.useModuleLoader, this.modelBytes, delegate, config.maxPoses);
    this.landmarker?.close();
    this.landmarker = created;
    this.current = delegate;
    return created.detectForVideo(input.source, this.nextTimestamp(input.timestamp));
  }

  /** detectForVideo needs strictly increasing timestamps (ms). */
  private nextTimestamp(t: number): number {
    const ts = Math.max(this.lastTs + 1, Math.floor(Number.isFinite(t) ? t : 0));
    this.lastTs = ts;
    return ts;
  }
}

/** A skeleton of the pose model while the person detector does not run. */
function bySkeleton(landmarks: Landmark[]): Pick<FoundPerson, 'landmarks' | 'by' | 'readable'> & { box?: FoundPerson['box'] } {
  return { landmarks, by: 'skeleton', readable: true };
}

/** Pixels of the analysed picture -> parts of the full camera picture. */
function boxInFrame(b: FoundPerson['box'], { crop, width, height }: EngineInput): CropRect {
  return {
    x: crop.x + (b.x0 / width) * crop.w,
    y: crop.y + (b.y0 / height) * crop.h,
    w: ((b.x1 - b.x0) / width) * crop.w,
    h: ((b.y1 - b.y0) / height) * crop.h,
  };
}

async function downloadFinder(url: string): Promise<Uint8Array> {
  const state: DownloadState = { loaded: 0, total: EXPECTED_BYTES.finder, done: false };
  const bytes = concat(await download(url, 'person detector', EXPECTED_BYTES.finder, state, () => undefined, undefined));
  if (bytes.length < 1_000_000 || looksLikeMarkup(bytes)) throw new Error(`${url} is not the person detector`);
  return bytes;
}

function sameCrop(a: CropRect, b: CropRect): boolean {
  const eps = 1e-6;
  return Math.abs(a.x - b.x) < eps && Math.abs(a.y - b.y) < eps && Math.abs(a.w - b.w) < eps && Math.abs(a.h - b.h) < eps;
}

function safeRead(input: EngineInput, rect: PixelRect): ImageDataLike | null {
  try {
    return input.readPixels(rect);
  } catch (err) {
    console.warn(`[vision] could not read frame pixels: ${errorMessage(err)}`);
    return null;
  }
}
