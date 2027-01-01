// New outfit description (SPEC §5.3, docs/design/recognition.md 3a): six body areas with up to three colours each, compared under 25 kinds
// of light. It tells multicolour clothes, open jackets and people seen from behind apart far better than the two histograms of descriptor.ts.
//
// 72 bytes: areas chest, belly, waist, arms, thighs, shins; per area 3 x (red, green, blue, share of 255). An area that was not seen is all
// zero. On the wire: "1:" + 96 base64 characters.
//
// mobile/modules/neontag-native/cpp/neontag_outfit.cpp is the twin of describeOutfit(): change both together (outfit.cases.json).
// Pure and without garbage per call, except for the results: everything else lives in scratch arrays.

import { OUTFIT_BYTES, OUTFIT_TEXT_PREFIX } from '../../../shared/constants';
import { isValidOutfit } from '../../../shared/rules';
import type { Landmark } from '../types';
import { LM } from '../types';
import type { ImageDataLike, PixelRect } from './descriptor';

export const OUTFIT_AREAS = ['chest', 'belly', 'waist', 'arms', 'thighs', 'shins'] as const;
export type OutfitArea = (typeof OUTFIT_AREAS)[number];

const AREAS = OUTFIT_AREAS.length;
const COLOURS = 3;
const AREA_BYTES = COLOURS * 4;
const SLOTS = AREAS * COLOURS;
const AREA_WEIGHT: readonly number[] = [0.17, 0.17, 0.16, 0.15, 0.2, 0.15];
/** Two outfits are compared when they share more than this weight of areas: one area alone says too little. */
const MIN_WEIGHT = 0.2;
/** k-means rounds. */
const ROUNDS = 5;
/** An area needs more cells than this. */
const MIN_CELLS = 1.5;
/** Pixels (of 9) that a cell needs inside the picture. */
const MIN_PIXELS = 5;
const SHOULDER_MIN_V = 0.5;
const JOINT_MIN_V = 0.3;
/** Shoulder line to hips, px. */
const MIN_TORSO = 6;
/** Width of a colour: about this far apart (Lab units) two colours stop being alike. */
const SIGMA = 16;

// ---- Colours ------------------------------------------------------------------------------------------------

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => Math.pow(i / 255, 2.2));
const curve = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** Result of lab(). */
let labL = 0;
let labA = 0;
let labB = 0;

