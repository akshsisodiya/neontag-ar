import { describe, expect, it } from 'vitest';
import {
  azimuthOf,
  cameraBasis,
  createBasis,
  dirFromAzEl,
  elevationOf,
  fixedBasis,
  project,
  quat,
  quatFromEuler,
  quatMul,
  vec3,
  wrapDeg,
  type CameraBasis,
  type Projected,
} from '../ar/devicePose';
import {
  createPose,
  DroneField,
  DRONE_HITTABLE_WARP,
  droneSeparationDeg,
  isDroneHittable,
  MAX_SPEED,
  MIN_SEPARATION_DEG,
  RELOCATE_RANGE_DEG,
  SCREEN_INNER,
  WARP_IN_MS,
  type DroneView,
} from './drones';

const SCREEN: DroneView = { world: false, headingAz: 0, headingEl: 0, halfX: 17.6, halfY: 34.5 };
const world = (az = 0, el = 0): DroneView => ({ world: true, headingAz: az, headingEl: el, halfX: 17.6, halfY: 34.5 });
const ALL_ALIVE = [true, true, true];

function run(field: DroneField, from: number, to: number, view: DroneView, alive: boolean[] = ALL_ALIVE, step = 16): number {
  let t = from;
  while (t < to) {
    t += step;
    field.update(t, view, alive);
  }
  return t;
}

