// Body-relative anchor math and BodyShapes helpers for the effects renderer.
//
// An anchor (u, v) is a point in a person's body frame (see BodyAnchor in shared/protocol.ts):
//   screen = origin + right * u * scale + down * v * scale
// so an effect stored as an anchor follows the person as they move, turn or change distance.
// This module intentionally does not import the vision module (client/src/ar/**): it works on
// the BodyShapes contract only.

import type { BodyAnchor, BodyShapes, Capsule, HitZone, Vec2 } from '../types';
import { clamp } from './easing';
import type { Rng } from './rng';

/** The part of BodyShapes that defines the body frame. */
export type BodyFrame = Pick<BodyShapes, 'origin' | 'right' | 'down' | 'scale'>;

export function anchorToScreen(body: BodyFrame, u: number, v: number, out: Vec2): Vec2 {
  const s = body.scale;
  out.x = body.origin.x + (body.right.x * u + body.down.x * v) * s;
  out.y = body.origin.y + (body.right.y * u + body.down.y * v) * s;
  return out;
}

/**
 * Inverse of anchorToScreen. Uses the general 2x2 inverse so it is exact even if `right` and
 * `down` are not perfectly orthonormal.
 */
export function screenToAnchor(body: BodyFrame, x: number, y: number, out: BodyAnchor): BodyAnchor {
  const s = body.scale > 1e-6 ? body.scale : 1e-6;
  const dx = x - body.origin.x;
  const dy = y - body.origin.y;
  const ax = body.right.x;
  const ay = body.right.y;
  const bx = body.down.x;
  const by = body.down.y;
  const det = ax * by - bx * ay;
  if (Math.abs(det) < 1e-9) {
    out.u = 0;
    out.v = 0;
    return out;
  }
  out.u = (dx * by - dy * bx) / det / s;
  out.v = (ax * dy - ay * dx) / det / s;
  return out;
}

/** Nameplate / label size factor for a body (SPEC §6: clamp(scale / 90, 0.6, 1.35)). */
export function plateScale(bodyScale: number): number {
  return clamp((Number.isFinite(bodyScale) ? bodyScale : 90) / 90, 0.6, 1.35);
}

/** An empty BodyShapes to be filled with copyBodyInto (pre-allocated per track). */
export function createBodyShapes(): BodyShapes {
  return {
    head: { c: { x: 0, y: 0 }, r: 0 },
    torso: [],
    limbs: [],
    scale: 1,
    origin: { x: 0, y: 0 },
    right: { x: 1, y: 0 },
    down: { x: 0, y: 1 },
    headTop: { x: 0, y: 0 },
    bounds: { x: 0, y: 0, w: 0, h: 0 },
    hands: [],
  };
}

function copyVec(dst: Vec2, src: Vec2): void {
  dst.x = src.x;
  dst.y = src.y;
}

function copyVecArray(dst: Vec2[], src: readonly Vec2[]): void {
  for (let i = 0; i < src.length; i++) {
    const d = dst[i];
    if (d) copyVec(d, src[i]);
    else dst.push({ x: src[i].x, y: src[i].y });
  }
  dst.length = src.length;
}

/**
 * Deep-copies `src` into `dst`, reusing dst's objects (no allocation once warmed up). The engine
 * keeps its own copy so it can keep drawing effects on the last known body after a track vanishes,
 * whatever the caller does with its objects.
 */
export function copyBodyInto(dst: BodyShapes, src: BodyShapes): void {
  copyVec(dst.head.c, src.head.c);
  dst.head.r = src.head.r;
  copyVecArray(dst.torso, src.torso);
  for (let i = 0; i < src.limbs.length; i++) {
    const s = src.limbs[i];
    const d = dst.limbs[i];
    if (d) {
      copyVec(d.a, s.a);
      copyVec(d.b, s.b);
      d.r = s.r;
      d.zone = s.zone;
    } else {
      dst.limbs.push({ a: { x: s.a.x, y: s.a.y }, b: { x: s.b.x, y: s.b.y }, r: s.r, zone: s.zone });
    }
  }
  dst.limbs.length = src.limbs.length;
  dst.scale = src.scale;
  copyVec(dst.origin, src.origin);
  copyVec(dst.right, src.right);
  copyVec(dst.down, src.down);
  copyVec(dst.headTop, src.headTop);
  dst.bounds.x = src.bounds.x;
  dst.bounds.y = src.bounds.y;
  dst.bounds.w = src.bounds.w;
  dst.bounds.h = src.bounds.h;
  copyVecArray(dst.hands, src.hands);
}

/** True when every number that positions effects is finite (defensive against bad input). */
export function isBodyUsable(b: BodyShapes): boolean {
  return (
    Number.isFinite(b.origin.x) &&
    Number.isFinite(b.origin.y) &&
    Number.isFinite(b.right.x) &&
    Number.isFinite(b.right.y) &&
    Number.isFinite(b.down.x) &&
    Number.isFinite(b.down.y) &&
    Number.isFinite(b.scale) &&
    b.scale > 0 &&
    Number.isFinite(b.headTop.x) &&
    Number.isFinite(b.headTop.y)
  );
}

