// Device orientation → camera pose → screen projection, for world-locked practice drones (SPEC §5.10, ADR-0031).
//
// Frames (W3C DeviceOrientation): earth X = east, Y = north (arbitrary for the relative `deviceorientation`
// source), Z = up. Device x = right, y = top, z = out of the screen towards the user, in the device's natural
// (portrait) orientation. `deviceorientation` reports α, β, γ as intrinsic Z-X'-Y'' Euler angles, so the
// device → earth rotation is R = Rz(α)·Rx(β)·Ry(γ). It is kept as a quaternion: β ≈ 90° (the upright AR pose)
// is the gimbal singularity of these Euler angles, where α and γ jump while the rotation itself stays
// continuous, so poses are only ever interpolated as quaternions, never as angles.
//
// Pure module (no DOM). The per-frame functions write into caller-owned `out` objects (no allocation).

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** Camera axes in earth coordinates: screen right, screen up, and the viewing direction (out of the back camera). */
export interface CameraBasis {
  right: Vec3;
  up: Vec3;
  fwd: Vec3;
}

/** A projected point: screen position (CSS px) and the depth factor along the viewing direction (cos of the angle). */
export interface Projected {
  x: number;
  y: number;
  depth: number;
}

/** Horizontal field of view along the camera frame's LONG side (degrees). No web API reports it: estimates. */
export const FOV_IPHONE_DEG = 69;
export const FOV_DEFAULT_DEG = 68;
/** Directions closer than this to the image plane (cos of the angle to the viewing direction) count as behind. */
export const MIN_DEPTH = 0.05;

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function quat(): Quat {
  return { x: 0, y: 0, z: 0, w: 1 };
}

export function createBasis(): CameraBasis {
  return { right: vec3(1, 0, 0), up: vec3(0, 0, 1), fwd: vec3(0, 1, 0) };
}

/** The fixed basis used without motion sensors: looking north, level (drones then move on the screen only). */
export function fixedBasis(out: CameraBasis): CameraBasis {
  setVec(out.right, 1, 0, 0);
  setVec(out.up, 0, 0, 1);
  setVec(out.fwd, 0, 1, 0);
  return out;
}

function setVec(v: Vec3, x: number, y: number, z: number): void {
  v.x = x;
  v.y = y;
  v.z = z;
}

/** Hamilton product a·b into out (out may alias a or b). */
export function quatMul(a: Quat, b: Quat, out: Quat): Quat {
  const ax = a.x, ay = a.y, az = a.z, aw = a.w;
  const bx = b.x, by = b.y, bz = b.z, bw = b.w;
  out.x = aw * bx + ax * bw + ay * bz - az * by;
  out.y = aw * by - ax * bz + ay * bw + az * bx;
  out.z = aw * bz + ax * by - ay * bx + az * bw;
  out.w = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** Device → earth rotation for `deviceorientation` angles (degrees): R = Rz(α)·Rx(β)·Ry(γ). */
export function quatFromEuler(alphaDeg: number, betaDeg: number, gammaDeg: number, out: Quat): Quat {
  const a = alphaDeg * D2R * 0.5;
  const b = betaDeg * D2R * 0.5;
  const g = gammaDeg * D2R * 0.5;
  const sa = Math.sin(a), ca = Math.cos(a);
  const sb = Math.sin(b), cb = Math.cos(b);
  const sg = Math.sin(g), cg = Math.cos(g);
  // qz(α)·qx(β) = (ca·sb, sa·sb, sa·cb, ca·cb), then ·qy(γ) = (0, sg, 0, cg).
  const x1 = ca * sb, y1 = sa * sb, z1 = sa * cb, w1 = ca * cb;
  out.x = x1 * cg - z1 * sg;
  out.y = w1 * sg + y1 * cg;
  out.z = x1 * sg + z1 * cg;
  out.w = w1 * cg - y1 * sg;
  return out;
}

/** Rotates v by unit quaternion q into out (out may alias v). */
export function rotateVec(q: Quat, v: Vec3, out: Vec3): Vec3 {
  const vx = v.x, vy = v.y, vz = v.z;
  // t = 2·(q.xyz × v); v' = v + w·t + q.xyz × t
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);
  out.x = vx + q.w * tx + (q.y * tz - q.z * ty);
  out.y = vy + q.w * ty + (q.z * tx - q.x * tz);
  out.z = vz + q.w * tz + (q.x * ty - q.y * tx);
  return out;
}

/** Normalised linear interpolation between unit quaternions (shortest arc). */
export function nlerp(a: Quat, b: Quat, t: number, out: Quat): Quat {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  const s = dot < 0 ? -1 : 1;
  const k = 1 - t;
  const x = a.x * k + b.x * t * s;
  const y = a.y * k + b.y * t * s;
  const z = a.z * k + b.z * t * s;
  const w = a.w * k + b.w * t * s;
  const n = Math.hypot(x, y, z, w) || 1;
  out.x = x / n;
  out.y = y / n;
  out.z = z / n;
  out.w = w / n;
  return out;
}

