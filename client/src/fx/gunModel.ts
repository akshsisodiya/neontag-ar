// Procedural low-poly 3D models of the three first-person weapons, plus a tiny flat-shading
// renderer used ONCE per weapon / screen size to bake them into sprites (see gun.ts).
// Graphite (#57): matte graphite bodies, hairline edge highlights and one small accent detail per weapon (a side
// strip and a sight dot) instead of neon emissive strips; no glow layer.
//
// Model space: x = right, y = up, z = forward (barrel direction). Units are ~10 cm.
// Parts are convex extrusions, drawn in authored order (back/bottom first); faces inside a part
// are back-face culled, so no per-face sorting is needed.

import type { WeaponId } from '../../../shared/constants';
import type { RGB } from './color';
import { mixRgb, parseColor } from './color';
import { clamp01 } from './easing';

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export interface Part {
  verts: V3[];
  /** Vertex index loops (any winding; orientation is fixed from the part centroid). */
  faces: number[][];
  color: RGB;
  /** Accent detail: drawn flat (matte) in the weapon's accent colour. */
  emissive: boolean;
  /** Specular strength 0..1. */
  gloss: number;
}

export interface GunPlacement {
  /** Rotation of the model (radians): yaw about y, pitch about x, roll about z (applied in that order). */
  yaw: number;
  pitch: number;
  roll: number;
  /** Translation in camera space (camera at origin looking down +z, y up). */
  tx: number;
  ty: number;
  tz: number;
}

export interface GunModel {
  id: WeaponId;
  parts: Part[];
  /** Barrel tip (model space): muzzle flash + tracer origin. */
  muzzle: V3;
  /** Where the hand holds the gun (model space): rotation pivot for recoil / reload. */
  grip: V3;
  placement: GunPlacement;
  /** Focal length as a fraction of the sprite reference size. */
  focal: number;
  accent: string;
}

// ---------------------------------------------------------------------------
// Geometry builders
// ---------------------------------------------------------------------------

type P2 = readonly [number, number];
type Axis = 'x' | 'y' | 'z';

function axisPoint(axis: Axis, a: number, p: number, q: number): V3 {
  // Profile coordinates (p, q) live in the plane perpendicular to `axis`.
  if (axis === 'z') return { x: p, y: q, z: a };
  if (axis === 'x') return { x: a, y: q, z: p };
  return { x: p, y: a, z: q };
}

/**
 * Extrudes a convex profile along an axis from a0 to a1. The far cap can be scaled (taper) about
 * the profile centroid and shifted.
 */
export function extrude(profile: readonly P2[], axis: Axis, a0: number, a1: number, scale1 = 1, shift1: P2 = [0, 0]): Pick<Part, 'verts' | 'faces'> {
  const n = profile.length;
  let cp = 0;
  let cq = 0;
  for (const [p, q] of profile) {
    cp += p / n;
    cq += q / n;
  }
  const verts: V3[] = [];
  for (const [p, q] of profile) verts.push(axisPoint(axis, a0, p, q));
  for (const [p, q] of profile) {
    verts.push(axisPoint(axis, a1, cp + (p - cp) * scale1 + shift1[0], cq + (q - cq) * scale1 + shift1[1]));
  }
  const faces: number[][] = [];
  const back: number[] = [];
  const front: number[] = [];
  for (let i = 0; i < n; i++) {
    back.push(i);
    front.push(n + i);
    const j = (i + 1) % n;
    faces.push([i, j, n + j, n + i]);
  }
  faces.push(back, front);
  return { verts, faces };
}

/** Rectangle profile with chamfered corners (bevel b). */
export function bevelRect(p0: number, p1: number, q0: number, q1: number, b: number): P2[] {
  const bb = Math.max(0, Math.min(b, (p1 - p0) / 2 - 1e-4, (q1 - q0) / 2 - 1e-4));
  if (bb <= 0) {
    return [
      [p0, q0],
      [p1, q0],
      [p1, q1],
      [p0, q1],
    ];
  }
  return [
    [p0 + bb, q0],
    [p1 - bb, q0],
    [p1, q0 + bb],
    [p1, q1 - bb],
    [p1 - bb, q1],
    [p0 + bb, q1],
    [p0, q1 - bb],
    [p0, q0 + bb],
  ];
}

