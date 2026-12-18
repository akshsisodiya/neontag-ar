// Pure helpers of the vision pipeline: crop validation, detector input geometry, crop → full-frame landmark
// mapping and rolling statistics. No DOM access (unit-tested in node).

import type { CropRect, Landmark, VisionStats } from '../types';

/** Smallest accepted crop side (normalized). */
export const MIN_CROP_SIZE = 0.05;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Validates a crop rectangle: clamps it to [0,1]², enforces a minimum size (grown around its centre) and
 * returns a frozen copy. Non-finite input yields the full frame.
 */
export function normalizeCrop(crop: CropRect | null | undefined): Readonly<CropRect> {
  if (!crop || ![crop.x, crop.y, crop.w, crop.h].every(Number.isFinite)) return Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
  const axis = (start: number, size: number): [number, number] => {
    let a = clamp01(Math.min(start, start + size));
    let b = clamp01(Math.max(start, start + size));
    if (b - a < MIN_CROP_SIZE) {
      const c = Math.min(1 - MIN_CROP_SIZE / 2, Math.max(MIN_CROP_SIZE / 2, (a + b) / 2));
      a = c - MIN_CROP_SIZE / 2;
      b = c + MIN_CROP_SIZE / 2;
    }
    return [a, b];
  };
  const [x0, x1] = axis(crop.x, crop.w);
  const [y0, y1] = axis(crop.y, crop.h);
  return Object.freeze({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}

/** True when the crop covers the whole frame. */
export function isFullFrame(crop: CropRect): boolean {
  return crop.x <= 1e-6 && crop.y <= 1e-6 && crop.w >= 1 - 1e-6 && crop.h >= 1 - 1e-6;
}

export interface CropGeometry {
  /** Source rectangle in video pixels. */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** Detector input size (px): the crop scaled down so its longest side is ≤ maxSize (never upscaled). */
  dw: number;
  dh: number;
}

/** Where to read the crop from the video and how large the detector input is. */
export function cropGeometry(crop: CropRect, videoW: number, videoH: number, maxSize: number): CropGeometry {
  const sx = crop.x * videoW;
  const sy = crop.y * videoH;
  const sw = Math.max(1, crop.w * videoW);
  const sh = Math.max(1, crop.h * videoH);
  const limit = maxSize > 0 && Number.isFinite(maxSize) ? maxSize : 640;
  const scale = Math.min(1, limit / Math.max(sw, sh));
  return { sx, sy, sw, sh, dw: Math.max(1, Math.round(sw * scale)), dh: Math.max(1, Math.round(sh * scale)) };
}

/** A landmark as MediaPipe returns it. */
export interface RawLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
  presence?: number;
}

/** v = min(visibility, presence), a missing / non-finite score counts as 1; clamped to [0,1]. */
export function toLandmark(raw: RawLandmark): Landmark {
  const vis = typeof raw.visibility === 'number' && Number.isFinite(raw.visibility) ? raw.visibility : 1;
  const pres = typeof raw.presence === 'number' && Number.isFinite(raw.presence) ? raw.presence : 1;
  return { x: raw.x, y: raw.y, z: Number.isFinite(raw.z) ? raw.z : 0, v: clamp01(Math.min(vis, pres)) };
}

/**
 * Maps landmarks normalized to the analysed crop into full-frame normalized coordinates, in place:
 * x = crop.x + x'·crop.w, y = crop.y + y'·crop.h. MediaPipe's z uses the same scale as x, so z' scales with crop.w.
 */
export function mapToFullFrame(lms: Landmark[], crop: CropRect): void {
  if (isFullFrame(crop)) return;
  for (const l of lms) {
    l.x = crop.x + l.x * crop.w;
    l.y = crop.y + l.y * crop.h;
    l.z = l.z * crop.w;
  }
}

/** Rolling detection statistics: fps over a sliding window, EMAs of inference time and latency. */
export class RollingStats {
  private readonly times: Float64Array;
  private head = 0;
  private count = 0;
  private infer = 0;
  private latency = 0;
  private samples = 0;

  /**
   * @param windowMs fps is measured over deliveries in this window (0 when the newest is older than it).
   * @param alpha EMA weight of new inference / latency samples.
   */
  constructor(
    private readonly windowMs = 2000,
    private readonly alpha = 0.15,
    capacity = 64,
  ) {
    this.times = new Float64Array(capacity);
  }

  record(now: number, inferenceMs: number, latencyMs: number): void {
    this.times[this.head] = now;
    this.head = (this.head + 1) % this.times.length;
    this.count = Math.min(this.count + 1, this.times.length);
    if (Number.isFinite(inferenceMs) && Number.isFinite(latencyMs)) {
      if (this.samples === 0) {
        this.infer = inferenceMs;
        this.latency = latencyMs;
      } else {
        this.infer += this.alpha * (inferenceMs - this.infer);
        this.latency += this.alpha * (latencyMs - this.latency);
      }
      this.samples++;
    }
  }

  snapshot(now: number): VisionStats {
    return { fps: this.fps(now), inferenceMs: this.infer, latencyMs: this.latency };
  }

  fps(now: number): number {
    if (this.count < 2) return 0;
    const n = this.times.length;
    const newest = this.times[(this.head - 1 + n) % n];
    if (now - newest > this.windowMs) return 0;
    let oldest = newest;
    let used = 1;
    for (let k = 2; k <= this.count; k++) {
      const t = this.times[(this.head - k + n * 2) % n];
      if (newest - t > this.windowMs) break;
      oldest = t;
      used++;
    }
    if (used < 2 || newest <= oldest) return 0;
    return ((used - 1) * 1000) / (newest - oldest);
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
    this.infer = 0;
    this.latency = 0;
    this.samples = 0;
  }
}
