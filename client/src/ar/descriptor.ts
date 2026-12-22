// Outfit colour descriptor (SPEC §5.3).
//
// Pure functions shared by the vision worker, the main-thread fallback and unit tests: no DOM access.
// A descriptor is two L1-normalised colour histograms (shirt, trousers) sampled on a grid spanned by
// the pose landmarks. Players are told apart by comparing descriptors with a weighted Hellinger distance.

import {
  DESCRIPTOR_ACHROMATIC_BINS,
  DESCRIPTOR_HUE_BINS,
  DESCRIPTOR_LENGTH,
  DESCRIPTOR_REGION_BINS,
  DESCRIPTOR_REGIONS,
  DESCRIPTOR_SAT_LEVELS,
} from '../../../shared/constants';
import type { Landmark } from '../types';
import { LM } from '../types';

/**
 * Minimal RGBA image (ImageData, or anything shaped like it). It may be a WINDOW of a larger frame: `data`,
 * `width` and `height` describe the window, which sits at (`x`, `y`) in a frame of `frameWidth` × `frameHeight`
 * px; landmarks are always relative to the whole frame. Without these fields the image is the whole frame.
 */
export interface ImageDataLike {
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
}

/** Integer pixel rectangle. */
export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Index of the first achromatic bin inside a region. */
const ACHROMATIC_OFFSET = DESCRIPTOR_HUE_BINS * DESCRIPTOR_SAT_LEVELS; // 24
/** Region offsets inside the descriptor. */
export const SHIRT_OFFSET = 0;
export const TROUSERS_OFFSET = DESCRIPTOR_REGION_BINS; // 28
/** Weights of the shirt / trousers regions in descriptorDistance. */
const REGION_WEIGHTS: readonly number[] = [0.65, 0.35];

const GRID = 9;
const MIN_REGION_SAMPLES = 12;
const SHOULDER_MIN_V = 0.5;
const JOINT_MIN_V = 0.3;
/** Shirt patch depth (0 = shoulder line, 1 = hips) of a fully visible torso. */
const SHIRT_T0 = 0.12;
const SHIRT_T1 = 0.6;
/**
 * When less of the torso than this is in the picture (the camera frames the face), the patch is spread over the
 * visible band below the shoulders instead (a "partial" view: collar, straps and an open jacket weigh more there).
 */
const SHIRT_FULL_DEPTH = 0.5;
const PARTIAL_T0 = 0.04;
const PARTIAL_MIN_DEPTH = 0.05;
const PARTIAL_S0 = 0.06;
/**
 * The pose model sometimes squeezes a whole body into a face. When the face is clearly visible, real shoulders are
 * at least this far below the nose (in shoulder widths) and this many ear distances wide.
 */
const FACE_MIN_V = 0.5;
const MIN_NOSE_HEIGHT = 0.4;
const MIN_SHOULDERS_PER_EARS = 2;
/** Estimated hip distance below the shoulders (in shoulder widths) when the hips are not visible. */
const HIP_ESTIMATE_FACTOR = 1.3;

const HUE_STEP = 360 / DESCRIPTOR_HUE_BINS; // 30°

interface P2 {
  x: number;
  y: number;
}

function vis(l: Landmark | undefined): number {
  if (!l) return 0;
  return Number.isFinite(l.v) ? l.v : 0;
}

function finitePoint(l: Landmark | undefined): boolean {
  return !!l && Number.isFinite(l.x) && Number.isFinite(l.y);
}

/** Converts averaged RGB (0..255) to HSV with h in [0,360), s and v in [0,1]. */
export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const v = max / 255;
  const s = max <= 0 ? 0 : d / max;
  let h = 0;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
    if (h >= 360) h -= 360;
  }
  return { h, s, v };
}

/**
 * Adds one colour sample to a region histogram (SPEC §5.3 binning).
 * `out` receives the weights at `offset + bin`.
 */