describe('DroneField', () => {
  it('is deterministic for a seed', () => {
    const a = new DroneField({ seed: 7 });
    const b = new DroneField({ seed: 7 });
    run(a, 0, 5000, SCREEN);
    run(b, 0, 5000, SCREEN);
    for (let i = 0; i < 3; i++) {
      const pa = a.poseAt(i, 5000, createPose());
      const pb = b.poseAt(i, 5000, createPose());
      expect(pa).toEqual(pb);
    }
  });

  it('starts drone 1 straight ahead (an instant target) and warps everyone in', () => {
    for (const view of [SCREEN, world(40, 5)]) {
      const field = new DroneField({ seed: 3 });
      field.update(1000, view, ALL_ALIVE);
      expect(field.drones.map((d) => d.state)).toEqual(['warping', 'warping', 'warping']);
      const p0 = field.poseAt(0, 1000, createPose());
      expect(p0.warp).toBe(0);
      run(field, 1000, 1000 + WARP_IN_MS + 20, view);
      expect(field.drones.every((d) => d.state === 'alive')).toBe(true);
      for (let t = 1500; t < 20_000; t += 250) {
        field.update(t, view, ALL_ALIVE);
        const p = field.poseAt(0, t, createPose());
        expect(Math.abs(wrapDeg(p.az - view.headingAz))).toBeLessThanOrEqual(2);
        expect(Math.abs(p.el - view.headingEl)).toBeLessThanOrEqual(2);
      }
      // The other drones start to the sides.
      const fresh = new DroneField({ seed: 3 });
      fresh.update(0, view, ALL_ALIVE);
      expect(Math.abs(wrapDeg(fresh.drones[1].baseAz - view.headingAz))).toBeGreaterThan(5);
      expect(Math.abs(wrapDeg(fresh.drones[2].baseAz - view.headingAz))).toBeGreaterThan(5);
      expect(Math.sign(wrapDeg(fresh.drones[1].baseAz - view.headingAz))).toBe(-Math.sign(wrapDeg(fresh.drones[2].baseAz - view.headingAz)));
    }
  });

  it('screen mode start: the drones do not overlap at rest (portrait and landscape, every seed)', () => {
    const landscape: DroneView = { ...SCREEN, halfX: SCREEN.halfY, halfY: SCREEN.halfX };
    for (const view of [SCREEN, landscape]) {
      for (let seed = 1; seed <= 40; seed++) {
        const field = new DroneField({ seed });
        field.update(0, view, ALL_ALIVE);
        const ds = field.drones;
        for (let i = 0; i < ds.length; i++) {
          for (let j = i + 1; j < ds.length; j++) {
            const sep = Math.hypot(ds[i].baseAz - ds[j].baseAz, ds[i].baseEl - ds[j].baseEl);
            expect(sep, `seed ${seed} drones ${i + 1}/${j + 1}`).toBeGreaterThanOrEqual(droneSeparationDeg(ds[i].dist, ds[j].dist) - 1e-6);
          }
          // Still inside the view.
          expect(Math.abs(ds[i].baseAz)).toBeLessThanOrEqual(SCREEN_INNER * view.halfX + 1e-6);
          expect(Math.abs(ds[i].baseEl)).toBeLessThanOrEqual(SCREEN_INNER * view.halfY + 1e-6);
        }
      }
    }
  });

  it('separation covers the hit shapes: about 14° at 4.5 m, more when closer', () => {
    expect(droneSeparationDeg(4.5, 4.5)).toBeGreaterThan(13);
    expect(droneSeparationDeg(3.5, 3.5)).toBeGreaterThan(droneSeparationDeg(5.5, 5.5));
  });

  it('a warping-in drone is not hittable until it is mostly there', () => {
    const field = new DroneField({ seed: 3 });
    field.update(1000, SCREEN, ALL_ALIVE);
    expect(isDroneHittable(field.poseAt(0, 1000, createPose()))).toBe(false);
    expect(isDroneHittable(field.poseAt(0, 1000 + WARP_IN_MS * (DRONE_HITTABLE_WARP - 0.05), createPose()))).toBe(false);
    expect(isDroneHittable(field.poseAt(0, 1000 + WARP_IN_MS * DRONE_HITTABLE_WARP + 1, createPose()))).toBe(true);
    run(field, 1000, 1000 + WARP_IN_MS + 20, SCREEN);
    expect(isDroneHittable(field.poseAt(0, 2000, createPose()))).toBe(true);
  });

  it('screen mode: patrols (dashes included) stay inside the inner part of the view for a minute', () => {
    const field = new DroneField({ seed: 11 });
    const alive = [true, true, true];
    let t = 0;
    for (; t < 60_000; t += 16) {
      field.update(t, SCREEN, alive);
      for (let i = 0; i < 3; i++) {
        const p = field.poseAt(i, t, createPose());
        expect(Math.abs(p.az)).toBeLessThanOrEqual(SCREEN_INNER * SCREEN.halfX + 1e-6);
        expect(Math.abs(p.el)).toBeLessThanOrEqual(SCREEN_INNER * SCREEN.halfY + 1e-6);
      }
    }
    // Drones 2 and 3 actually move around (dashes): their base changed.
    const moved = field.drones.slice(1).some((d) => d.nextDashAt > 6);
    expect(moved).toBe(true);
  });

  it('follows the authority: dead → destroyed, revived → relocated with a new life and a warp-in', () => {
    const field = new DroneField({ seed: 5 });
    const view = world(10, 0);
    let t = run(field, 0, 1000, view);
    const before = { ...field.drones[1] };
    const alive = [true, false, true];
    t = run(field, t, t + 500, view, alive);
    expect(field.drones[1].state).toBe('destroyed');
    expect(field.drones[1].life).toBe(0);
    t += 16;
    field.update(t, view, ALL_ALIVE);
    const d = field.drones[1];
    expect(d.state).toBe('warping');
    expect(d.life).toBe(1);
    expect(d.warpT0).toBe(t);
    expect(d.baseAz === before.baseAz && d.baseEl === before.baseEl).toBe(false);
    expect(Math.abs(wrapDeg(d.baseAz - view.headingAz))).toBeLessThanOrEqual(RELOCATE_RANGE_DEG);
    // Not on top of another drone.
    for (const o of field.drones) {
      if (o === d) continue;
      expect(Math.hypot(wrapDeg(o.baseAz - d.baseAz), o.baseEl - d.baseEl)).toBeGreaterThanOrEqual(MIN_SEPARATION_DEG);
    }
    run(field, t, t + WARP_IN_MS + 20, view);
    expect(d.state).toBe('alive');
  });

  it('a relocated drone 1 is no longer pinned to the centre', () => {
    const field = new DroneField({ seed: 9 });
    let t = run(field, 0, 600, SCREEN);
    expect(field.drones[0].pinned).toBe(true);
    t = run(field, t, t + 100, SCREEN, [false, true, true]);
    field.update(t + 16, SCREEN, ALL_ALIVE);
    expect(field.drones[0].pinned).toBe(false);
  });

  it('honours the spawn filter (e.g. a real person in view)', () => {
    const rejected: Array<[number, number]> = [];
    const field = new DroneField({
      seed: 2,
      rejectSpawn: (az, el) => {
        const r = az > 0; // "a person on the right half"
        if (r) rejected.push([az, el]);
        return r;
      },
    });
    let t = run(field, 0, 600, SCREEN);
    for (let k = 0; k < 10; k++) {
      t = run(field, t, t + 50, SCREEN, [false, true, true]);
      t = run(field, t, t + 20, SCREEN);
      expect(field.drones[0].baseAz).toBeLessThanOrEqual(0);
    }
    expect(rejected.length).toBeGreaterThan(0);
  });

  it('switching frames (heading model) keeps every drone where it is on screen', () => {
    const field = new DroneField({ seed: 4 });
    const t = run(field, 0, 3000, SCREEN);
    const before = field.drones.map((_, i) => field.poseAt(i, t, createPose()));
    const view = world(123, 0);
    field.update(t, view, ALL_ALIVE);
    expect(field.isWorld).toBe(true);
    for (let i = 0; i < 3; i++) {
      const p = field.poseAt(i, t, createPose());
      // Level camera: same offset from the view centre as before.
      expect(Math.abs(wrapDeg(p.az - view.headingAz - before[i].az))).toBeLessThan(1e-6);
      expect(Math.abs(p.el - before[i].el)).toBeLessThan(1e-6);
    }
  });

  describe('switching frames with a real camera pose (roll and pitch)', () => {
    const F = 614;
    const W = 390;
    const H = 844;
    /** Upright portrait camera turned by `yaw`, pitched by `pitch` and rolled by `roll` around its viewing axis. */
    function phoneBasis(yaw: number, pitch: number, roll: number): CameraBasis {
      const q = quatFromEuler(yaw, 90 + pitch, 0, quat());
      const r = (-roll * Math.PI) / 360;
      quatMul(q, { x: 0, y: 0, z: Math.sin(r), w: Math.cos(r) }, q);
      return cameraBasis(q, 0, createBasis());
    }
    function screenPoints(field: DroneField, t: number, basis: CameraBasis): Projected[] {
      return field.drones.map((_, i) => {
        const p = field.poseAt(i, t, createPose());
        const out: Projected = { x: NaN, y: NaN, depth: 0 };
        project(basis, dirFromAzEl(p.az, p.el, vec3()), F, W / 2, H / 2, out);
        return out;
      });
    }
    function viewFor(basis: CameraBasis, isWorld: boolean): DroneView {
      return {
        world: isWorld,
        headingAz: isWorld ? azimuthOf(basis.fwd) : 0,
        headingEl: isWorld ? elevationOf(basis.fwd) : 0,
        halfX: (Math.atan(W / 2 / F) * 180) / Math.PI,
        halfY: (Math.atan(H / 2 / F) * 180) / Math.PI,
        basis,
      };
    }

    for (const [pitch, roll] of [
      [0, 0],
      [40, 0],
      [-30, 0],
      [0, 15],
      [0, 30],
      [-25, 20],
    ] as const) {
      it(`pitch ${pitch}°, roll ${roll}°: no drone moves on screen, world → screen → world`, () => {
        const field = new DroneField({ seed: 4 });
        const cam = phoneBasis(37, pitch, roll);
        const fixed = fixedBasis(createBasis());
        let t = run(field, 0, 3000, viewFor(cam, true));
        const amps = field.drones.map((d) => [d.ampAz, d.ampEl]);
        const a = screenPoints(field, t, cam);
        // The sensor drops out: fixed basis from now on.
        field.update(t, viewFor(fixed, false), ALL_ALIVE);
        expect(field.isWorld).toBe(false);
        const b = screenPoints(field, t, fixed);
        for (let i = 0; i < 3; i++) {
          if (!(a[i].depth > 0.05)) continue;
          expect(Math.hypot(b[i].x - a[i].x, b[i].y - a[i].y)).toBeLessThan(0.5);
        }
        // No new random patrol: amplitudes are kept (at most clamped to the screen-mode range).
        field.drones.forEach((d, i) => {
          expect(d.ampAz).toBeLessThanOrEqual(amps[i][0] + 1e-9);
          expect(d.ampEl).toBeLessThanOrEqual(amps[i][1] + 1e-9);
        });
        t = run(field, t, t + 1500, viewFor(fixed, false));
        // Sensor back, phone held the same way.
        const c = screenPoints(field, t, fixed);
        field.update(t, viewFor(cam, true), ALL_ALIVE);
        expect(field.isWorld).toBe(true);
        const d2 = screenPoints(field, t, cam);
        for (let i = 0; i < 3; i++) expect(Math.hypot(d2[i].x - c[i].x, d2[i].y - c[i].y)).toBeLessThan(0.5);
      });
    }

    it('a drone outside the view after the switch to screen mode glides back in (no jump)', () => {
      const field = new DroneField({ seed: 4 });
      const cam = phoneBasis(0, 0, 0);
      let t = run(field, 0, 1000, viewFor(cam, true));
      // Turn away: the drones are now off to the left of the view.
      const away = phoneBasis(-80, 10, 12);
      t = run(field, t, t + 200, viewFor(away, true));
      const view = viewFor(fixedBasis(createBasis()), false);
      field.update(t, view, ALL_ALIVE);
      t = run(field, t, t + 3000, view);
      for (let i = 0; i < 3; i++) {
        const p = field.poseAt(i, t, createPose());
        expect(Math.abs(p.az)).toBeLessThanOrEqual(SCREEN_INNER * view.halfX + 1e-6);
        expect(Math.abs(p.el)).toBeLessThanOrEqual(SCREEN_INNER * view.halfY + 1e-6);
      }
    });
  });

  it('reanchor shifts the group; recenter puts its circular mean at the heading', () => {
    const field = new DroneField({ seed: 8 });
    const t = run(field, 0, 1000, world(170, 0));
    const az0 = field.drones.map((d) => d.baseAz);
    field.reanchor(20);
    field.drones.forEach((d, i) => expect(wrapDeg(d.baseAz - az0[i] - 20)).toBeCloseTo(0, 9));
    field.recenter(-90);
    let sx = 0;
    let sy = 0;
    for (const d of field.drones) {
      sx += Math.sin((d.baseAz * Math.PI) / 180);
      sy += Math.cos((d.baseAz * Math.PI) / 180);
    }
    expect((Math.atan2(sx, sy) * 180) / Math.PI).toBeCloseTo(-90, 6);
    expect(t).toBeGreaterThan(0);
  });

  it('speeds up with kills, capped', () => {
    const field = new DroneField();
    field.setKills(0);
    expect(field.speedFactor).toBe(1);
    field.setKills(5);
    expect(field.speedFactor).toBeCloseTo(1.4, 9);
    field.setKills(1000);
    expect(field.speedFactor).toBe(MAX_SPEED);
  });

  it('banks towards the direction of motion, within limits', () => {
    const field = new DroneField({ seed: 1 });
    let t = 0;
    let maxBank = 0;
    for (; t < 20_000; t += 16) {
      field.update(t, world(), ALL_ALIVE);
      const p = field.poseAt(1, t, createPose());
      maxBank = Math.max(maxBank, Math.abs(p.bank));
      expect(Math.abs(p.bank)).toBeLessThanOrEqual(0.35);
    }
    expect(maxBank).toBeGreaterThan(0.02);
  });

  it('supports another drone count, including none', () => {
    expect(new DroneField({ count: 0 }).drones).toHaveLength(0);
    const f = new DroneField({ count: 5 });
    expect(f.drones.map((d) => d.name)).toEqual(['DRONE 1', 'DRONE 2', 'DRONE 3', 'DRONE 4', 'DRONE 5']);
    expect(f.drones.map((d) => d.playerId)).toEqual(['drone-1', 'drone-2', 'drone-3', 'drone-4', 'drone-5']);
  });
});