/** Regular polygon profile. */
export function ngon(cp: number, cq: number, r: number, sides: number, rot = 0): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * Math.PI * 2;
    out.push([cp + Math.cos(a) * r, cq + Math.sin(a) * r]);
  }
  return out;
}

function makePart(geom: Pick<Part, 'verts' | 'faces'>, color: string | RGB, emissive = false, gloss = 0.35): Part {
  return {
    verts: geom.verts,
    faces: geom.faces,
    color: typeof color === 'string' ? parseColor(color) : color,
    emissive,
    gloss,
  };
}

/** Axis-aligned bevelled box part. */
function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: string, bevel = 0, gloss = 0.35): Part {
  return makePart(extrude(bevelRect(x0, x1, y0, y1, bevel), 'z', z0, z1), color, false, gloss);
}

function accentBox(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, accent: string): Part {
  return makePart(extrude(bevelRect(x0, x1, y0, y1, 0), 'z', z0, z1), accent, true, 0);
}

function cylinder(cx: number, cy: number, r0: number, r1: number, z0: number, z1: number, sides: number, color: string, emissive = false, gloss = 0.5): Part {
  return makePart(extrude(ngon(cx, cy, r0, sides, Math.PI / sides), 'z', z0, z1, r0 > 0 ? r1 / r0 : 1), color, emissive, gloss);
}

/**
 * Thin ring around a barrel / housing (machined groove, or an accent ring): side faces only. Its cap discs would be painted
 * over the part it wraps (parts are drawn in order, not depth-sorted), so they are dropped.
 */
function band(cx: number, cy: number, r: number, z0: number, z1: number, sides: number, color: string, accent = false): Part {
  const geom = extrude(ngon(cx, cy, r, sides, Math.PI / sides), 'z', z0, z1);
  geom.faces.length -= 2;
  return makePart(geom, color, accent, accent ? 0 : 0.3);
}

/** Rotates a part about the x axis around a pivot (positive = front tips up). */
function rotateX(part: Part, angle: number, py: number, pz: number): Part {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (const v of part.verts) {
    const y = v.y - py;
    const z = v.z - pz;
    v.y = py + y * c - z * s;
    v.z = pz + y * s + z * c;
  }
  return part;
}

// ---------------------------------------------------------------------------
// Weapon designs
// ---------------------------------------------------------------------------