export function binColor(r: number, g: number, b: number, out: number[], offset: number): void {
  const { h, s, v } = rgbToHsv(r, g, b);
  if (v < 0.2) {
    out[offset + ACHROMATIC_OFFSET] += 1;
    return;
  }
  if (s < 0.22) {
    const a = v < 0.45 ? 1 : v < 0.75 ? 2 : 3;
    out[offset + ACHROMATIC_OFFSET + a] += 1;
    return;
  }
  const sl = s < 0.5 ? 0 : 1;
  // Soft assignment to the two nearest hue bin centres (30°·k + 15°), circular.
  const p = (h - HUE_STEP / 2) / HUE_STEP;
  const k0 = Math.floor(p);
  const f = p - k0;
  const b0 = ((k0 % DESCRIPTOR_HUE_BINS) + DESCRIPTOR_HUE_BINS) % DESCRIPTOR_HUE_BINS;
  const b1 = (b0 + 1) % DESCRIPTOR_HUE_BINS;
  const base = offset + sl * DESCRIPTOR_HUE_BINS;
  out[base + b0] += 1 - f;
  out[base + b1] += f;
}

/**
 * Samples a GRID×GRID bilinear patch spanned by the quad (a0, a1) at t=0 and (b0, b1) at t=1:
 * P(s,t) = lerp(lerp(a0,a1,s), lerp(b0,b1,s), t), for s in [s0,s1], t in [t0,t1] (pixel coordinates).
 * Each sample averages a 3×3 neighbourhood with spacing `step` px (0 = single pixel).
 * Returns the number of valid samples added to `out` at `offset`.
 */
function sampleRegion(
  img: ImageDataLike,
  a0: P2,
  a1: P2,
  b0: P2,
  b1: P2,
  s0: number,
  s1: number,
  t0: number,
  t1: number,
  step: number,
  out: number[],
  offset: number,
): number {
  const { width: ww, height: wh, data } = img;
  // Frame size (sample positions are frame pixels) and the window's origin in it.
  const W = img.frameWidth ?? ww;
  const H = img.frameHeight ?? wh;
  const ox = img.x ?? 0;
  const oy = img.y ?? 0;
  let count = 0;
  for (let j = 0; j < GRID; j++) {
    const t = t0 + ((t1 - t0) * j) / (GRID - 1);
    for (let i = 0; i < GRID; i++) {
      const s = s0 + ((s1 - s0) * i) / (GRID - 1);
      const topX = a0.x + (a1.x - a0.x) * s;
      const topY = a0.y + (a1.y - a0.y) * s;
      const botX = b0.x + (b1.x - b0.x) * s;
      const botY = b0.y + (b1.y - b0.y) * s;
      const px = topX + (botX - topX) * t;
      const py = topY + (botY - topY) * t;
      if (!(px >= 0 && px < W && py >= 0 && py < H)) continue; // outside the image (or NaN)
      const cx = Math.floor(px);
      const cy = Math.floor(py);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -step; dy <= step; dy += step || 1) {
        const y = cy + dy;
        const wy = y - oy;
        if (y < 0 || y >= H || wy < 0 || wy >= wh) continue;
        for (let dx = -step; dx <= step; dx += step || 1) {
          const x = cx + dx;
          const wx = x - ox;
          if (x < 0 || x >= W || wx < 0 || wx >= ww) continue;
          const idx = (wy * ww + wx) * 4;
          r += data[idx];
          g += data[idx + 1];
          b += data[idx + 2];
          n++;
        }
      }
      if (n === 0) continue;
      binColor(r / n, g / n, b / n, out, offset);
      count++;
    }
  }
  return count;
}

/** Neighbourhood spacing for a patch: 3×3 samples spread over up to 5 px, shrinking to 1 px for tiny people. */
/** Largest neighbourhood spacing neighbourhoodStep() returns. */
const MAX_STEP = 2;

function neighbourhoodStep(patchW: number, patchH: number): number {
  const cell = Math.min(patchW, patchH) / (GRID - 1);
  if (cell >= 6) return MAX_STEP;
  if (cell >= 3) return 1;
  return 0;
}

function regionSum(d: ArrayLike<number>, offset: number): number {
  let s = 0;
  for (let i = 0; i < DESCRIPTOR_REGION_BINS; i++) {
    const v = d[offset + i];
    if (v > 0 && Number.isFinite(v)) s += v;
  }
  return s;
}