function lab(r: number, g: number, b: number): void {
  const x = curve((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = curve(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = curve((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  labL = 116 * y - 16;
  labA = 500 * (x - y);
  labB = 200 * (y - z);
}

// ---- Cells: the samples of one area --------------------------------------------------------------------------

/** merge(): 40 pictures x 3 colours. */
const MAX_CELLS = 120;
const MAX_MERGED = MAX_CELLS / COLOURS;
/** red, green, blue, weight, L, A, B */
const CELL = 7;

class Area {
  n = 0;
  readonly v = new Float64Array(MAX_CELLS * CELL);

  add(r: number, g: number, b: number, w: number): void {
    if (this.n >= MAX_CELLS) return;
    lab(LINEAR[Math.floor(r + 0.5)], LINEAR[Math.floor(g + 0.5)], LINEAR[Math.floor(b + 0.5)]);
    const { v } = this;
    const o = this.n++ * CELL;
    v[o] = r;
    v[o + 1] = g;
    v[o + 2] = b;
    v[o + 3] = w;
    v[o + 4] = labL;
    v[o + 5] = labA;
    v[o + 6] = labB;
  }
}

const order = new Uint8Array(MAX_CELLS);
const cluster = new Uint8Array(MAX_CELLS);
const centre = new Float64Array(COLOURS * 3);
const sum = new Float64Array(COLOURS * 4);

/** Weighted k-means over the cells of one area, started from the dark, middle and light cells. False when there is too little of it. */
function sortColours(area: Area, out: Uint8Array, at: number, minimum: number): boolean {
  const { n, v } = area;
  for (let i = 0; i < AREA_BYTES; i++) out[at + i] = 0;
  let total = 0;
  for (let i = 0; i < n; i++) total += v[i * CELL + 3];
  if (total <= minimum) return false;
  // By brightness; equal ones stay in order.
  for (let i = 0; i < n; i++) {
    const L = v[i * CELL + 4];
    let j = i;
    while (j > 0 && v[order[j - 1] * CELL + 4] > L) {
      order[j] = order[j - 1];
      j--;
    }
    order[j] = i;
  }
  for (let k = 0; k < COLOURS; k++) {
    const o = order[Math.min(n - 1, Math.floor(((k + 0.5) / COLOURS) * n))] * CELL;
    for (let j = 0; j < 3; j++) centre[k * 3 + j] = v[o + 4 + j];
  }
  for (let round = 0; round < ROUNDS; round++) {
    sum.fill(0);
    for (let i = 0; i < n; i++) {
      const o = order[i] * CELL;
      let best = 0;
      let bestD = 1e18;
      for (let k = 0; k < COLOURS; k++) {
        const x = v[o + 4] - centre[k * 3];
        const y = v[o + 5] - centre[k * 3 + 1];
        const z = v[o + 6] - centre[k * 3 + 2];
        const d = x * x + y * y + z * z;
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      cluster[i] = best;
      const w = v[o + 3];
      for (let j = 0; j < 3; j++) sum[best * 4 + j] += w * v[o + 4 + j];
      sum[best * 4 + 3] += w;
    }
    for (let k = 0; k < COLOURS; k++) {
      const w = sum[k * 4 + 3];
      if (w > 0) for (let j = 0; j < 3; j++) centre[k * 3 + j] = sum[k * 4 + j] / w;
    }
  }
  sum.fill(0);
  for (let i = 0; i < n; i++) {
    const o = order[i] * CELL;
    const s = cluster[i] * 4;
    const w = v[o + 3];
    for (let j = 0; j < 3; j++) sum[s + j] += w * v[o + j];
    sum[s + 3] += w;
  }
  for (let k = 0; k < COLOURS; k++) {
    const w = sum[k * 4 + 3];
    if (!(w > 0)) continue;
    for (let j = 0; j < 3; j++) out[at + k * 4 + j] = Math.floor(sum[k * 4 + j] / w + 0.5);
    out[at + k * 4 + 3] = Math.floor((w / total) * 255 + 0.5);
  }
  return true;
}

// ---- From a picture ------------------------------------------------------------------------------------------

/** Averages 3 x 3 pixels spread over the cell at (cx, cy); a and b = steps to the next cells. */
function addCell(img: ImageDataLike, W: number, H: number, cx: number, cy: number, ax: number, ay: number, bx: number, by: number, out: Area): void {
  const { data, width } = img;
  const ox = img.x ?? 0;
  const oy = img.y ?? 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const x = cx + (ax * i + bx * j) / 3;
      const y = cy + (ay * i + by * j) / 3;
      if (!(x >= 0 && x < W && y >= 0 && y < H)) continue;
      const wx = Math.floor(x) - ox;
      const wy = Math.floor(y) - oy;
      if (wx < 0 || wx >= width || wy < 0 || wy >= img.height) continue;
      const p = (wy * width + wx) * 4;
      r += data[p];
      g += data[p + 1];
      b += data[p + 2];
      n++;
    }
  }
  if (n >= MIN_PIXELS) out.add(r / n, g / n, b / n, 1);
}

/** Rows x columns of cells along a limb from a to b, between t0 and t1 of its length. The first `from` rows are left out. */
function addLimb(img: ImageDataLike, W: number, H: number, a: Landmark, b: Landmark, half: number, rows: number, cols: number, t0: number, t1: number, from: number, out: Area): void {
  const ax = a.x * W;
  const ay = a.y * H;
  const dx = b.x * W - ax;
  const dy = b.y * H - ay;
  const l = Math.sqrt(dx * dx + dy * dy) + 1e-6;
  const nx = -dy / l;
  const ny = dx / l;
  const dt = (t1 - t0) / (rows - 1);
  const ds = (half * 1.2) / (cols - 1);
  for (let i = from; i < rows; i++) {
    const t = t0 + dt * i;
    for (let j = 0; j < cols; j++) {
      const s = (-1 + (2 * j) / (cols - 1)) * 0.6 * half;
      addCell(img, W, H, ax + dx * t + nx * s, ay + dy * t + ny * s, dx * dt, dy * dt, nx * ds, ny * ds, out);
    }
  }
}

const TORSO_CELLS = 12;
const TORSO_DT = 1.05 / 13;
const TORSO_DS = 1.2 / 11;

/** Result of measureTorso(), px: middle of the shoulders, axis to the hips, its length, widths at the shoulders and at the hips, hip width. */
const torso = { x: 0, y: 0, ax: 0, ay: 0, length: 0, top: 0, bottom: 0, hips: 0 };

/** False when the shoulders are uncertain or the person is too small. */
function measureTorso(lms: readonly Landmark[], W: number, H: number): boolean {
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  const lh = lms[LM.LEFT_HIP];
  const rh = lms[LM.RIGHT_HIP];
  if (!ls || !rs || !lh || !rh || !(ls.v >= SHOULDER_MIN_V && rs.v >= SHOULDER_MIN_V)) return false;
  const x = (ls.x * W + rs.x * W) / 2;
  const y = (ls.y * H + rs.y * H) / 2;
  const ax = (lh.x * W + rh.x * W) / 2 - x;
  const ay = (lh.y * H + rh.y * H) / 2 - y;
  const l = Math.sqrt(ax * ax + ay * ay);
  if (!(l >= MIN_TORSO && l < Infinity)) return false;
  const nx = -ay / l;
  const ny = ax / l;
  const shoulders = Math.abs((rs.x * W - ls.x * W) * nx + (rs.y * H - ls.y * H) * ny);
  const hips = Math.abs((rh.x * W - lh.x * W) * nx + (rh.y * H - lh.y * H) * ny);
  torso.x = x;
  torso.y = y;
  torso.ax = ax;
  torso.ay = ay;
  torso.length = l;
  torso.top = Math.max(shoulders * 1.05, 0.42 * l);
  torso.bottom = Math.max(hips * 1.55, 0.42 * l, 0.75 * torso.top);
  torso.hips = hips;
  return true;
}

const areas: readonly Area[] = Array.from({ length: AREAS }, () => new Area());

/**
 * Describes the clothes of one person. `landmarks` are relative to the whole frame of `img` (see ImageDataLike). Null when the shoulders
 * are uncertain, the person is too small or nothing could be read.
 */
export function describeOutfit(img: ImageDataLike, landmarks: readonly Landmark[]): Uint8Array | null {
  if (!img || !(img.width > 0) || !(img.height > 0) || img.data.length < img.width * img.height * 4) return null;
  const W = img.frameWidth ?? img.width;
  const H = img.frameHeight ?? img.height;
  if (!measureTorso(landmarks, W, H)) return null;
  const { x, y, ax, ay, length, top, bottom, hips } = torso;
  const nx = -ay / length;
  const ny = ax / length;
  for (const a of areas) a.n = 0;
  for (let j = 0; j < TORSO_CELLS; j++) {
    const t = TORSO_DT * j;
    const width = top * (1 - t) + bottom * t;
    for (let i = 0; i < TORSO_CELLS; i++) {
      const s = (-0.1 + TORSO_DS * i - 0.5) * width;
      addCell(img, W, H, x + ax * t + nx * s, y + ay * t + ny * s, ax * TORSO_DT, ay * TORSO_DT, nx * TORSO_DS * top, ny * TORSO_DS * top, areas[j >> 2]);
    }
  }
  const leg = Math.max(0.17 * length, 0.3 * hips);
  for (let side = 0; side < 2; side++) {
    const elbow = landmarks[LM.LEFT_ELBOW + side];
    const knee = landmarks[LM.LEFT_KNEE + side];
    const ankle = landmarks[LM.LEFT_ANKLE + side];
    addLimb(img, W, H, landmarks[LM.LEFT_SHOULDER + side], elbow, 0.13 * length, 5, 2, 0.1, 0.9, 0, areas[3]);
    addLimb(img, W, H, elbow, landmarks[LM.LEFT_WRIST + side], 0.11 * length, 4, 2, 0.1, 0.8, 0, areas[3]);
    if (!(knee.v >= JOINT_MIN_V)) continue;
    addLimb(img, W, H, landmarks[LM.LEFT_HIP + side], knee, leg, 7, 3, 0.12, 0.92, 1, areas[4]);
    if (ankle.v >= JOINT_MIN_V) addLimb(img, W, H, knee, ankle, leg * 0.75, 5, 3, 0.1, 0.85, 0, areas[5]);
  }
  const out = new Uint8Array(OUTFIT_BYTES);
  let read = false;
  for (let i = 0; i < AREAS; i++) if (sortColours(areas[i], out, i * AREA_BYTES, MIN_CELLS)) read = true;
  return read ? out : null;
}

const JOINTS: readonly number[] = [LM.LEFT_SHOULDER, LM.LEFT_ELBOW, LM.LEFT_WRIST, LM.LEFT_HIP, LM.LEFT_KNEE, LM.LEFT_ANKLE];

/** The part of the W x H frame that describeOutfit() reads, or null when it gives no description (like descriptorSampleBounds). */
export function outfitSampleBounds(landmarks: readonly Landmark[], W: number, H: number): PixelRect | null {
  if (!(W > 0) || !(H > 0) || !measureTorso(landmarks, W, H)) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const first of JOINTS) {
    for (let i = first; i <= first + 1; i++) {
      const p = landmarks[i];
      // Legs that are not read.
      if (i >= LM.LEFT_KNEE && !(p.v >= JOINT_MIN_V)) continue;
      const x = p.x * W;
      const y = p.y * H;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  // Cells lie up to .6 of the torso's width (and .04 more) beside its axis, and up to half a limb's width beside a limb.
  const pad = Math.max(0.65 * Math.max(torso.top, torso.bottom), 0.17 * torso.length, 0.3 * torso.hips) + 2;
  const left = Math.max(0, Math.floor(x0 - pad));
  const upper = Math.max(0, Math.floor(y0 - pad));
  const right = Math.min(W, Math.ceil(x1 + pad));
  const lower = Math.min(H, Math.ceil(y1 + pad));
  return right > left && lower > upper ? { x: left, y: upper, w: right - left, h: lower - upper } : null;
}

/** Places on each side of the grid of pictureLight(), and how many of them may be brighter than the result. */
const LIGHT_GRID = 16;
const LIGHT_BRIGHTER = 51;
const lumas = new Uint16Array(256);

/**
 * How much light there is at a person, 0..1: the brightness that a fifth of the part of the picture with them reaches. The background
 * counts too, so black clothes alone do not make it dark. Null like outfitSampleBounds().
 */
export function pictureLight(img: ImageDataLike, landmarks: readonly Landmark[]): number | null {
  const r = outfitSampleBounds(landmarks, img.frameWidth ?? img.width, img.frameHeight ?? img.height);
  if (!r) return null;
  lumas.fill(0);
  for (let j = 0; j < LIGHT_GRID; j++) {
    const y = r.y + Math.floor(((2 * j + 1) * r.h) / (2 * LIGHT_GRID)) - (img.y ?? 0);
    for (let i = 0; i < LIGHT_GRID; i++) {
      const x = r.x + Math.floor(((2 * i + 1) * r.w) / (2 * LIGHT_GRID)) - (img.x ?? 0);
      const p = (y * img.width + x) * 4;
      const luma = (54 * img.data[p] + 183 * img.data[p + 1] + 19 * img.data[p + 2]) >> 8;
      lumas[luma]++;
    }
  }
  let v = 255;
  for (let brighter = lumas[v]; brighter <= LIGHT_BRIGHTER && v > 0; brighter += lumas[v]) v--;
  return v / 255;
}

// ---- Joining -------------------------------------------------------------------------------------------------

function addColours(d: Uint8Array, area: number, weight: number, out: Area): void {
  for (let p = area * AREA_BYTES; p < (area + 1) * AREA_BYTES; p += 4) if (d[p + 3] > 0) out.add(d[p], d[p + 1], d[p + 2], (d[p + 3] / 255) * weight);
}

/** One description from several pictures of a person (at most 40): all their colours, sorted into three again. Null without any. */
export function mergeOutfits(list: readonly Uint8Array[]): Uint8Array | null {
  const out = new Uint8Array(OUTFIT_BYTES);
  const area = areas[0];
  let read = false;
  for (let i = 0; i < AREAS; i++) {
    area.n = 0;
    for (let k = 0; k < list.length && k < MAX_MERGED; k++) addColours(list[k], i, 1, area);
    if (sortColours(area, out, i * AREA_BYTES, 0)) read = true;
  }
  return read ? out : null;
}

/** Running average: changes `into` to (1 - w) of itself and w of `next`. An area that only one of them has is taken from there. */
export function blendOutfit(into: Uint8Array, next: Uint8Array, w: number): void {
  const area = areas[0];
  for (let i = 0; i < AREAS; i++) {
    area.n = 0;
    addColours(into, i, 1 - w, area);
    addColours(next, i, w, area);
    sortColours(area, into, i * AREA_BYTES, 0);
  }
}

// ---- Comparing -----------------------------------------------------------------------------------------------

/** Exposure up to one stop up and down, warm to cold light; unlikely lights cost a little. The most likely first. */
const LIGHTS = Array.from({ length: 25 }, (_, i) => {
  const e = (Math.floor(i / 5) - 2) * 0.5;
  const t = ((i % 5) - 2) * 0.15;
  const k = Math.pow(2, e);
  return { r: k * Math.exp(t), g: k, b: k * Math.exp(-t), cost: 0.02 * e * e + 0.003 * (t / 0.1) * (t / 0.1) };
}).sort((a, b) => a.cost - b.cost);

/** A description as numbers for comparing, as it looks in one light. Can be filled again and again. */
class Prepared {
  /** Per colour: brightness, and hue with a saturation that does not change with the exposure and levels off. */
  readonly f = new Float64Array(SLOTS * 3);
  readonly p = new Float64Array(SLOTS);
  readonly norm = new Float64Array(AREAS);

  set(d: Uint8Array, r: number, g: number, b: number): void {
    const { f, p, norm } = this;
    for (let a = 0; a < AREAS; a++) {
      const first = a * COLOURS;
      let total = 0;
      for (let i = first; i < first + COLOURS; i++) total += d[i * 4 + 3];
      for (let i = first; i < first + COLOURS; i++) {
        const q = i * 4;
        p[i] = total > 0 ? d[q + 3] / total : 0;
        if (!(p[i] > 0)) continue;
        lab(Math.min(1, LINEAR[d[q]] * r), Math.min(1, LINEAR[d[q + 1]] * g), Math.min(1, LINEAR[d[q + 2]] * b));
        const c = Math.sqrt(labA * labA + labB * labB) + 1e-6;
        const k = (45 * Math.tanh(c / (labL + 16) / 0.4)) / c;
        f[i * 3] = labL;
        f[i * 3 + 1] = labA * k;
        f[i * 3 + 2] = labB * k;
      }
      norm[a] = Math.sqrt(likeness(this, this, a));
    }
  }
}

/** Sum over all pairs of colours of one area: shares times how alike the colours are. */
function likeness(s: Prepared, o: Prepared, area: number): number {
  const first = area * COLOURS;
  let total = 0;
  for (let i = first; i < first + COLOURS; i++) {
    const p = s.p[i];
    if (!(p > 0)) continue;
    for (let j = first; j < first + COLOURS; j++) {
      const w = p * o.p[j];
      if (!(w > 0)) continue;
      const x = s.f[i * 3] - o.f[j * 3];
      const y = s.f[i * 3 + 1] - o.f[j * 3 + 1];
      const z = s.f[i * 3 + 2] - o.f[j * 3 + 2];
      total += w * Math.exp(-(x * x + y * y + z * z) / (2 * SIGMA * SIGMA));
    }
  }
  return total;
}

/** Distance in one light, or `limit` as soon as it cannot be smaller. `weight`: of the areas both have. */
function distanceIn(s: Prepared, o: Prepared, weight: number, limit: number): number {
  const enough = limit * weight;
  let num = 0;
  for (let a = 0; a < AREAS; a++) {
    const n = s.norm[a] * o.norm[a];
    if (!(n > 0)) continue;
    num += AREA_WEIGHT[a] * (1 - likeness(s, o, a) / n);
    if (num >= enough) return limit;
  }
  return num / weight;
}

/** Weight of the areas both have; 0 = too few to compare. */
function commonWeight(s: Prepared, o: Prepared): number {
  let w = 0;
  for (let a = 0; a < AREAS; a++) if (s.norm[a] > 0 && o.norm[a] > 0) w += AREA_WEIGHT[a];
  return w > MIN_WEIGHT ? w : 0;
}

/** Somebody's clothes as seen now, made ready once per picture for comparing with every scan. Reusable. */
export class OutfitView {
  /** @internal */
  readonly seen = new Prepared();

  set(outfit: Uint8Array): this {
    this.seen.set(outfit, 1, 1, 1);
    return this;
  }

  /** Distance to another view of the same moment: the light is the same, so only that one is tried. Null = cannot be compared. */
  compare(other: OutfitView): number | null {
    const w = commonWeight(this.seen, other.seen);
    return w > 0 ? Math.max(0, distanceIn(this.seen, other.seen, w, Infinity)) : null;
  }
}

/** A scan, made ready once for comparing in every light. */
export class OutfitScan {
  private readonly lights: readonly Prepared[];

  constructor(scan: Uint8Array) {
    this.lights = LIGHTS.map((l) => {
      const p = new Prepared();
      p.set(scan, l.r, l.g, l.b);
      return p;
    });
  }

  /** 0 = alike .. 1 = nothing in common, in the light that fits best. Null when fewer than two areas are known on both sides. */
  compare(view: OutfitView): number | null {
    const { lights } = this;
    const w = commonWeight(lights[0], view.seen);
    if (!(w > 0)) return null;
    let best = 2;
    for (let i = 0; i < lights.length; i++) {
      const { cost } = LIGHTS[i];
      if (cost >= best) break;
      best = cost + distanceIn(lights[i], view.seen, w, best - cost);
    }
    return Math.max(0, best);
  }
}

/** Distance of a scan to somebody seen, both as bytes. For single comparisons; keep an OutfitScan for many. */
export function outfitDistance(scan: Uint8Array, seen: Uint8Array): number | null {
  return new OutfitScan(scan).compare(new OutfitView().set(seen));
}

// ---- Text ----------------------------------------------------------------------------------------------------

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** For the server and the saved scan. */
export function encodeOutfit(outfit: Uint8Array): string {
  let out: string = OUTFIT_TEXT_PREFIX;
  for (let i = 0; i < OUTFIT_BYTES; i += 3) {
    const v = (outfit[i] << 16) | (outfit[i + 1] << 8) | outfit[i + 2];
    out += DIGITS[v >> 18] + DIGITS[(v >> 12) & 63] + DIGITS[(v >> 6) & 63] + DIGITS[v & 63];
  }
  return out;
}

/** Null for anything that is not a description of this version, from wherever it comes. */
export function decodeOutfit(text: unknown): Uint8Array | null {
  if (!isValidOutfit(text)) return null;
  const out = new Uint8Array(OUTFIT_BYTES);
  for (let i = 0, p = OUTFIT_TEXT_PREFIX.length; i < OUTFIT_BYTES; i += 3, p += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) v = (v << 6) | DIGITS.indexOf(text[p + k]);
    out[i] = v >> 16;
    out[i + 1] = (v >> 8) & 255;
    out[i + 2] = v & 255;
  }
  return out;
}

// ---- For the screens -----------------------------------------------------------------------------------------

export interface OutfitColour {
  /** #RRGGBB */
  colour: string;
  /** 0..1, of the top or of the legs. */
  share: number;
}

const hex = (n: number): string => n.toString(16).padStart(2, '0');
/** Smaller parts do not show in a swatch. */
const MIN_SHARE = 0.08;

function coloursOf(outfit: Uint8Array, from: readonly number[]): OutfitColour[] {
  const area = areas[0];
  area.n = 0;
  for (const i of from) addColours(outfit, i, 1, area);
  const out = new Uint8Array(AREA_BYTES);
  sortColours(area, out, 0, 0);
  const list: OutfitColour[] = [];
  for (let p = 0; p < AREA_BYTES; p += 4) {
    const share = out[p + 3] / 255;
    if (share >= MIN_SHARE) list.push({ colour: `#${hex(out[p])}${hex(out[p + 1])}${hex(out[p + 2])}`, share });
  }
  return list.sort((a, b) => b.share - a.share);
}

/** Up to three colours of the top and of the legs, the largest first; empty when not seen. */
export function outfitColours(outfit: Uint8Array): { top: OutfitColour[]; legs: OutfitColour[] } {
  return { top: coloursOf(outfit, [0, 1]), legs: coloursOf(outfit, [4, 5]) };
}

/** Whether the description knows this part of the clothes. */
export function hasArea(outfit: Uint8Array, area: OutfitArea): boolean {
  const p = OUTFIT_AREAS.indexOf(area) * AREA_BYTES;
  return outfit[p + 3] > 0 || outfit[p + 7] > 0 || outfit[p + 11] > 0;
}