function voltPistol(accent: string): GunModel {
  const plate = '#5C656C';
  const frame = '#2A3035';
  const dark = '#181B1E';
  const metal = '#394046';
  const parts: Part[] = [
    // Grip (raked back) with a grip panel.
    rotateX(box(-0.15, 0.15, -1.15, 0.0, 0.0, 0.44, dark, 0.06, 0.15), 0.3, 0, 0.22),
    rotateX(box(-0.158, -0.15, -0.85, -0.3, 0.12, 0.3, frame, 0, 0.1), 0.3, 0, 0.22),
    // Trigger guard + trigger.
    box(-0.05, 0.05, -0.4, -0.32, 0.4, 1.0, frame, 0.02),
    box(-0.05, 0.05, -0.4, -0.04, 0.92, 1.0, frame, 0.02),
    box(-0.03, 0.03, -0.3, -0.06, 0.6, 0.68, metal, 0.01),
    // Lower frame.
    box(-0.17, 0.17, -0.2, 0.04, -0.05, 1.6, frame, 0.05),
    // Slide (white armour plate) with a slight taper.
    makePart(extrude(bevelRect(-0.21, 0.21, 0.02, 0.4, 0.08), 'z', -0.12, 1.75, 0.93, [0, -0.01]), plate, false, 0.55),
    // Slide side vents (dark inlays) and the one accent line on the visible left side.
    box(-0.214, -0.205, 0.1, 0.16, 0.05, 0.55, dark, 0, 0.1),
    accentBox(-0.216, -0.207, 0.215, 0.24, 0.7, 1.45, accent),
    // Top inlay.
    box(-0.1, 0.1, 0.395, 0.41, 0.3, 0.85, dark, 0.02, 0.1),
    // Dark back plate on the slide (reads as machined depth from behind).
    box(-0.155, 0.155, 0.07, 0.33, -0.135, -0.118, dark, 0.04, 0.2),
    // Rear sight (two posts) and the front sight dot (accent).
    box(-0.13, -0.05, 0.4, 0.5, -0.1, 0.06, dark, 0.015),
    box(0.05, 0.13, 0.4, 0.5, -0.1, 0.06, dark, 0.015),
    accentBox(-0.025, 0.025, 0.39, 0.46, 1.52, 1.6, accent),
    // Muzzle shroud with two machined grooves.
    cylinder(0, 0.2, 0.15, 0.14, 1.75, 2.05, 10, metal, false, 0.3),
    band(0, 0.2, 0.156, 1.86, 1.91, 10, dark),
    band(0, 0.2, 0.152, 1.97, 2.0, 10, dark),
  ];
  return {
    id: 'blaster',
    parts,
    muzzle: { x: 0, y: 0.2, z: 2.08 },
    grip: { x: 0, y: -0.3, z: 0.25 },
    placement: { yaw: -0.12, pitch: 0.06, roll: 0.06, tx: 0.78, ty: -1.02, tz: 2.5 },
    focal: 1.7,
    accent,
  };
}

function pulseRifle(accent: string): GunModel {
  const body = '#2A3035';
  const plate = '#555E65';
  const dark = '#171A1D';
  const metal = '#394046';
  const parts: Part[] = [
    // Grip.
    rotateX(box(-0.14, 0.14, -1.05, 0.0, 0.15, 0.55, dark, 0.05, 0.15), 0.26, 0, 0.35),
    // Magazine (forward angled) with ammo window.
    rotateX(box(-0.13, 0.13, -0.95, -0.1, 0.95, 1.38, metal, 0.04, 0.3), -0.18, -0.1, 1.15),
    rotateX(box(-0.137, -0.129, -0.78, -0.28, 1.05, 1.15, dark, 0, 0.1), -0.18, -0.1, 1.15),
    // Lower receiver (dark) and upper receiver (light armour).
    box(-0.23, 0.23, -0.22, 0.1, -0.7, 1.95, body, 0.06, 0.3),
    makePart(extrude(bevelRect(-0.25, 0.25, 0.08, 0.36, 0.09), 'z', -0.75, 1.95, 0.97), plate, false, 0.5),
    // The one accent line on the receiver + a side panel line.
    accentBox(-0.256, -0.247, 0.185, 0.21, -0.2, 1.5, accent),
    box(-0.236, -0.229, -0.12, -0.04, -0.4, 1.6, dark, 0, 0.1),
    // Handguard with dark vents.
    makePart(extrude(bevelRect(-0.2, 0.2, -0.14, 0.27, 0.08), 'z', 1.95, 3.0, 0.9), body, false, 0.3),
    box(-0.207, -0.195, 0.03, 0.12, 2.05, 2.25, dark, 0, 0.1),
    box(-0.205, -0.193, 0.03, 0.12, 2.38, 2.58, dark, 0, 0.1),
    box(-0.203, -0.19, 0.03, 0.12, 2.71, 2.9, dark, 0, 0.1),
    // Barrel + muzzle brake with a machined groove.
    cylinder(0, 0.07, 0.08, 0.075, 3.0, 3.55, 10, metal, false, 0.3),
    cylinder(0, 0.07, 0.12, 0.115, 3.5, 3.8, 8, dark, false, 0.3),
    band(0, 0.07, 0.124, 3.6, 3.66, 8, metal),
    // Top rail + holographic sight.
    box(-0.08, 0.08, 0.36, 0.41, 0.1, 1.6, dark, 0.02, 0.2),
    box(-0.11, 0.11, 0.41, 0.48, 0.75, 1.25, dark, 0.02, 0.2),
    box(-0.11, -0.085, 0.48, 0.76, 1.1, 1.2, dark, 0.01, 0.2),
    box(0.085, 0.11, 0.48, 0.76, 1.1, 1.2, dark, 0.01, 0.2),
    box(-0.11, 0.11, 0.73, 0.77, 1.1, 1.2, dark, 0.01, 0.2),
    accentBox(-0.016, 0.016, 0.6, 0.632, 1.14, 1.16, accent),
  ];
  return {
    id: 'rifle',
    parts,
    muzzle: { x: 0, y: 0.07, z: 3.82 },
    grip: { x: 0, y: -0.3, z: 0.4 },
    placement: { yaw: -0.1, pitch: 0.06, roll: 0.06, tx: 0.8, ty: -1.0, tz: 2.4 },
    focal: 1.7,
    accent,
  };
}