/** L1-normalises one region in place (all zeros when it has no mass). */
function normalizeRegion(d: number[], offset: number): void {
  const s = regionSum(d, offset);
  for (let i = 0; i < DESCRIPTOR_REGION_BINS; i++) {
    const v = d[offset + i];
    d[offset + i] = s > 0 && v > 0 && Number.isFinite(v) ? v / s : 0;
  }
}

function zeroRegion(d: number[], offset: number): void {
  for (let i = 0; i < DESCRIPTOR_REGION_BINS; i++) d[offset + i] = 0;
}

/** Pixel-space geometry of the regions a descriptor samples (shared by computeDescriptor and its bounds). */
interface DescriptorQuads {
  LS: P2;
  RS: P2;
  LH: P2;
  RH: P2;
  sw: number;
  /** Knees, when the trousers region can be sampled. */
  knees: { LK: P2; RK: P2 } | null;
}

function bodyInsideFace(landmarks: readonly Landmark[], LS: P2, RS: P2, sw: number, W: number, H: number): boolean {
  const nose = landmarks[LM.NOSE];
  const le = landmarks[LM.LEFT_EAR];
  const re = landmarks[LM.RIGHT_EAR];
  if (vis(nose) < FACE_MIN_V || vis(le) < FACE_MIN_V || vis(re) < FACE_MIN_V) return false;
  const noseHeight = Math.hypot((LS.x + RS.x) / 2 - nose.x * W, (LS.y + RS.y) / 2 - nose.y * H);
  const ears = Math.hypot((le.x - re.x) * W, (le.y - re.y) * H);
  return noseHeight < MIN_NOSE_HEIGHT * sw || sw < MIN_SHOULDERS_PER_EARS * ears;
}

function descriptorQuads(landmarks: readonly Landmark[], W: number, H: number): DescriptorQuads | null {
  const ls = landmarks[LM.LEFT_SHOULDER];
  const rs = landmarks[LM.RIGHT_SHOULDER];
  if (!finitePoint(ls) || !finitePoint(rs) || vis(ls) < SHOULDER_MIN_V || vis(rs) < SHOULDER_MIN_V) return null;
  const LS: P2 = { x: ls.x * W, y: ls.y * H };
  const RS: P2 = { x: rs.x * W, y: rs.y * H };
  const sw = Math.hypot(RS.x - LS.x, RS.y - LS.y);
  if (!(sw >= 1) || bodyInsideFace(landmarks, LS, RS, sw, W, H)) return null;

  const lh = landmarks[LM.LEFT_HIP];
  const rh = landmarks[LM.RIGHT_HIP];
  let LH: P2;
  let RH: P2;
  if (finitePoint(lh) && finitePoint(rh) && vis(lh) >= JOINT_MIN_V && vis(rh) >= JOINT_MIN_V) {
    LH = { x: lh.x * W, y: lh.y * H };
    RH = { x: rh.x * W, y: rh.y * H };
  } else {
    // Hips unreliable: estimate them below the shoulders, perpendicular to the shoulder line and
    // pointing away from the nose (falls back to image-down when the nose is unusable).
    const ux = (RS.x - LS.x) / sw;
    const uy = (RS.y - LS.y) / sw;
    let dx = -uy;
    let dy = ux;
    const nose = landmarks[LM.NOSE];
    const mx = (LS.x + RS.x) / 2;
    const my = (LS.y + RS.y) / 2;
    let dot = 0;
    if (finitePoint(nose) && vis(nose) >= JOINT_MIN_V) dot = (mx - nose.x * W) * dx + (my - nose.y * H) * dy;
    if (Math.abs(dot) < 1e-6) dot = dy; // no nose: prefer the direction pointing down the image
    if (dot < 0) {
      dx = -dx;
      dy = -dy;
    }
    const off = HIP_ESTIMATE_FACTOR * sw;
    LH = { x: LS.x + dx * off, y: LS.y + dy * off };
    RH = { x: RS.x + dx * off, y: RS.y + dy * off };
  }
  const lk = landmarks[LM.LEFT_KNEE];
  const rk = landmarks[LM.RIGHT_KNEE];
  const knees =
    finitePoint(lk) && finitePoint(rk) && vis(lk) >= JOINT_MIN_V && vis(rk) >= JOINT_MIN_V
      ? { LK: { x: lk.x * W, y: lk.y * H }, RK: { x: rk.x * W, y: rk.y * H } }
      : null;
  return { LS, RS, LH, RH, sw, knees };
}