/** Centroid of the torso quad (falls back to a point below the shoulders). */
export function torsoCentre(body: BodyShapes, out: Vec2): Vec2 {
  const n = body.torso.length;
  if (n === 0) return anchorToScreen(body, 0, 0.7, out);
  let x = 0;
  let y = 0;
  for (let i = 0; i < n; i++) {
    x += body.torso[i].x;
    y += body.torso[i].y;
  }
  out.x = x / n;
  out.y = y / n;
  return out;
}

const scratchPoint: Vec2 = { x: 0, y: 0 };
const scratchAnchor: BodyAnchor = { u: 0, v: 0 };

/**
 * A plausible impact anchor for a zone when the network did not provide one
 * (head centre, chest, or the middle of a random arm/leg), with a little jitter.
 */
export function defaultAnchor(body: BodyShapes, zone: HitZone, rng: Rng, out: BodyAnchor): BodyAnchor {
  if (zone === 'head') {
    screenToAnchor(body, body.head.c.x, body.head.c.y, out);
    out.u += rng.range(-0.08, 0.08);
    out.v += rng.range(-0.08, 0.08);
    return out;
  }
  if (zone === 'limb') {
    let count = 0;
    for (let i = 0; i < body.limbs.length; i++) if (body.limbs[i].zone === 'limb') count++;
    if (count > 0) {
      let pick = Math.floor(rng.next() * count);
      for (let i = 0; i < body.limbs.length; i++) {
        const c: Capsule = body.limbs[i];
        if (c.zone !== 'limb') continue;
        if (pick-- === 0) {
          const t = rng.range(0.3, 0.7);
          screenToAnchor(body, c.a.x + (c.b.x - c.a.x) * t, c.a.y + (c.b.y - c.a.y) * t, out);
          return out;
        }
      }
    }
    out.u = rng.next() < 0.5 ? -0.75 : 0.75;
    out.v = 0.6;
    return out;
  }
  torsoCentre(body, scratchPoint);
  screenToAnchor(body, scratchPoint.x, scratchPoint.y, out);
  out.u += rng.range(-0.15, 0.15);
  out.v += rng.range(-0.25, 0.1);
  return out;
}

/**
 * Index of the hand that most likely holds the opponent's phone: the one highest on the body
 * (smallest v), since a player aiming raises the phone to chest/face height. -1 if none.
 */
export function pickGunHand(body: BodyShapes): number {
  let best = -1;
  let bestV = Infinity;
  const a = scratchAnchor;
  for (let i = 0; i < body.hands.length; i++) {
    screenToAnchor(body, body.hands[i].x, body.hands[i].y, a);
    if (a.v < bestV) {
      bestV = a.v;
      best = i;
    }
  }
  return best;
}

/**
 * Random point on the body silhouette (area-weighted between torso, head and limbs), used to
 * spawn the "de-rez" kill particles over the whole body.
 */
export function sampleBodyPoint(body: BodyShapes, rng: Rng, out: Vec2): Vec2 {
  const s = body.scale;
  // Rough relative areas: torso ~ 1.45 s^2, head ~ pi r^2, capsule ~ 2 r * length.
  const torsoArea = body.torso.length === 4 ? 1.45 * s * s : 0;
  const headArea = Math.PI * body.head.r * body.head.r;
  let limbArea = 0;
  for (let i = 0; i < body.limbs.length; i++) {
    const c = body.limbs[i];
    limbArea += 2 * c.r * Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
  }
  const total = torsoArea + headArea + limbArea;
  if (!(total > 0)) {
    out.x = body.origin.x;
    out.y = body.origin.y;
    return out;
  }
  let pick = rng.next() * total;
  if (pick < torsoArea) {
    // Bilinear point in the quad [LS, RS, RH, LH].
    const p0 = body.torso[0];
    const p1 = body.torso[1];
    const p2 = body.torso[2];
    const p3 = body.torso[3];
    const a = rng.next();
    const b = rng.next();
    const topX = p0.x + (p1.x - p0.x) * a;
    const topY = p0.y + (p1.y - p0.y) * a;
    const botX = p3.x + (p2.x - p3.x) * a;
    const botY = p3.y + (p2.y - p3.y) * a;
    out.x = topX + (botX - topX) * b;
    out.y = topY + (botY - topY) * b;
    return out;
  }
  pick -= torsoArea;
  if (pick < headArea) {
    const ang = rng.next() * Math.PI * 2;
    const rad = Math.sqrt(rng.next()) * body.head.r;
    out.x = body.head.c.x + Math.cos(ang) * rad;
    out.y = body.head.c.y + Math.sin(ang) * rad;
    return out;
  }
  pick -= headArea;
  for (let i = 0; i < body.limbs.length; i++) {
    const c = body.limbs[i];
    const len = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
    const area = 2 * c.r * len;
    if (pick < area || i === body.limbs.length - 1) {
      const t = rng.next();
      const off = (rng.next() * 2 - 1) * c.r;
      const nx = len > 1e-6 ? -(c.b.y - c.a.y) / len : 0;
      const ny = len > 1e-6 ? (c.b.x - c.a.x) / len : 0;
      out.x = c.a.x + (c.b.x - c.a.x) * t + nx * off;
      out.y = c.a.y + (c.b.y - c.a.y) * t + ny * off;
      return out;
    }
    pick -= area;
  }
  out.x = body.origin.x;
  out.y = body.origin.y;
  return out;
}