function railLance(accent: string): GunModel {
  const body = '#262B30';
  const plate = '#5A636A';
  const dark = '#16191C';
  const metal = '#394046';
  const parts: Part[] = [
    // Grip.
    rotateX(box(-0.14, 0.14, -1.05, 0.0, 0.05, 0.45, dark, 0.05, 0.15), 0.26, 0, 0.25),
    // Main body: dark lower, white armour upper.
    box(-0.25, 0.25, -0.28, 0.04, -0.9, 1.62, body, 0.07, 0.3),
    makePart(extrude(bevelRect(-0.27, 0.27, 0.02, 0.32, 0.1), 'z', -0.95, 1.62, 0.95), plate, false, 0.55),
    accentBox(-0.276, -0.266, 0.115, 0.14, -0.4, 1.3, accent),
    // Coil housing with three machined rings.
    cylinder(0, 0.02, 0.21, 0.19, 1.62, 2.28, 12, metal, false, 0.3),
    band(0, 0.02, 0.212, 1.72, 1.77, 12, dark),
    band(0, 0.02, 0.206, 1.9, 1.95, 12, dark),
    band(0, 0.02, 0.2, 2.08, 2.13, 12, dark),
    // Lower rail prong + its dark inner edge.
    box(-0.075, 0.075, -0.17, -0.07, 2.25, 4.3, plate, 0.025, 0.3),
    box(-0.05, 0.05, -0.072, -0.055, 2.3, 4.2, dark, 0, 0.1),
    // Thin core rod between the rails.
    cylinder(0, 0.03, 0.022, 0.022, 2.3, 4.15, 6, metal, false, 0.2),
    // Rail bridges.
    box(-0.1, 0.1, -0.19, 0.25, 3.05, 3.18, dark, 0.02, 0.2),
    box(-0.1, 0.1, -0.19, 0.25, 4.12, 4.3, dark, 0.02, 0.2),
    // Upper rail prong + dark inner edge (drawn after: it is nearer to the camera).
    box(-0.05, 0.05, 0.115, 0.132, 2.3, 4.2, dark, 0, 0.1),
    box(-0.075, 0.075, 0.13, 0.23, 2.25, 4.3, plate, 0.025, 0.3),
    // Scope: mounts, tube with a thin accent ring at the objective; the rear ring frames the dark eyepiece.
    box(-0.05, 0.05, 0.3, 0.4, 0.45, 0.62, dark, 0.01),
    box(-0.05, 0.05, 0.3, 0.4, 1.1, 1.27, dark, 0.01),
    cylinder(0, 0.5, 0.13, 0.145, 0.15, 1.5, 10, dark, false, 0.35),
    band(0, 0.5, 0.136, 0.15, 0.21, 10, metal),
    band(0, 0.5, 0.15, 1.42, 1.45, 10, accent, true),
  ];
  return {
    id: 'rail',
    parts,
    muzzle: { x: 0, y: 0.03, z: 4.32 },
    grip: { x: 0, y: -0.3, z: 0.3 },
    placement: { yaw: -0.16, pitch: 0.06, roll: 0.06, tx: 0.8, ty: -0.98, tz: 2.4 },
    focal: 1.7,
    accent,
  };
}