/** How far down the torso (0 = shoulders, up to SHIRT_T1) its centre line stays inside the picture. */
function visibleTorsoDepth(q: DescriptorQuads, W: number, H: number): number {
  const x0 = (q.LS.x + q.RS.x) / 2;
  const y0 = (q.LS.y + q.RS.y) / 2;
  const dx = (q.LH.x + q.RH.x) / 2 - x0;
  const dy = (q.LH.y + q.RH.y) / 2 - y0;
  if (!(x0 >= 0 && x0 < W && y0 >= 0 && y0 < H)) return 0;
  let t = SHIRT_T1;
  if (dx > 0) t = Math.min(t, (W - 1 - x0) / dx);
  else if (dx < 0) t = Math.min(t, -x0 / dx);
  if (dy > 0) t = Math.min(t, (H - 1 - y0) / dy);
  else if (dy < 0) t = Math.min(t, -y0 / dy);
  return Math.max(0, t);
}

/**
 * True when computeDescriptor can only sample part of the shirt because the torso is cut off (the camera frames the
 * face). Such a descriptor can recognise a player but must not be saved as a scan or overrule a full view.
 */
export function isPartialView(landmarks: readonly Landmark[], W: number, H: number): boolean {
  const q = descriptorQuads(landmarks, W, H);
  return q !== null && visibleTorsoDepth(q, W, H) < SHIRT_FULL_DEPTH;
}

/**
 * The pixel rectangle (clamped to the W×H frame) that holds every pixel computeDescriptor may read for this
 * pose, or null when no descriptor is possible. Lets the caller read back only that part of the frame
 * (a full-frame getImageData allocates ~1 MB per frame).
 */
