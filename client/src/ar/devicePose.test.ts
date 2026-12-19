import { describe, expect, it } from 'vitest';
import {
  azimuthOf,
  cameraBasis,
  createBasis,
  dirFromAzEl,
  elevationOf,
  fixedBasis,
  focalPx,
  normalizeScreenAngle,
  PoseBuffer,
  project,
  quat,
  quatFromEuler,
  quatMul,
  rotateVec,
  unproject,
  vec3,
  wrapDeg,
  type CameraBasis,
  type Quat,
  type Vec3,
} from './devicePose';

function expectVec(v: Vec3, x: number, y: number, z: number, eps = 1e-9): void {
  expect(Math.abs(v.x - x)).toBeLessThan(eps);
  expect(Math.abs(v.y - y)).toBeLessThan(eps);
  expect(Math.abs(v.z - z)).toBeLessThan(eps);
}

function basisFor(alpha: number, beta: number, gamma: number, screen = 0): CameraBasis {
  return cameraBasis(quatFromEuler(alpha, beta, gamma, quat()), screen, createBasis());
}

/** Same rotation (q and -q are equivalent). */
function sameRotation(a: Quat, b: Quat): number {
  return Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
}

describe('device orientation → camera basis', () => {
  it('flat, screen up (0, 0, 0): the back camera looks down', () => {
    const b = basisFor(0, 0, 0);
    expectVec(b.fwd, 0, 0, -1);
    expectVec(b.up, 0, 1, 0);
    expectVec(b.right, 1, 0, 0);
  });

  it('upright portrait (0, 90, 0): looks north, up is up, right is east', () => {
    const b = basisFor(0, 90, 0);
    expectVec(b.fwd, 0, 1, 0);
    expectVec(b.up, 0, 0, 1);
    expectVec(b.right, 1, 0, 0);
  });

  it('α turns counter-clockwise seen from above: α = 90 looks west (azimuth -90)', () => {
    const b = basisFor(90, 90, 0);
    expectVec(b.fwd, -1, 0, 0);
    expect(azimuthOf(b.fwd)).toBeCloseTo(-90, 9);
  });

  it('landscape (screen angle 90, top of the device to the left): screen axes follow the screen', () => {
    // Upright portrait, then rotated 90° about the device's own z axis (counter-clockwise as the user sees it).
    const q = quatMul(quatFromEuler(0, 90, 0, quat()), quatFromEuler(90, 0, 0, quat()), quat());
    const b = cameraBasis(q, 90, createBasis());
    expectVec(b.fwd, 0, 1, 0);
    expectVec(b.up, 0, 0, 1);
    expectVec(b.right, 1, 0, 0);
    // The same pose read with the portrait angle would tilt the view by 90°.
    const wrong = cameraBasis(q, 0, createBasis());
    expectVec(wrong.up, -1, 0, 0);
  });

  it('screen angles 180 / 270 flip and rotate the axes', () => {
    const b180 = basisFor(0, 90, 0, 180);
    expectVec(b180.up, 0, 0, -1);
    expectVec(b180.right, -1, 0, 0);
    const b270 = basisFor(0, 90, 0, -90);
    expectVec(b270.right, 0, 0, 1);
    expectVec(b270.up, -1, 0, 0);
  });

  it('is continuous through the β = 90° singularity: equivalent Euler triples give the same rotation', () => {
    const a = quatFromEuler(30, 80, 10, quat());
    const b = quatFromEuler(210, 100, 190, quat());
    expect(sameRotation(a, b)).toBeCloseTo(1, 9);
    const f1 = basisFor(30, 89.9, 10).fwd;
    const f2 = basisFor(30, 90.1, 10).fwd;
    expect(Math.hypot(f1.x - f2.x, f1.y - f2.y, f1.z - f2.z)).toBeLessThan(5e-3);
  });

  it('rotateVec keeps unit length', () => {
    const q = quatFromEuler(123, 45, -67, quat());
    const v = rotateVec(q, vec3(0.6, 0, 0.8), vec3());
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 12);
  });
});

describe('angles', () => {
  it('normalises screen angles', () => {
    expect(normalizeScreenAngle(0)).toBe(0);
    expect(normalizeScreenAngle(-90)).toBe(270);
    expect(normalizeScreenAngle(450)).toBe(90);
    expect(normalizeScreenAngle(179)).toBe(180);
    expect(normalizeScreenAngle(Number.NaN)).toBe(0);
  });

  it('wraps degrees into (-180, 180]', () => {
    expect(wrapDeg(190)).toBe(-170);
    expect(wrapDeg(-190)).toBe(170);
    expect(wrapDeg(180)).toBe(180);
    expect(wrapDeg(-180)).toBe(180);
    expect(wrapDeg(721)).toBe(1);
  });

  it('azimuth / elevation round trip', () => {
    for (const [az, el] of [
      [0, 0],
      [35, 10],
      [-120, -20],
      [179, 45],
    ]) {
      const d = dirFromAzEl(az, el, vec3());
      expect(azimuthOf(d)).toBeCloseTo(az, 9);
      expect(elevationOf(d)).toBeCloseTo(el, 9);
    }
  });
});