export function buildGunModel(id: WeaponId, accent: string): GunModel {
  if (id === 'rifle') return pulseRifle(accent);
  if (id === 'rail') return railLance(accent);
  return voltPistol(accent);
}

// ---------------------------------------------------------------------------
// Camera & projection
// ---------------------------------------------------------------------------

/** Applies the placement (rotation then translation) to a model-space point. */
export function placePoint(p: V3, pl: GunPlacement, out: V3): V3 {
  // yaw (about y)
  let x = p.x;
  let y = p.y;
  let z = p.z;
  let c = Math.cos(pl.yaw);
  let s = Math.sin(pl.yaw);
  let nx = x * c + z * s;
  let nz = -x * s + z * c;
  x = nx;
  z = nz;
  // pitch (about x)
  c = Math.cos(pl.pitch);
  s = Math.sin(pl.pitch);
  const ny = y * c - z * s;
  nz = y * s + z * c;
  y = ny;
  z = nz;
  // roll (about z)
  c = Math.cos(pl.roll);
  s = Math.sin(pl.roll);
  nx = x * c - y * s;
  const ny2 = x * s + y * c;
  out.x = nx + pl.tx;
  out.y = ny2 + pl.ty;
  out.z = z + pl.tz;
  return out;
}

/** Pin-hole projection: camera at origin looking down +z, screen y down. */
export function project(p: V3, focal: number, cx: number, cy: number, out: { x: number; y: number }): { x: number; y: number } {
  const z = p.z > 1e-3 ? p.z : 1e-3;
  out.x = cx + (focal * p.x) / z;
  out.y = cy - (focal * p.y) / z;
  return out;
}

/** Newell normal of a polygon (not normalised). */
export function faceNormal(pts: readonly V3[], out: V3): V3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  out.x = nx;
  out.y = ny;
  out.z = nz;
  return out;
}

function normalize(v: V3): V3 {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  v.x /= l;
  v.y /= l;
  v.z /= l;
  return v;
}

const LIGHT: V3 = normalize({ x: -0.55, y: 0.85, z: -0.35 });
const FOG: RGB = { r: 13, g: 15, b: 17 };