/** Screen orientation angle normalised to 0 / 90 / 180 / 270 (accepts -90, 450, …). */
export function normalizeScreenAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const q = Math.round(angle / 90) * 90;
  return ((q % 360) + 360) % 360;
}

const tmpV = vec3();

/**
 * Back-camera basis for a device rotation and a screen orientation angle θ (`screen.orientation.angle`): the
 * screen axes in the device frame are rotated by −θ, i.e. screen right = (cos θ, −sin θ, 0) and
 * screen up = (sin θ, cos θ, 0); the camera looks along device −z.
 */
export function cameraBasis(q: Quat, screenAngleDeg: number, out: CameraBasis): CameraBasis {
  const th = normalizeScreenAngle(screenAngleDeg) * D2R;
  const c = Math.round(Math.cos(th));
  const s = Math.round(Math.sin(th));
  setVec(tmpV, c, -s, 0);
  rotateVec(q, tmpV, out.right);
  setVec(tmpV, s, c, 0);
  rotateVec(q, tmpV, out.up);
  setVec(tmpV, 0, 0, -1);
  rotateVec(q, tmpV, out.fwd);
  return out;
}

/** Unit direction for an azimuth (clockwise from +Y / north) and elevation, in degrees. */
export function dirFromAzEl(azDeg: number, elDeg: number, out: Vec3): Vec3 {
  const az = azDeg * D2R;
  const el = elDeg * D2R;
  const ce = Math.cos(el);
  out.x = Math.sin(az) * ce;
  out.y = Math.cos(az) * ce;
  out.z = Math.sin(el);
  return out;
}

/** Azimuth (degrees, clockwise from north, in (-180, 180]) of a direction. */
export function azimuthOf(v: Vec3): number {
  return Math.atan2(v.x, v.y) * R2D;
}

/** Elevation (degrees) of a direction. */
export function elevationOf(v: Vec3): number {
  const n = Math.hypot(v.x, v.y, v.z) || 1;
  return Math.asin(Math.max(-1, Math.min(1, v.z / n))) * R2D;
}

/** Wraps an angle in degrees into (-180, 180]. */
export function wrapDeg(a: number): number {
  let r = a % 360;
  if (r <= -180) r += 360;
  else if (r > 180) r -= 360;
  return r;
}

/**
 * Focal length in CSS px of the displayed camera image: half the frame's long side over tan(hfov / 2), times the
 * displayed CSS px per camera pixel (object-fit cover scale × digital zoom, `Viewport.pxPerVideoPx`), so the scope
 * zoom is included. The long side is used because phones deliver frames rotated to the UI orientation.
 */
export function focalPx(videoW: number, videoH: number, pxPerVideoPx: number, hfovLongDeg: number): number {
  const long = Math.max(videoW, videoH, 1);
  const fov = Math.max(10, Math.min(150, Number.isFinite(hfovLongDeg) ? hfovLongDeg : FOV_DEFAULT_DEG));
  return (long / 2 / Math.tan((fov * D2R) / 2)) * (pxPerVideoPx > 0 ? pxPerVideoPx : 1);
}

/** Pinhole projection of a direction. Returns false (out untouched except depth) when it is behind the camera. */
export function project(basis: CameraBasis, dir: Vec3, f: number, cx: number, cy: number, out: Projected): boolean {
  const xc = dir.x * basis.right.x + dir.y * basis.right.y + dir.z * basis.right.z;
  const yc = dir.x * basis.up.x + dir.y * basis.up.y + dir.z * basis.up.z;
  const zc = dir.x * basis.fwd.x + dir.y * basis.fwd.y + dir.z * basis.fwd.z;
  out.depth = zc;
  if (zc <= MIN_DEPTH) return false;
  out.x = cx + (f * xc) / zc;
  out.y = cy - (f * yc) / zc;
  return true;
}

/** Camera-space components of a direction (screen right, screen up, forward) into out (x, y, z). */
export function toCamera(basis: CameraBasis, dir: Vec3, out: Vec3): Vec3 {
  const x = dir.x * basis.right.x + dir.y * basis.right.y + dir.z * basis.right.z;
  const y = dir.x * basis.up.x + dir.y * basis.up.y + dir.z * basis.up.z;
  const z = dir.x * basis.fwd.x + dir.y * basis.fwd.y + dir.z * basis.fwd.z;
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}

/** Copies a camera basis into out. */
export function copyBasis(src: CameraBasis, out: CameraBasis): CameraBasis {
  setVec(out.right, src.right.x, src.right.y, src.right.z);
  setVec(out.up, src.up.x, src.up.y, src.up.z);
  setVec(out.fwd, src.fwd.x, src.fwd.y, src.fwd.z);
  return out;
}

