// Does this person move like that phone? (docs/design/player-identity.md, issue #94)
//
// A player holds the phone in both hands in front of the body. When the phone turns or tilts, the hands move with it, and the
// shoulders usually turn too. This module compares what a camera sees of one person (body points) with what one phone reports
// (turn, tilt, compass) over a few seconds.
//
// - Everything is measured relative to the person's own shoulders and in body sizes, so shifting, shaking and zooming of the
//   filming phone cancel out. Its roll is taken out when it is known, and its turning when `ray` is known.
// - The turn of a phone has no fixed zero, and the person may stand at any angle to the camera: one free angle per 4 s covers both.
// - Clocks and cameras are late by an unknown amount: a time offset is searched, the same one for the whole window.
// - The score is a log likelihood ratio (natural log): "these hands follow this phone" against "they move on their own".
//   1.0 means about 3 times, 1.5 about 4.5 times better. The noise values behind it are ESTIMATES until real recordings exist.
// - A phone that hardly moves says nothing: status 'still' and score 0, never a mismatch.
// - The compass is separate evidence (compareCompass), because it can be wrong for reasons of its own.
//
// Pure: no DOM, no imports. Angles in degrees, times in ms on one shared clock.

export interface Point {
  /** Normalised picture coordinates (0..1, y down); z = relative depth in the same unit as x, smaller = closer. */
  x: number;
  y: number;
  z: number;
  /** Visibility 0..1. */
  v: number;
}

/** BlazePose numbers of the body points used here, in the order measureBody() expects them. */
export const BODY_POINTS = [0, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24] as const;
export const BODY_POINT_NAMES = [
  'nose', 'leftEar', 'rightEar', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHip', 'rightHip',
] as const;
const L_SHOULDER = 3, R_SHOULDER = 4, L_WRIST = 7, R_WRIST = 8, L_HIP = 9, R_HIP = 10;

/** One phone reading. `yaw` = where the back camera points, clockwise from any fixed zero; `pitch` = up; `heading` = compass. */
export interface PhoneSample {
  t: number;
  yaw: number;
  pitch: number;
  /** Compass direction of the back camera (0 = north, clockwise), null = unknown. */
  heading: number | null;
}

export interface CameraInfo {
  /** Picture size in px (only the ratio matters). */
  width: number;
  height: number;
  /** Assumed angle of view along the longer side. Browsers do not tell it. */
  fovLongDeg: number;
  /** Orientation of the filming phone at this moment, where known. `roll` > 0: the right side of the picture is higher. */
  roll?: number | null;
  yaw?: number | null;
  heading?: number | null;
}

/** What is kept of one person in one picture. Lengths are fractions of the longer picture side; NaN = not visible. */
export interface BodySample {
  t: number;
  /** Shoulder to hip distance: the unit of length. It hardly changes when a person turns, unlike the shoulder width. */
  size: number;
  /** Wrists relative to the middle of the shoulders: right and up in the picture. */
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
  /** Left shoulder minus right shoulder, to the right: positive when the front is seen, negative from behind. */
  shoulders: number;
  /** How far the body is turned away from facing the camera, to the person's left (0 = front, ±180 = back). */
  facing: number;
  /** Direction of the line of sight to the person, in the filming phone's own turn angle (0 when that is unknown). */
  ray: number;
  /** Compass direction the body faces; NaN without a compass in the filming phone. */
  bodyHeading: number;
}

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
/** Points less visible than this are not used. */
const MIN_V = 0.5;
/** Hips are used from here: they only give the unit of length. */
const MIN_HIP_V = 0.3;
/** Shoulder-to-hip distance ÷ shoulder width of an average adult (used while the hips are hidden). */
const TORSO_PER_SHOULDER = 1.35;