describe('projection', () => {
  const f = 600;
  const cx = 200;
  const cy = 400;

  it('the viewing direction lands on the screen centre', () => {
    const b = fixedBasis(createBasis());
    const out = { x: 0, y: 0, depth: 0 };
    expect(project(b, dirFromAzEl(0, 0, vec3()), f, cx, cy, out)).toBe(true);
    expect(out.x).toBeCloseTo(cx, 9);
    expect(out.y).toBeCloseTo(cy, 9);
    expect(out.depth).toBeCloseTo(1, 9);
  });

  it('a direction θ to the right lands at cx + f·tanθ; up is up on screen', () => {
    const b = fixedBasis(createBasis());
    const out = { x: 0, y: 0, depth: 0 };
    project(b, dirFromAzEl(10, 0, vec3()), f, cx, cy, out);
    expect(out.x).toBeCloseTo(cx + f * Math.tan((10 * Math.PI) / 180), 6);
    expect(out.y).toBeCloseTo(cy, 6);
    project(b, dirFromAzEl(0, 5, vec3()), f, cx, cy, out);
    expect(out.y).toBeLessThan(cy);
  });

  it('turning the phone left moves a fixed direction right on screen', () => {
    const dir = dirFromAzEl(0, 0, vec3());
    const out = { x: 0, y: 0, depth: 0 };
    project(basisFor(10, 90, 0), dir, f, cx, cy, out);
    expect(out.x).toBeCloseTo(cx + f * Math.tan((10 * Math.PI) / 180), 6);
  });

  it('directions behind the camera are not projected', () => {
    const b = fixedBasis(createBasis());
    const out = { x: -1, y: -1, depth: 0 };
    expect(project(b, dirFromAzEl(180, 0, vec3()), f, cx, cy, out)).toBe(false);
    expect(project(b, dirFromAzEl(90, 0, vec3()), f, cx, cy, out)).toBe(false);
    expect(out.depth).toBeLessThan(0.05);
  });

  it('zoom (a doubled focal length) doubles the offsets from the centre', () => {
    const b = fixedBasis(createBasis());
    const d = dirFromAzEl(7, -3, vec3());
    const o1 = { x: 0, y: 0, depth: 0 };
    const o2 = { x: 0, y: 0, depth: 0 };
    project(b, d, f, cx, cy, o1);
    project(b, d, 2 * f, cx, cy, o2);
    expect(o2.x - cx).toBeCloseTo(2 * (o1.x - cx), 9);
    expect(o2.y - cy).toBeCloseTo(2 * (o1.y - cy), 9);
  });

  it('unproject inverts project', () => {
    const b = basisFor(40, 75, -12, 0);
    const out = { x: 0, y: 0, depth: 0 };
    const d = vec3();
    unproject(b, 300, 120, f, cx, cy, d);
    expect(project(b, d, f, cx, cy, out)).toBe(true);
    expect(out.x).toBeCloseTo(300, 6);
    expect(out.y).toBeCloseTo(120, 6);
  });

  it('focal length uses the frame long side, the cover scale and the zoom', () => {
    // 720x1280 camera frame on a 390x844 portrait screen: cover scale = max(390/720, 844/1280).
    const cover = Math.max(390 / 720, 844 / 1280);
    const f69 = focalPx(720, 1280, cover, 69);
    expect(f69).toBeCloseTo((640 / Math.tan((34.5 * Math.PI) / 180)) * cover, 6);
    expect(f69).toBeGreaterThan(600);
    expect(f69).toBeLessThan(630);
    expect(focalPx(720, 1280, cover * 1.5, 69)).toBeCloseTo(f69 * 1.5, 6);
    expect(focalPx(1280, 720, cover, 69)).toBeCloseTo(f69, 6);
  });
});

describe('PoseBuffer', () => {
  it('interpolates between samples (nlerp) and clamps outside the buffered range', () => {
    const buf = new PoseBuffer(8);
    const out = quat();
    expect(buf.sampleAt(0, out)).toBe(false);
    buf.push(100, 0, 90, 0);
    buf.push(200, 20, 90, 0);
    expect(buf.sampleAt(150, out)).toBe(true);
    expect(sameRotation(out, quatFromEuler(10, 90, 0, quat()))).toBeCloseTo(1, 6);
    buf.sampleAt(500, out);
    expect(sameRotation(out, quatFromEuler(20, 90, 0, quat()))).toBeCloseTo(1, 9);
    buf.sampleAt(0, out);
    expect(sameRotation(out, quatFromEuler(0, 90, 0, quat()))).toBeCloseTo(1, 9);
  });

  it('keeps only the newest `capacity` samples', () => {
    const buf = new PoseBuffer(4);
    for (let i = 0; i < 10; i++) buf.push(i * 10, i, 90, 0);
    expect(buf.size).toBe(4);
    expect(buf.latestTime).toBe(90);
    const out = quat();
    buf.sampleAt(0, out); // older than the oldest kept sample (60): the oldest one
    expect(sameRotation(out, quatFromEuler(6, 90, 0, quat()))).toBeCloseTo(1, 9);
    buf.clear();
    expect(buf.size).toBe(0);
  });
});