/** A camera looking along (azimuth, elevation) with no roll (screen right stays horizontal). */
export function basisFromHeading(azDeg: number, elDeg: number, out: CameraBasis): CameraBasis {
  const az = azDeg * D2R;
  const el = elDeg * D2R;
  const sa = Math.sin(az), ca = Math.cos(az);
  const se = Math.sin(el), ce = Math.cos(el);
  setVec(out.fwd, sa * ce, ca * ce, se);
  setVec(out.right, ca, -sa, 0);
  // up = right × fwd
  setVec(out.up, -sa * se, -ca * se, ce);
  return out;
}

/**
 * Re-expresses a direction seen through camera `from` as the direction that appears at the SAME screen point
 * through camera `to` (a pure rotation: the focal length cancels). Used when the drones change frame, so they do
 * not move on screen whatever the roll or pitch of the phone. out may alias dir.
 */
export function reframe(from: CameraBasis, to: CameraBasis, dir: Vec3, out: Vec3): Vec3 {
  const a = dir.x * from.right.x + dir.y * from.right.y + dir.z * from.right.z;
  const b = dir.x * from.up.x + dir.y * from.up.y + dir.z * from.up.z;
  const c = dir.x * from.fwd.x + dir.y * from.fwd.y + dir.z * from.fwd.z;
  out.x = to.right.x * a + to.up.x * b + to.fwd.x * c;
  out.y = to.right.y * a + to.up.y * b + to.fwd.y * c;
  out.z = to.right.z * a + to.up.z * b + to.fwd.z * c;
  return out;
}

/** Inverse of project(): the unit direction seen at screen point (x, y). */
export function unproject(basis: CameraBasis, x: number, y: number, f: number, cx: number, cy: number, out: Vec3): Vec3 {
  const a = (x - cx) / f;
  const b = -(y - cy) / f;
  const dx = basis.right.x * a + basis.up.x * b + basis.fwd.x;
  const dy = basis.right.y * a + basis.up.y * b + basis.fwd.y;
  const dz = basis.right.z * a + basis.up.z * b + basis.fwd.z;
  const n = Math.hypot(dx, dy, dz) || 1;
  out.x = dx / n;
  out.y = dy / n;
  out.z = dz / n;
  return out;
}

/**
 * Ring buffer of timestamped orientation samples (preallocated; push() does not allocate). sampleAt() reads the
 * pose at an earlier time with nlerp between the neighbouring samples: the camera image lags the motion sensor,
 * so the game reads the pose `latency` ms in the past to keep drones from leading the video while turning.
 */
export class PoseBuffer {
  private readonly t: Float64Array;
  private readonly q: Quat[];
  private head = 0;
  private count = 0;

  constructor(readonly capacity = 32) {
    this.t = new Float64Array(capacity);
    this.q = [];
    for (let i = 0; i < capacity; i++) this.q.push(quat());
  }

  get size(): number {
    return this.count;
  }

  /** Time of the newest sample (NaN when empty). */
  get latestTime(): number {
    return this.count === 0 ? NaN : this.t[(this.head - 1 + this.capacity) % this.capacity];
  }

  push(time: number, alphaDeg: number, betaDeg: number, gammaDeg: number): void {
    quatFromEuler(alphaDeg, betaDeg, gammaDeg, this.q[this.head]);
    this.advance(time);
  }

  /** The same for a sensor that already gives a unit quaternion (native app). */
  pushQuat(time: number, x: number, y: number, z: number, w: number): void {
    const q = this.q[this.head];
    q.x = x;
    q.y = y;
    q.z = z;
    q.w = w;
    this.advance(time);
  }

  private advance(time: number): void {
    const i = this.head;
    this.t[i] = time;
    this.head = (i + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
  }

  /** Orientation at `time` (clamped to the buffered range). False when empty. */
  sampleAt(time: number, out: Quat): boolean {
    const n = this.count;
    if (n === 0) return false;
    const cap = this.capacity;
    const newest = (this.head - 1 + cap) % cap;
    if (time >= this.t[newest] || n === 1) return copyQuat(this.q[newest], out);
    // Walk back from the newest sample to the first one at or before `time`.
    let later = newest;
    for (let k = 1; k < n; k++) {
      const i = (newest - k + cap) % cap;
      if (this.t[i] <= time) {
        const t0 = this.t[i];
        const t1 = this.t[later];
        const span = t1 - t0;
        return !!nlerp(this.q[i], this.q[later], span > 0 ? (time - t0) / span : 1, out);
      }
      later = i;
    }
    return copyQuat(this.q[later], out); // older than every sample: the oldest one
  }
}

function copyQuat(src: Quat, out: Quat): boolean {
  out.x = src.x;
  out.y = src.y;
  out.z = src.z;
  out.w = src.w;
  return true;
}
