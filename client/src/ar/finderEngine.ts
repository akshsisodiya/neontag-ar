// The person detector of the web app (SPEC §5.2): MediaPipe's ObjectDetector and a second PoseLandmarker for the closer look, driven by
// personFinder.ts. Everything here is extra: whatever goes wrong switches it off, and the skeletons of the pose model go on alone.

import { ObjectDetector, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { CropRect, FinderStats, Landmark } from '../types';
import { NUM_LANDMARKS } from '../types';
import { toLandmark } from './frameMath';
import { FinderPace, MIN_SCORE, PersonFinder, type FoundPerson, type ScoredBox } from './personFinder';
import { errorMessage, type Delegate } from './visionProtocol';

/** ImageBitmap (worker) or canvas (main thread): WebGL and a 2D canvas take both. */
export type PictureSource = ImageBitmap | HTMLCanvasElement | OffscreenCanvas;
export interface WasmFiles {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
}
/** Creates a MediaPipe task from the runtime that the pose engine has downloaded. */
export type CreateTask = <T>(make: (files: WasmFiles) => Promise<T>) => Promise<T>;

/** Input sizes of the two models: a tile or a crop is scaled down only once. */
const TILE_SIZE = 320;
const CROP_SIZE = 256;
const MAX_BOXES = 25;

interface Canvas {
  el: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

function createCanvas(size: number): Canvas {
  const el = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : document.createElement('canvas');
  el.width = size;
  el.height = size;
  const ctx = el.getContext('2d', { alpha: false }) as Canvas['ctx'] | null;
  if (!ctx) throw new Error('2D canvas unavailable');
  return { el, ctx };
}

export class FinderEngine {
  /** Milliseconds of the last picture spent here. */
  lastMs = 0;
  private detector: ObjectDetector | null = null;
  private closeLook: PoseLandmarker | null = null;
  private tile: Canvas | null = null;
  private crop: Canvas | null = null;
  private readonly finder = new PersonFinder();
  private readonly pace = new FinderPace();
  private readonly boxes: ScoredBox[] = [];
  /** What the picture before showed, in the camera picture and in pixels. */
  private view = { x: 0, y: 0, w: 1, h: 1, W: 0, H: 0 };
  private readonly times: FinderStats = { every: 0, poseMs: 0, detectorMs: 0, cropMs: 0 };

  get ready(): boolean {
    return this.detector !== null && this.closeLook !== null;
  }

  get stats(): FinderStats | null {
    return this.ready ? { ...this.times } : null;
  }

  /** On the CPU always: the model is made of whole numbers, which GPUs only emulate, and the GPU is busy with the pose model and the game. */
  async createDetector(create: CreateTask, model: Uint8Array): Promise<void> {
    this.tile = createCanvas(TILE_SIZE);
    this.detector = await create((files) =>
      ObjectDetector.createFromOptions(files, {
        baseOptions: { modelAssetBuffer: model, delegate: 'CPU' },
        runningMode: 'IMAGE',
        scoreThreshold: MIN_SCORE,
        maxResults: MAX_BOXES,
        categoryAllowlist: ['person'],
      }),
    );
    // Shows a detector that does not work, and the first run is a slow one.
    this.detector.detect(this.tile.el);
  }

  /** The pose model once more, for single pictures. `delegate`: what works for the pose model itself. */
  async createCloseLook(create: CreateTask, model: Uint8Array, delegate: Delegate): Promise<void> {
    this.crop = createCanvas(CROP_SIZE);
    this.closeLook = await create((files) =>
      PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'IMAGE',
        numPoses: 2,
        minPoseDetectionConfidence: 0.2,
        minPosePresenceConfidence: 0.2,
        outputSegmentationMasks: false,
      }),
    );
    this.closeLook.detect(this.crop.el).close();
  }

  /** Another scene. */
  forget(): void {
    this.finder.reset();
  }

  /**
   * Everybody in this picture; `skeletons` is what the pose model found in it (0..1 of the picture), in `poseMs`. Null: switched off now, use the
   * skeletons as they are.
   */
  run(source: PictureSource, W: number, H: number, view: CropRect, skeletons: Landmark[][], poseMs: number): FoundPerson[] | null {
    this.lastMs = 0;
    const { finder, pace, times } = this;
    if (!this.ready) return null;
    const t0 = performance.now();
    const runs = pace.next(t0);
    times.every = pace.every;
    times.poseMs = smooth(times.poseMs, poseMs);
    if (pace.every === 0) {
      finder.reset();
      pace.add(t0, poseMs, 0, 0, 0);
      return null;
    }
    try {
      this.follow(view, W, H);
      finder.begin(W, H);
      this.boxes.length = 0;
      let tiles = 0;
      if (runs) {
        const which = finder.nextTiles();
        for (let i = 0; i < 2; i++) {
          if (!(which & (1 << i))) continue;
          this.search(source, W, H, i);
          tiles++;
        }
      }
      const t1 = performance.now();
      finder.look(this.boxes, skeletons);
      const cropped = this.lookCloser(source, W, H);
      const people = finder.finish();
      const t2 = performance.now();
      if (tiles > 0) times.detectorMs = smooth(times.detectorMs, (t1 - t0) / tiles);
      if (cropped) times.cropMs = smooth(times.cropMs, t2 - t1);
      this.lastMs = t2 - t0;
      pace.add(t2, poseMs, t1 - t0, tiles, t2 - t1);
      return people;
    } catch (err) {
      console.warn(`[vision] going on without the person detector: ${errorMessage(err)}`);
      this.close();
      return null;
    }
  }

  close(): void {
    for (const task of [this.detector, this.closeLook]) {
      try {
        task?.close();
      } catch {
        // It is broken already.
      }
    }
    this.detector = null;
    this.closeLook = null;
    this.lastMs = 0;
  }

  /** Zoom changes what the picture shows: the people known so far move with it. */
  private follow(view: CropRect, W: number, H: number): void {
    const v = this.view;
    if (v.W === W && v.H === H && v.x === view.x && v.y === view.y && v.w === view.w && v.h === view.h) return;
    if (v.W > 0) {
      const ax = (v.w / v.W / view.w) * W;
      const ay = (v.h / v.H / view.h) * H;
      this.finder.move(ax, ((v.x - view.x) / view.w) * W, ay, ((v.y - view.y) / view.h) * H);
    }
    this.view = { x: view.x, y: view.y, w: view.w, h: view.h, W, H };
  }

  private search(source: PictureSource, W: number, H: number, i: number): void {
    const { tile, detector, boxes } = this;
    if (!tile || !detector) return;
    const t = this.finder.tile(i);
    const w = t.x1 - t.x0;
    const h = t.y1 - t.y0;
    tile.ctx.drawImage(source, t.x0, t.y0, w, h, 0, 0, TILE_SIZE, TILE_SIZE);
    for (const d of detector.detect(tile.el).detections) {
      const b = d.boundingBox;
      if (!b) continue;
      const x0 = t.x0 + (b.originX / TILE_SIZE) * w;
      const y0 = t.y0 + (b.originY / TILE_SIZE) * h;
      boxes.push({
        x0: Math.max(0, x0),
        y0: Math.max(0, y0),
        x1: Math.min(W, x0 + (b.width / TILE_SIZE) * w),
        y1: Math.min(H, y0 + (b.height / TILE_SIZE) * h),
        score: d.categories[0]?.score ?? 0,
        tile: i,
      });
    }
  }

  private lookCloser(source: PictureSource, W: number, H: number): boolean {
    const { crop, closeLook, finder } = this;
    const at = finder.nextCrop();
    if (!at || !crop || !closeLook) return false;
    // Black where the square reaches over the edge.
    const scale = CROP_SIZE / at.size;
    crop.ctx.fillStyle = '#000';
    crop.ctx.fillRect(0, 0, CROP_SIZE, CROP_SIZE);
    crop.ctx.drawImage(source, 0, 0, W, H, -at.x * scale, -at.y * scale, W * scale, H * scale);
    const result = closeLook.detect(crop.el);
    try {
      finder.takeCrop(result.landmarks.filter((l) => l.length >= NUM_LANDMARKS).map(toLandmarks));
    } finally {
      result.close();
    }
    return true;
  }
}

function toLandmarks(raw: readonly NormalizedLandmark[]): Landmark[] {
  const out: Landmark[] = [];
  for (let i = 0; i < NUM_LANDMARKS; i++) out.push(toLandmark(raw[i]));
  return out;
}

function smooth(old: number, next: number): number {
  return old > 0 ? old + 0.2 * (next - old) : next;
}