export function descriptorSampleBounds(landmarks: readonly Landmark[], W: number, H: number): PixelRect | null {
  if (!(W > 0) || !(H > 0)) return null;
  const q = descriptorQuads(landmarks, W, H);
  if (!q) return null;
  const pts = q.knees ? [q.LS, q.RS, q.LH, q.RH, q.knees.LK, q.knees.RK] : [q.LS, q.RS, q.LH, q.RH];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  // Every sample lies inside the quads' bounding box; its 3×3 neighbourhood reaches at most MAX_STEP px further.
  const pad = MAX_STEP + 1;
  const left = Math.max(0, Math.floor(x0) - pad);
  const top = Math.max(0, Math.floor(y0) - pad);
  const right = Math.min(W, Math.ceil(x1) + pad + 1);
  const bottom = Math.min(H, Math.ceil(y1) + pad + 1);
  if (!(right > left && bottom > top)) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Smallest rectangle containing both (either may be null). */
export function unionRect(a: PixelRect | null, b: PixelRect | null): PixelRect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/**
 * Computes the outfit descriptor of one person.
 * `landmarks` are normalized to the frame `img` belongs to (pixel = x·frameWidth, y·frameHeight; see
 * ImageDataLike — `img` may be a window of that frame, e.g. from descriptorSampleBounds).
 * Returns null when the shoulders are unreliable (v < 0.5) or the shirt region has too few pixels.
 */
export function computeDescriptor(img: ImageDataLike, landmarks: readonly Landmark[]): number[] | null {
  if (!img || !(img.width > 0) || !(img.height > 0) || img.data.length < img.width * img.height * 4) return null;
  const W = img.frameWidth ?? img.width;
  const H = img.frameHeight ?? img.height;
  if (!(W > 0) || !(H > 0)) return null;
  const q = descriptorQuads(landmarks, W, H);
  if (!q) return null;
  const { LS, RS, LH, RH, sw } = q;

  const out = new Array<number>(DESCRIPTOR_LENGTH).fill(0);
  const torsoLen = Math.hypot((LH.x + RH.x) / 2 - (LS.x + RS.x) / 2, (LH.y + RH.y) / 2 - (LS.y + RS.y) / 2);
  const shirtStep = neighbourhoodStep(sw * 0.6, torsoLen * 0.48);
  const depth = visibleTorsoDepth(q, W, H);
  let n0: number;
  if (depth >= SHIRT_FULL_DEPTH) {
    n0 = sampleRegion(img, LS, RS, LH, RH, 0.2, 0.8, SHIRT_T0, SHIRT_T1, shirtStep, out, SHIRT_OFFSET);
  } else if (depth >= PARTIAL_MIN_DEPTH) {
    const step = neighbourhoodStep(sw * (1 - 2 * PARTIAL_S0), torsoLen * (depth - PARTIAL_T0));
    n0 = sampleRegion(img, LS, RS, LH, RH, PARTIAL_S0, 1 - PARTIAL_S0, PARTIAL_T0, depth, step, out, SHIRT_OFFSET);
  } else return null;
  if (n0 < MIN_REGION_SAMPLES) return null;
  normalizeRegion(out, SHIRT_OFFSET);

  if (q.knees) {
    const { LK, RK } = q.knees;
    const hipW = Math.hypot(RH.x - LH.x, RH.y - LH.y);
    const thighLen = Math.hypot((LK.x + RK.x) / 2 - (LH.x + RH.x) / 2, (LK.y + RK.y) / 2 - (LH.y + RH.y) / 2);
    const legStep = neighbourhoodStep(hipW * 0.7, thighLen * 0.45);
    const n1 = sampleRegion(img, LH, RH, LK, RK, 0.15, 0.85, 0.15, 0.6, legStep, out, TROUSERS_OFFSET);
    if (n1 < MIN_REGION_SAMPLES) zeroRegion(out, TROUSERS_OFFSET);
    else normalizeRegion(out, TROUSERS_OFFSET);
  }
  return out;
}

export function isDescriptor(d: unknown): d is number[] {
  if (!Array.isArray(d) || d.length !== DESCRIPTOR_LENGTH) return false;
  for (let i = 0; i < d.length; i++) {
    const v: unknown = d[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return false;
  }
  return true;
}

/**
 * Outfit distance in [0,1]: weighted root mean square of the regions' Hellinger distances, so a clearly different
 * shirt cannot be averaged away by similar trousers. Trousers missing in either descriptor are skipped; null
 * without a shirt in both.
 */
export function descriptorDistance(
  a: readonly number[] | null | undefined,
  b: readonly number[] | null | undefined,
): number | null {
  if (!a || !b || a.length !== DESCRIPTOR_LENGTH || b.length !== DESCRIPTOR_LENGTH) return null;
  let num = 0;
  let wsum = 0;
  for (let r = 0; r < DESCRIPTOR_REGIONS; r++) {
    const off = r * DESCRIPTOR_REGION_BINS;
    const sa = regionSum(a, off);
    const sb = regionSum(b, off);
    if (!(sa > 1e-9) || !(sb > 1e-9)) {
      if (off === SHIRT_OFFSET) return null;
      continue;
    }
    let bc = 0;
    for (let i = 0; i < DESCRIPTOR_REGION_BINS; i++) {
      const va = a[off + i];
      const vb = b[off + i];
      if (va > 0 && vb > 0 && Number.isFinite(va) && Number.isFinite(vb)) bc += Math.sqrt((va / sa) * (vb / sb));
    }
    const w = REGION_WEIGHTS[r] ?? 0;
    // Hellinger distance squared = 1 − Bhattacharyya coefficient.
    num += w * Math.max(0, 1 - bc);
    wsum += w;
  }
  if (wsum <= 0) return null;
  return Math.min(1, Math.sqrt(num / wsum));
}

/** Mean per bin, then per-region renormalisation. Null when nothing usable was given. */
export function averageDescriptors(list: ReadonlyArray<readonly number[] | null | undefined>): number[] | null {
  const acc = new Array<number>(DESCRIPTOR_LENGTH).fill(0);
  let n = 0;
  for (const d of list) {
    if (!d || d.length !== DESCRIPTOR_LENGTH) continue;
    for (let i = 0; i < DESCRIPTOR_LENGTH; i++) {
      const v = d[i];
      if (v > 0 && Number.isFinite(v)) acc[i] += v;
    }
    n++;
  }
  if (n === 0) return null;
  let any = false;
  for (let r = 0; r < DESCRIPTOR_REGIONS; r++) {
    const off = r * DESCRIPTOR_REGION_BINS;
    normalizeRegion(acc, off);
    if (regionSum(acc, off) > 0) any = true;
  }
  return any ? acc : null;
}

/**
 * Running blend used by the tracker: per region `(1-w)·old + w·new`, renormalised. A region that is empty
 * in one input takes the other input's region. Returns a new array.
 */
export function blendDescriptors(old: readonly number[] | null, next: readonly number[] | null, w: number): number[] | null {
  if (!next || next.length !== DESCRIPTOR_LENGTH) return old ? old.slice() : null;
  if (!old || old.length !== DESCRIPTOR_LENGTH) return next.slice();
  const out = new Array<number>(DESCRIPTOR_LENGTH).fill(0);
  for (let r = 0; r < DESCRIPTOR_REGIONS; r++) {
    const off = r * DESCRIPTOR_REGION_BINS;
    const so = regionSum(old, off);
    const sn = regionSum(next, off);
    for (let i = 0; i < DESCRIPTOR_REGION_BINS; i++) {
      const vo = so > 0 ? Math.max(0, old[off + i] || 0) / so : 0;
      const vn = sn > 0 ? Math.max(0, next[off + i] || 0) / sn : 0;
      if (so > 0 && sn > 0) out[off + i] = (1 - w) * vo + w * vn;
      else out[off + i] = so > 0 ? vo : vn;
    }
    normalizeRegion(out, off);
  }
  return out;
}

function hsvToHex(h: number, s: number, v: number): string {
  const c = v * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  const hex = (n: number): string =>
    Math.round(Math.min(1, Math.max(0, n + m)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

const ACHROMATIC_SWATCHES: readonly string[] = ['#141414', '#555555', '#9a9a9a', '#e6e6e6'];
/** Swatch for descriptors without a usable shirt region. */
const UNKNOWN_SWATCH = '#808080';

/** Dominant shirt colour of a descriptor as #RRGGBB (for lobby / calibration UI). */
export function descriptorSwatch(desc: readonly number[] | null | undefined): string {
  if (!desc || desc.length !== DESCRIPTOR_LENGTH) return UNKNOWN_SWATCH;
  const total = regionSum(desc, SHIRT_OFFSET);
  if (!(total > 0)) return UNKNOWN_SWATCH;
  const bin = (i: number): number => {
    const v = desc[SHIRT_OFFSET + i];
    return v > 0 && Number.isFinite(v) ? v / total : 0;
  };
  let chroma = 0;
  for (let i = 0; i < ACHROMATIC_OFFSET; i++) chroma += bin(i);
  if (chroma > 0.35) {
    // Heaviest pair of adjacent hue bins (soft assignment splits a hue between neighbours), both
    // saturation levels summed; the hue is the mass-weighted position between the two bin centres.
    const hueMass = (k: number): number => bin(k) + bin(DESCRIPTOR_HUE_BINS + k);
    let bestK = 0;
    let bestMass = -1;
    for (let k = 0; k < DESCRIPTOR_HUE_BINS; k++) {
      const m = hueMass(k) + hueMass((k + 1) % DESCRIPTOR_HUE_BINS);
      if (m > bestMass) {
        bestMass = m;
        bestK = k;
      }
    }
    const k1 = (bestK + 1) % DESCRIPTOR_HUE_BINS;
    const m0 = hueMass(bestK);
    const m1 = hueMass(k1);
    const hue = HUE_STEP * bestK + HUE_STEP / 2 + (m0 + m1 > 0 ? (HUE_STEP * m1) / (m0 + m1) : 0);
    const low = bin(bestK) + bin(k1);
    const high = bin(DESCRIPTOR_HUE_BINS + bestK) + bin(DESCRIPTOR_HUE_BINS + k1);
    return hsvToHex(hue, high >= low ? 0.8 : 0.45, 0.85);
  }
  let best = 0;
  for (let a = 1; a < DESCRIPTOR_ACHROMATIC_BINS; a++) {
    if (bin(ACHROMATIC_OFFSET + a) > bin(ACHROMATIC_OFFSET + best)) best = a;
  }
  return ACHROMATIC_SWATCHES[best] ?? UNKNOWN_SWATCH;
}