export interface GunBakeResult {
  /** Bounding box of the projected model in sprite-local CSS px (relative to the principal point). */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Projected bounds of a model (relative to the principal point at 0,0) for sprite sizing. */
export function modelBounds(model: GunModel, focal: number): GunBakeResult {
  const v: V3 = { x: 0, y: 0, z: 0 };
  const p = { x: 0, y: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const part of model.parts) {
    for (const vert of part.verts) {
      placePoint(vert, model.placement, v);
      project(v, focal, 0, 0, p);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

interface ShadedFace {
  pts: { x: number; y: number }[];
  fill: string;
  edge: string;
  emissive: boolean;
  top: boolean;
}

/** Computes visible, shaded, projected faces of a model in painter's order. */
export function shadeModel(model: GunModel, focal: number, cx: number, cy: number): ShadedFace[] {
  const out: ShadedFace[] = [];
  const n: V3 = { x: 0, y: 0, z: 0 };
  const col: RGB = { r: 0, g: 0, b: 0 };
  const accent = parseColor(model.accent);
  for (const part of model.parts) {
    const vv = part.verts.map((p) => placePoint(p, model.placement, { x: 0, y: 0, z: 0 }));
    let pcx = 0;
    let pcy = 0;
    let pcz = 0;
    for (const v of vv) {
      pcx += v.x / vv.length;
      pcy += v.y / vv.length;
      pcz += v.z / vv.length;
    }
    for (const f of part.faces) {
      const pts = f.map((i) => vv[i]);
      faceNormal(pts, n);
      normalize(n);
      let fcx = 0;
      let fcy = 0;
      let fcz = 0;
      for (const p of pts) {
        fcx += p.x / pts.length;
        fcy += p.y / pts.length;
        fcz += p.z / pts.length;
      }
      // Orient outward (parts are convex).
      if (n.x * (fcx - pcx) + n.y * (fcy - pcy) + n.z * (fcz - pcz) < 0) {
        n.x = -n.x;
        n.y = -n.y;
        n.z = -n.z;
      }
      // Back-face culling: the camera sits at the origin.
      if (n.x * fcx + n.y * fcy + n.z * fcz >= -1e-6) continue;
      const proj = pts.map((p) => project(p, focal, cx, cy, { x: 0, y: 0 }));
      let fill: string;
      if (part.emissive) {
        // Matte accent detail: flat colour, a little darker on faces turned away from the light.
        const diff = Math.max(0, n.x * LIGHT.x + n.y * LIGHT.y + n.z * LIGHT.z);
        const lit = 0.72 + 0.28 * clamp01(diff + 0.3 * -n.z);
        col.r = accent.r * lit;
        col.g = accent.g * lit;
        col.b = accent.b * lit;
        fill = `rgb(${col.r | 0},${col.g | 0},${col.b | 0})`;
      } else {
        const diff = Math.max(0, n.x * LIGHT.x + n.y * LIGHT.y + n.z * LIGHT.z);
        // Half-vector specular towards the camera.
        const vl = Math.hypot(fcx, fcy, fcz) || 1;
        const hx = LIGHT.x - fcx / vl;
        const hy = LIGHT.y - fcy / vl;
        const hz = LIGHT.z - fcz / vl;
        const hl = Math.hypot(hx, hy, hz) || 1;
        const spec = part.gloss * Math.pow(Math.max(0, (n.x * hx + n.y * hy + n.z * hz) / hl), 18);
        // Soft neutral rim on faces seen at grazing angles (matte: low specular, no coloured rim light).
        const facing = Math.abs((n.x * fcx + n.y * fcy + n.z * fcz) / vl);
        const rim = Math.pow(1 - facing, 3) * 0.3;
        const lit = 0.42 + 0.7 * diff;
        col.r = part.color.r * lit + 150 * spec + 70 * rim;
        col.g = part.color.g * lit + 150 * spec + 76 * rim;
        col.b = part.color.b * lit + 150 * spec + 80 * rim;
        // Distance fog towards the muzzle gives depth.
        const fog = clamp01((fcz - 2.2) / 4) * 0.35;
        mixRgb(col, FOG, fog, col);
        fill = `rgb(${Math.min(255, col.r) | 0},${Math.min(255, col.g) | 0},${Math.min(255, col.b) | 0})`;
      }
      out.push({
        pts: proj,
        fill,
        edge: 'rgba(8,10,12,0.6)',
        emissive: part.emissive,
        top: n.y > 0.55,
      });
    }
  }
  return out;
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly { x: number; y: number }[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
    else ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

/**
 * Bakes the gun body (all faces, shaded) into ctx. The context transform maps CSS px of the
 * sprite; `edgeWidth` is the outline width in CSS px.
 */
export function drawGunBody(ctx: CanvasRenderingContext2D, faces: readonly ShadedFace[], edgeWidth: number): void {
  ctx.lineJoin = 'round';
  for (const f of faces) {
    tracePoly(ctx, f.pts);
    ctx.fillStyle = f.fill;
    ctx.fill();
    ctx.strokeStyle = f.edge;
    ctx.lineWidth = edgeWidth;
    ctx.stroke();
    if (f.top && !f.emissive) {
      // Hairline highlight on upward faces reads as a crisp machined edge.
      ctx.strokeStyle = 'rgba(241,243,244,0.2)';
      ctx.lineWidth = edgeWidth * 0.6;
      ctx.stroke();
    }
  }
}
