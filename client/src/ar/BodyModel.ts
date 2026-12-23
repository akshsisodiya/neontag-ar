// Screen-space body model (SPEC §5.7): hit shapes (head circle, torso quad, limb capsules), a body-relative
// reference frame for anchoring effects / shots, and where the nameplate and "gun hands" are.
//
// Input: smoothed landmarks (full-frame normalized camera coords) + the Viewport that maps them to CSS px.

import type { BodyAnchor, BodyHit, BodyShapes, Capsule, HitZone, Landmark, Vec2, ViewportApi } from '../types';
import { LM } from '../types';

const SHOULDER_MIN_V = 0.2;
const RELIABLE_V = 0.3;
/** Nose and one ear at least this visible make a body even when the shoulders are out of the picture. */
const FACE_MIN_V = 0.5;
const MIN_SCALE_PX = 10;

const ZONE_PRIORITY: Record<HitZone, number> = { head: 0, torso: 1, limb: 2 };

function vis(l: Landmark | undefined): number {
  return l && Number.isFinite(l.v) ? l.v : 0;
}

function finite(p: Vec2): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function mid(a: Vec2, b: Vec2): Vec2 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function add(a: Vec2, d: Vec2, k: number): Vec2 {
  return { x: a.x + d.x * k, y: a.y + d.y * k };
}

/**
 * Builds the body shapes of one person. Returns null unless both shoulders have v ≥ 0.2 or the face is clearly
 * visible (nose and one ear v ≥ 0.5: a close-up; the pose model still predicts where the shoulders are).
 * All outputs are in screen CSS px (the viewport applies cover-fit, zoom and mirroring).
 */
export function buildBody(landmarks: readonly Landmark[], viewport: ViewportApi): BodyShapes | null {
  const ls = landmarks[LM.LEFT_SHOULDER];
  const rs = landmarks[LM.RIGHT_SHOULDER];
  if (vis(ls) < SHOULDER_MIN_V || vis(rs) < SHOULDER_MIN_V) {
    const face = Math.min(vis(landmarks[LM.NOSE]), Math.max(vis(landmarks[LM.LEFT_EAR]), vis(landmarks[LM.RIGHT_EAR])));
    if (!ls || !rs || face < FACE_MIN_V) return null;
  }
  const LS = viewport.toScreen(ls);
  const RS = viewport.toScreen(rs);
  if (!finite(LS) || !finite(RS)) return null;

  /** Screen position of a landmark if it is reliable (v ≥ 0.3 and finite), else null. */
  const reliable = (i: number): Vec2 | null => {
    const l = landmarks[i];
    if (vis(l) < RELIABLE_V) return null;
    const p = viewport.toScreen(l);
    return finite(p) ? p : null;
  };

  const origin = mid(LS, RS);
  const LH = reliable(LM.LEFT_HIP);
  const RH = reliable(LM.RIGHT_HIP);
  const hipsOk = LH !== null && RH !== null;
  const hipMid = hipsOk ? mid(LH, RH) : null;
  const LE = reliable(LM.LEFT_EAR);
  const RE = reliable(LM.RIGHT_EAR);
  const earsOk = LE !== null && RE !== null;
  const nose = reliable(LM.NOSE);

  // Shoulder width, robust to people turned sideways (foreshortened shoulders).
  let scale = dist(LS, RS);
  if (hipMid) scale = Math.max(scale, 0.45 * dist(origin, hipMid));
  if (earsOk) scale = Math.max(scale, 1.5 * dist(LE, RE));
  scale = Math.max(scale, MIN_SCALE_PX);

  // Body "down" axis: shoulders → hips, else nose → shoulders, else screen down.
  let down: Vec2 = { x: 0, y: 1 };
  if (hipMid && dist(hipMid, origin) > 1e-3) {
    const d = dist(hipMid, origin);
    down = { x: (hipMid.x - origin.x) / d, y: (hipMid.y - origin.y) / d };
  } else if (nose && dist(origin, nose) > 1e-3) {
    const d = dist(origin, nose);
    down = { x: (origin.x - nose.x) / d, y: (origin.y - nose.y) / d };
  }
  const right: Vec2 = { x: down.y, y: -down.x };

  // Head.
  let headC: Vec2;
  let headR: number;
  if (earsOk) {
    headC = mid(LE, RE);
    headR = Math.min(0.5 * scale, Math.max(0.26 * scale, 0.6 * dist(LE, RE)));
  } else {
    headC = nose ?? add(origin, down, -0.75 * scale);
    headR = 0.36 * scale;
  }
  const headTop = add(headC, down, -headR * 1.35);

  // Torso quad ordered as seen on screen along +u: left shoulder, right shoulder, right hip, left hip.
  const lhE = hipsOk ? LH : add(LS, down, 1.45 * scale);
  const rhE = hipsOk ? RH : add(RS, down, 1.45 * scale);
  const u = (p: Vec2): number => (p.x - origin.x) * right.x + (p.y - origin.y) * right.y;
  const [sL, sR] = u(LS) <= u(RS) ? [LS, RS] : [RS, LS];
  const [hL, hR] = u(lhE) <= u(rhE) ? [lhE, rhE] : [rhE, lhE];
  const quad = [sL, sR, hR, hL];
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
  const pad = 0.08 * scale;
  const torso = quad.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d = Math.hypot(dx, dy);
    return d > 1e-6 ? { x: p.x + (dx / d) * pad, y: p.y + (dy / d) * pad } : { x: p.x, y: p.y };
  });

  // Limbs: neck (counts as torso) + arm / leg segments whose both ends are reliable.
  const limbs: Capsule[] = [{ a: origin, b: headC, r: 0.2 * scale, zone: 'torso' }];
  const segment = (i: number, j: number, r: number): void => {
    const a = reliable(i);
    const b = reliable(j);
    if (a && b) limbs.push({ a, b, r: r * scale, zone: 'limb' });
  };
  segment(LM.LEFT_SHOULDER, LM.LEFT_ELBOW, 0.14);
  segment(LM.LEFT_ELBOW, LM.LEFT_WRIST, 0.12);
  segment(LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW, 0.14);
  segment(LM.RIGHT_ELBOW, LM.RIGHT_WRIST, 0.12);
  segment(LM.LEFT_HIP, LM.LEFT_KNEE, 0.19);
  segment(LM.LEFT_KNEE, LM.LEFT_ANKLE, 0.14);
  segment(LM.RIGHT_HIP, LM.RIGHT_KNEE, 0.19);
  segment(LM.RIGHT_KNEE, LM.RIGHT_ANKLE, 0.14);

  const hands: Vec2[] = [];
  const lw = reliable(LM.LEFT_WRIST);
  const rw = reliable(LM.RIGHT_WRIST);
  if (lw) hands.push(lw);
  if (rw) hands.push(rw);
  if (hands.length === 0) hands.push(add(origin, down, 0.9 * scale));

  // Axis-aligned bounds of every shape.
  let minX = headC.x - headR;
  let maxX = headC.x + headR;
  let minY = headC.y - headR;
  let maxY = headC.y + headR;
  for (const p of torso) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  for (const c of limbs) {
    minX = Math.min(minX, c.a.x - c.r, c.b.x - c.r);
    maxX = Math.max(maxX, c.a.x + c.r, c.b.x + c.r);
    minY = Math.min(minY, c.a.y - c.r, c.b.y - c.r);
    maxY = Math.max(maxY, c.a.y + c.r, c.b.y + c.r);
  }

  return {
    head: { c: headC, r: headR },
    torso,
    limbs,
    scale,
    origin,
    right,
    down,
    headTop,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
    hands,
  };
}