/** Wraps degrees into (-180, 180]. */
export function wrapDegrees(a: number): number {
  const r = a - 360 * Math.round(a / 360);
  return r <= -180 ? r + 360 : r;
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** Measures one detected person. `points` in the order of BODY_POINTS. Null when the shoulders are not visible. */
export function measureBody(t: number, points: readonly Point[], cam: CameraInfo): BodySample | null {
  const ls = points[L_SHOULDER], rs = points[R_SHOULDER];
  if (!ls || !rs || !(ls.v >= MIN_V) || !(rs.v >= MIN_V)) return null;
  const long = Math.max(cam.width, cam.height);
  if (!(long > 0)) return null;
  const ax = cam.width / long, ay = cam.height / long;
  const roll = finite(cam.roll) ? cam.roll * D2R : 0;
  const c = Math.cos(roll), s = Math.sin(roll);
  const cx = (ls.x + rs.x) / 2, cy = (ls.y + rs.y) / 2;
  const right = (p: Point): number => (p.x - cx) * ax * c + (p.y - cy) * ay * s;
  const up = (p: Point): number => (p.x - cx) * ax * s - (p.y - cy) * ay * c;
  const dx = right(ls) - right(rs);
  const dz = (ls.z - rs.z) * ax;
  const lh = points[L_HIP], rh = points[R_HIP];
  let size = Math.hypot(dx, dz) * TORSO_PER_SHOULDER;
  if (lh && rh && lh.v >= MIN_HIP_V && rh.v >= MIN_HIP_V) size = Math.hypot((right(lh) + right(rh)) / 2, (up(lh) + up(rh)) / 2);
  if (!(size > 1e-4)) return null;
  const lw = points[L_WRIST], rw = points[R_WRIST];
  const seeL = !!lw && lw.v >= MIN_V, seeR = !!rw && rw.v >= MIN_V;
  // Degrees between the middle of the picture and the person. The filming phone's roll is small; it is ignored here.
  const horizontal = 2 * Math.tan((cam.fovLongDeg * D2R) / 2) * ax;
  const offAxis = Math.atan((cx - 0.5) * horizontal) * R2D;
  const facing = Math.atan2(dz, dx) * R2D;
  return {
    t,
    size,
    leftX: seeL ? right(lw) : NaN,
    leftY: seeL ? up(lw) : NaN,
    rightX: seeR ? right(rw) : NaN,
    rightY: seeR ? up(rw) : NaN,
    shoulders: dx,
    facing,
    ray: finite(cam.yaw) ? cam.yaw + offAxis : 0,
    bodyHeading: finite(cam.heading) ? wrapDegrees(cam.heading + offAxis + 180 - facing) : NaN,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------------------------------------------

export interface MatchOptions {
  /** Time offsets tried: how much later the picture shows a movement than the phone reports it. */
  lagMinMs: number;
  lagMaxMs: number;
  lagStepMs: number;
  /**
   * The free angle (between the zero of the phone's turn and the zero of the filming phone's) is kept for this long, then
   * chosen again: gyroscopes drift. Walking around the camera is no reason, `ray` covers that while the filming phone reports
   * its own turn. With 4 s instead of 8 s clearly fewer 8 s windows were recognised in made-up recordings (75 against 89 %).
   */
  blockMs: number;
  /** A phone that turns and tilts less than this (standard deviation, degrees) gives no evidence. */
  minMoveDeg: number;
  /** Seen movement (body sizes) that is noise: hands, shoulders. ESTIMATE. */
  handNoise: number;
  shoulderNoise: number;
  /** Independent readings per second: neighbouring pictures show almost the same. ESTIMATE. */
  readingsPerSec: number;
  /** Distance of the phone from the shoulders, and shoulder width, in body sizes: smallest and largest plausible. ESTIMATE. */
  reach: readonly [number, number];
  width: readonly [number, number];
  /** Taken off per block and once per window for the values that were fitted. ESTIMATE. */
  blockPenalty: number;
  lagPenalty: number;
}

export const DEFAULT_MATCH: Readonly<MatchOptions> = Object.freeze({
  lagMinMs: -200,
  lagMaxMs: 300,
  lagStepMs: 25,
  blockMs: 8000,
  minMoveDeg: 5,
  handNoise: 0.1,
  shoulderNoise: 0.12,
  readingsPerSec: 1.5,
  reach: [0.35, 1.5] as const,
  width: [0.45, 0.95] as const,
  blockPenalty: 1,
  lagPenalty: 0.5,
});

/**
 * 'no_data': the person or the phone was not measured for most of the time. 'still': the phone hardly moved, so there is
 * nothing to compare. 'compared': `score` says how well it fits.
 */
export type MatchStatus = 'no_data' | 'still' | 'compared';

export interface MotionFit {
  status: MatchStatus;
  /** Log likelihood ratio; 0 unless compared. */
  score: number;
  /** Best time offset (NaN unless compared). */
  lagMs: number;
  /** How much the phone moved: the larger of turn and tilt, standard deviation in degrees, in the liveliest block. */
  movedDeg: number;
  /** Seconds that were compared (blocks in which the phone moved). */
  seconds: number;
}

/**
 * Above / below these a compared window counts as "fits" / "does not fit" on screen. From made-up recordings, after 8 s: 3 is reached by
 * most true pairs and by 6 to 9 of 100 pairs of a stranger and one phone. With three phones 15 to 20 of 100 strangers fit at least
 * one of them. Good enough to watch, not to name anybody: a real limit has to be set on real recordings (scripts/motion-test).
 */
export const FIT_LIMIT = 3;
export const AGAINST_LIMIT = -1.5;

/** Phone readings on an even time grid, ready to be compared with several people. */
export interface PhoneGrid {
  from: number;
  stepMs: number;
  /** cos(pitch)·sin(yaw), cos(pitch)·cos(yaw), sin(pitch); NaN inside gaps. */
  east: Float32Array;
  north: Float32Array;
  up: Float32Array;
}

/** Readings further apart than this are a gap. */
const MAX_PHONE_GAP_MS = 400;

/** Index of the first item with t > time (items sorted by t). */
export function upperBound(items: readonly { t: number }[], time: number): number {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].t <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The reading at `time`, interpolated; null inside gaps and outside the data. `samples` sorted by time. */
export function phoneAt<T extends PhoneSample & { roll?: number }>(samples: readonly T[], time: number): (PhoneSample & { roll: number }) | null {
  const i = upperBound(samples, time);
  const a = samples[i - 1];
  const b = samples[i];
  if (!a) return null;
  if (!b) return time - a.t <= MAX_PHONE_GAP_MS ? { ...a, roll: a.roll ?? 0 } : null;
  if (b.t - a.t > MAX_PHONE_GAP_MS) return null;
  const f = (time - a.t) / (b.t - a.t);
  const mix = (x: number, y: number): number => x + wrapDegrees(y - x) * f;
  return {
    t: time,
    yaw: mix(a.yaw, b.yaw),
    pitch: mix(a.pitch, b.pitch),
    roll: mix(a.roll ?? 0, b.roll ?? 0),
    heading: a.heading === null || b.heading === null ? null : mix(a.heading, b.heading),
  };
}

/** Resamples the readings needed to compare a window [from, to]. `samples` sorted by time. */
export function phoneGrid(samples: readonly PhoneSample[], from: number, to: number, opts: MatchOptions = DEFAULT_MATCH): PhoneGrid {
  const stepMs = opts.lagStepMs;
  const start = from - opts.lagMaxMs - stepMs;
  const n = Math.max(0, Math.ceil((to - opts.lagMinMs + stepMs - start) / stepMs) + 1);
  const east = new Float32Array(n).fill(NaN), north = new Float32Array(n).fill(NaN), up = new Float32Array(n).fill(NaN);
  let i = Math.max(0, upperBound(samples, start) - 1);
  for (let k = 0; k < n; k++) {
    const t = start + k * stepMs;
    while (i + 1 < samples.length && samples[i + 1].t <= t) i++;
    const a = samples[i];
    if (!a || a.t > t) continue;
    const b = samples[i + 1];
    let yaw = a.yaw, pitch = a.pitch;
    if (b && b.t - a.t <= MAX_PHONE_GAP_MS) {
      const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
      yaw += wrapDegrees(b.yaw - a.yaw) * f;
      pitch += (b.pitch - a.pitch) * f;
    } else if (t - a.t > opts.lagStepMs * 3) continue;
    const cp = Math.cos(pitch * D2R);
    east[k] = cp * Math.sin(yaw * D2R);
    north[k] = cp * Math.cos(yaw * D2R);
    up[k] = Math.sin(pitch * D2R);
  }
  return { from: start, stepMs, east, north, up };
}

/** How much a phone turned or tilted within [from, to]: the larger standard deviation in degrees; NaN with too few readings. */
export function phoneMovement(phone: PhoneGrid, from: number, to: number): number {
  let n = 0, e = 0, o = 0, u = 0, ee = 0, oo = 0, uu = 0;
  const first = Math.max(0, Math.ceil((from - phone.from) / phone.stepMs));
  const last = Math.min(phone.east.length - 1, Math.floor((to - phone.from) / phone.stepMs));
  for (let k = first; k <= last; k++) {
    const E = phone.east[k], N = phone.north[k], U = phone.up[k];
    if (!Number.isFinite(E)) continue;
    n++;
    e += E; o += N; u += U;
    ee += E * E; oo += N * N; uu += U * U;
  }
  if (n < MIN_COVERAGE * (last - first + 1) || n < 4) return NaN;
  const turn = ee / n - (e / n) ** 2 + oo / n - (o / n) ** 2;
  const tilt = uu / n - (u / n) ** 2;
  return Math.sqrt(Math.max(0, turn, tilt)) * R2D;
}

const ANGLES = 24;
const COS = Array.from({ length: ANGLES }, (_, i) => Math.cos((i * 2 * Math.PI) / ANGLES));
const SIN = Array.from({ length: ANGLES }, (_, i) => Math.sin((i * 2 * Math.PI) / ANGLES));

/** Share of a block's pictures that must be usable. */
const MIN_COVERAGE = 0.5;
/** Fewest pictures per second that can show the movement. */
const MIN_RATE = 4;

/** Mean squares of one seen curve against the phone, after taking the averages out. */
interface Moments {
  n: number;
  oo: number;
  oe: number;
  on: number;
  ou: number;
}

/** Best explained mean square of a curve by `gain`·predicted, with the gain kept plausible. */
function unexplained(oo: number, op: number, pp: number, lo: number, hi: number): number {
  const g = pp > 1e-9 ? Math.min(hi, Math.max(lo, op / pp)) : lo;
  return Math.max(0, oo - 2 * g * op + g * g * pp);
}

/**
 * Compares one person with one phone over [from, to]. `body` sorted by time (samples outside the window are ignored), `phone`
 * from phoneGrid() for the same window and options.
 */
export function compareMotion(body: readonly BodySample[], phone: PhoneGrid, from: number, to: number, opts: MatchOptions = DEFAULT_MATCH): MotionFit {
  const none = (status: MatchStatus, movedDeg = 0): MotionFit => ({ status, score: 0, lagMs: NaN, movedDeg, seconds: 0 });
  const blocks = Math.max(1, Math.round((to - from) / opts.blockMs));
  const len = (to - from) / blocks;
  const lags = Math.floor((opts.lagMaxMs - opts.lagMinMs) / opts.lagStepMs) + 1;
  const total = new Float64Array(lags);
  let measured = 0, compared = 0, moved = 0, hands = false;

  for (let b = 0; b < blocks; b++) {
    const a = from + b * len;
    const first = upperBound(body, a - 1e-6), last = upperBound(body, a + len);
    const rows = body.slice(first, last);
    // The unit of length, smoothed over the block's neighbours: a jumping hip must not look like a moving hand.
    if (rows.length < Math.max(4, (MIN_RATE * len) / 1000)) continue;
    const span = rows[rows.length - 1].t - rows[0].t;
    if (span < MIN_COVERAGE * len) continue;
    const seen = seenCurves(rows);
    const lagScores = new Float64Array(lags);
    let blockMoved = 0, usable = 0, blind = true;
    for (let l = 0; l < lags; l++) {
      const lag = opts.lagMinMs + l * opts.lagStepMs;
      const r = scoreBlock(seen, phone, lag, len / 1000, opts);
      if (!r) continue;
      usable++;
      blockMoved = Math.max(blockMoved, r.moved);
      if (r.hands) blind = false;
      lagScores[l] = r.score;
    }
    if (usable < lags) continue;
    measured++;
    moved = Math.max(moved, blockMoved);
    if (blockMoved < opts.minMoveDeg) continue; // the phone rested: no evidence either way
    compared++;
    if (!blind) hands = true;
    for (let l = 0; l < lags; l++) total[l] += lessPenalty(lagScores[l], opts.blockPenalty, blind);
  }
  if (measured * 2 < blocks || measured === 0) return none('no_data');
  if (compared === 0) return none('still', moved);
  let best = 0;
  for (let l = 1; l < lags; l++) if (total[l] > total[best]) best = l;
  return {
    status: 'compared',
    score: lessPenalty(total[best], opts.lagPenalty, !hands),
    lagMs: opts.lagMinMs + best * opts.lagStepMs,
    movedDeg: moved,
    seconds: (compared * len) / 1000,
  };
}

/**
 * The penalty for fitted values. Without a visible hand (`blind`: the person is seen from behind) it must not turn "nothing to see"
 * into "does not fit".
 */
function lessPenalty(score: number, penalty: number, blind: boolean): number {
  return blind ? Math.max(Math.min(score, 0), score - penalty) : score - penalty;
}

/** Median-free smoothing: average of the sizes within ±0.5 s. */
function smoothSizes(rows: readonly BodySample[]): Float64Array {
  const out = new Float64Array(rows.length);
  let lo = 0, hi = 0, sum = 0;
  for (let i = 0; i < rows.length; i++) {
    while (hi < rows.length && rows[hi].t <= rows[i].t + 500) sum += rows[hi++].size;
    while (rows[lo].t < rows[i].t - 500) sum -= rows[lo++].size;
    out[i] = sum / (hi - lo);
  }
  return out;
}

/** The seen curves of a block in body sizes, and the line of sight: the same for every time offset. */
interface Seen {
  t: Float64Array;
  cos: Float64Array;
  sin: Float64Array;
  leftX: Float64Array;
  leftY: Float64Array;
  rightX: Float64Array;
  rightY: Float64Array;
  shoulders: Float64Array;
}

function seenCurves(rows: readonly BodySample[]): Seen {
  const size = smoothSizes(rows);
  const curve = (get: (r: BodySample, i: number) => number): Float64Array => Float64Array.from(rows, get);
  return {
    t: curve((r) => r.t),
    cos: curve((r) => Math.cos(r.ray * D2R)),
    sin: curve((r) => Math.sin(r.ray * D2R)),
    leftX: curve((r, i) => r.leftX / size[i]),
    leftY: curve((r, i) => r.leftY / size[i]),
    rightX: curve((r, i) => r.rightX / size[i]),
    rightY: curve((r, i) => r.rightY / size[i]),
    shoulders: curve((r, i) => r.shoulders / size[i]),
  };
}

function scoreBlock(seen: Seen, phone: PhoneGrid, lag: number, seconds: number, opts: MatchOptions): { score: number; moved: number; hands: boolean } | null {
  const n = seen.t.length;
  const e = new Float64Array(n), nn = new Float64Array(n), u = new Float64Array(n);
  let ok = 0;
  for (let i = 0; i < n; i++) {
    const pos = (seen.t[i] - lag - phone.from) / phone.stepMs;
    const k = Math.floor(pos), f = pos - k;
    const E = phone.east[k] * (1 - f) + phone.east[k + 1] * f;
    const N = phone.north[k] * (1 - f) + phone.north[k + 1] * f;
    u[i] = phone.up[k] * (1 - f) + phone.up[k + 1] * f;
    // Turn relative to the line of sight.
    const c = seen.cos[i], s = seen.sin[i];
    e[i] = E * c - N * s;
    nn[i] = N * c + E * s;
    if (Number.isFinite(e[i])) ok++;
  }
  if (ok < MIN_COVERAGE * n || ok < 4) return null;

  // Moments of one seen curve; pictures without a value (hidden hand, phone gap) are left out.
  const moments = (curve: Float64Array): Moments & { ee: number; nn: number; en: number; uu: number } => {
    let m = 0, so = 0, se = 0, sn = 0, su = 0, oo = 0, oe = 0, on = 0, ou = 0, ee = 0, n2 = 0, en = 0, uu = 0;
    for (let i = 0; i < n; i++) {
      const o = curve[i], E = e[i], N = nn[i], U = u[i];
      if (!Number.isFinite(o) || !Number.isFinite(E)) continue;
      m++;
      so += o; se += E; sn += N; su += U;
      oo += o * o; oe += o * E; on += o * N; ou += o * U;
      ee += E * E; n2 += N * N; en += E * N; uu += U * U;
    }
    if (m === 0) return { n: 0, oo: 0, oe: 0, on: 0, ou: 0, ee: 0, nn: 0, en: 0, uu: 0 };
    so /= m; se /= m; sn /= m; su /= m;
    return {
      n: m, oo: oo / m - so * so, oe: oe / m - so * se, on: on / m - so * sn, ou: ou / m - so * su,
      ee: ee / m - se * se, nn: n2 / m - sn * sn, en: en / m - se * sn, uu: uu / m - su * su,
    };
  };
  const lx = moments(seen.leftX), rx = moments(seen.rightX);
  const ly = moments(seen.leftY), ry = moments(seen.rightY);
  const sh = moments(seen.shoulders);
  const moved = Math.max(Math.sqrt(Math.max(0, sh.ee + sh.nn)), Math.sqrt(Math.max(0, sh.uu))) * R2D;

  const evidence = (seen: number, left: number, noise: number, share: number): number =>
    0.5 * opts.readingsPerSec * seconds * share * Math.log((seen + noise * noise) / (left + noise * noise));
  const need = MIN_COVERAGE * n;
  const hands: (typeof lx)[] = [];
  const lifts: (typeof ly)[] = [];
  // Both hands hold the same phone: together they count as one witness.
  if (lx.n >= need) { hands.push(lx); lifts.push(ly); }
  if (rx.n >= need) { hands.push(rx); lifts.push(ry); }

  let turn = -Infinity;
  for (let a = 0; a < ANGLES; a++) {
    const c = COS[a], s = SIN[a];
    let sum = 0;
    for (const h of hands) {
      const pp = c * c * h.ee - 2 * c * s * h.en + s * s * h.nn;
      sum += evidence(h.oo, unexplained(h.oo, c * h.oe - s * h.on, pp, opts.reach[0], opts.reach[1]), opts.handNoise, h.n / n) / hands.length;
    }
    const pp = c * c * sh.nn + 2 * c * s * sh.en + s * s * sh.ee;
    // Shoulders turn less strictly with the phone than the hands do: half the weight.
    sum += 0.5 * evidence(sh.oo, unexplained(sh.oo, -(c * sh.on + s * sh.oe), pp, opts.width[0], opts.width[1]), opts.shoulderNoise, sh.n / n);
    if (sum > turn) turn = sum;
  }
  let tilt = 0;
  for (const h of lifts) tilt += evidence(h.oo, unexplained(h.oo, h.ou, h.uu, opts.reach[0], opts.reach[1]), opts.handNoise, h.n / n) / lifts.length;
  return { score: turn + tilt, moved, hands: hands.length > 0 };
}

// ---------------------------------------------------------------------------------------------------------------
// Compass
// ---------------------------------------------------------------------------------------------------------------

export interface CompassFit {
  /** Average difference phone direction − body direction (degrees, signed); NaN without data. */
  errorDeg: number;
  /** Log likelihood ratio against "any direction"; 0 without data. At most about 1.4, at least about −1.9. */
  score: number;
  /** Pictures that had both directions. */
  n: number;
}

/** Spread of the difference for the right phone: two compasses and the direction seen by the camera. ESTIMATE. */
const COMPASS_SIGMA_DEG = 35;
/** Share of cases in which the compass is plainly wrong. ESTIMATE. */
const COMPASS_OUTLIERS = 0.15;
const MIN_COMPASS_SAMPLES = 8;

/** Log likelihood ratio of a difference between the two directions against "any direction". */
export function compassScore(errorDeg: number): number {
  const z = errorDeg / COMPASS_SIGMA_DEG;
  const peak = 360 / (COMPASS_SIGMA_DEG * Math.sqrt(2 * Math.PI));
  return Math.log((1 - COMPASS_OUTLIERS) * peak * Math.exp(-0.5 * z * z) + COMPASS_OUTLIERS);
}

/** Compares where the body faces with where the phone points, averaged over [from, to]. */
export function compareCompass(body: readonly BodySample[], phone: readonly PhoneSample[], from: number, to: number): CompassFit {
  let c = 0, s = 0, n = 0;
  let j = Math.max(0, upperBound(phone, from) - 1);
  for (let i = upperBound(body, from - 1e-6); i < body.length && body[i].t <= to; i++) {
    const b = body[i];
    while (j + 1 < phone.length && phone[j + 1].t <= b.t) j++;
    const p = phone[j];
    if (!p || p.heading === null || Math.abs(p.t - b.t) > MAX_PHONE_GAP_MS || !Number.isFinite(b.bodyHeading)) continue;
    const d = (p.heading - b.bodyHeading) * D2R;
    c += Math.cos(d);
    s += Math.sin(d);
    n++;
  }
  if (n < MIN_COMPASS_SAMPLES) return { errorDeg: NaN, score: 0, n };
  const errorDeg = Math.atan2(s, c) * R2D;
  return { errorDeg, score: compassScore(errorDeg), n };
}

export interface PersonFit {
  motion: MotionFit;
  compass: CompassFit;
  /** Both together; 0 while the movement gives no evidence (a compass alone never names anybody). */
  score: number;
}

/** Movement and compass of one person against one phone. */
export function comparePerson(body: readonly BodySample[], phone: readonly PhoneSample[], grid: PhoneGrid, from: number, to: number, opts: MatchOptions = DEFAULT_MATCH): PersonFit {
  const motion = compareMotion(body, grid, from, to, opts);
  const compass = compareCompass(body, phone, from, to);
  return { motion, compass, score: motion.status === 'compared' ? motion.score + compass.score : 0 };
}

/** A camera picture is about this old when the browser hands it over. The filming phone's direction is read that much earlier. ESTIMATE. */
export const CAMERA_DELAY_MS = 60;