/** Distance from p to segment ab. */
export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

/** Even-odd point-in-polygon test (works for any simple polygon). */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** 0 inside the polygon, else the distance to its boundary. */
export function distToPolygon(p: Vec2, poly: readonly Vec2[]): number {
  if (poly.length === 0) return Number.POSITIVE_INFINITY;
  if (poly.length >= 3 && pointInPolygon(p, poly)) return 0;
  let d = Number.POSITIVE_INFINITY;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, distToSegment(p, poly[j], poly[i]));
  return d;
}

/**
 * Hit-tests a screen point against a body. Each shape yields 0 when p is inside, else the distance to it;
 * shapes within `tolerancePx` are candidates, the closest wins and ties (e.g. inside several shapes) go to
 * head > torso > limb. Returns null when nothing is within tolerance.
 */
export function hitTestBody(body: BodyShapes, p: Vec2, tolerancePx: number): BodyHit | null {
  const tol = Number.isFinite(tolerancePx) && tolerancePx > 0 ? tolerancePx : 0;
  let bestZone: HitZone | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  const consider = (zone: HitZone, d: number): void => {
    if (!(d <= tol)) return;
    const better =
      bestZone === null ||
      d < bestD - 1e-9 ||
      (Math.abs(d - bestD) <= 1e-9 && ZONE_PRIORITY[zone] < ZONE_PRIORITY[bestZone]);
    if (better) {
      bestZone = zone;
      bestD = d;
    }
  };
  consider('head', Math.max(0, dist(p, body.head.c) - body.head.r));
  consider('torso', distToPolygon(p, body.torso));
  for (const c of body.limbs) consider(c.zone, Math.max(0, distToSegment(p, c.a, c.b) - c.r));
  if (bestZone === null) return null;
  return { zone: bestZone, point: { x: p.x, y: p.y }, anchor: screenToAnchor(body, p), distance: bestD };
}

/** Body-relative anchor → screen point (follows the person as they move). */
export function anchorToScreen(body: BodyShapes, anchor: BodyAnchor): Vec2 {
  const { origin, right, down, scale } = body;
  return {
    x: origin.x + (right.x * anchor.u + down.x * anchor.v) * scale,
    y: origin.y + (right.y * anchor.u + down.y * anchor.v) * scale,
  };
}

/**
 * Anchors cross devices (shot claims, server echoes) in CAMERA-FRAME orientation: +u points towards camera-frame
 * +x, i.e. screen right in an unmirrored view (ADR-0024). Locally, anchors are screen-relative (+u = screen right,
 * BodyShapes.right), which in a mirrored (selfie) view is camera-frame -x: negate u at the network boundary.
 * Without this, a hit by a mirrored shooter on the target's left arm is drawn on the right side on other phones.
 * The conversion is its own inverse (use it for both directions).
 */
export function wireAnchor(anchor: BodyAnchor, mirrored: boolean): BodyAnchor {
  return mirrored ? { u: anchor.u === 0 ? 0 : -anchor.u, v: anchor.v } : anchor;
}

/** Screen point → body-relative anchor (u along +right, v along +down, in shoulder widths). */
export function screenToAnchor(body: BodyShapes, p: Vec2): BodyAnchor {
  const dx = p.x - body.origin.x;
  const dy = p.y - body.origin.y;
  return {
    u: (dx * body.right.x + dy * body.right.y) / body.scale,
    v: (dx * body.down.x + dy * body.down.y) / body.scale,
  };
}
