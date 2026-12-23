// Practice drone simulation (SPEC §7.3, ADR-0031): virtual targets for practice in an empty room.
//
// Each drone is a direction (azimuth / elevation, degrees) plus a distance. Two frames:
//  - world mode (motion sensors active): az / el are earth directions, so drones stay put in the room while the
//    phone turns (the game projects them through the camera pose);
//  - screen mode (no sensors, sensors denied, front camera): the camera basis is fixed (looking north, level), so
//    az / el are simply angles from the screen centre and drones patrol inside the view.
// Switching frames keeps every drone where it is on screen: its current direction is taken through the camera basis
// of the previous update to a screen point and back through the new basis (reframe(): roll and pitch included), and
// its patrol keeps its amplitudes (only clamped to the new frame's range; a drone outside the view after a switch to
// screen mode glides back in with a dash instead of jumping).
//
// Health, hits, kills and respawn timing belong to PracticeAuthority (drones are virtual dummies there); this
// module only follows the authority: a drone the authority reports dead disappears, and when the authority revives
// it, it reappears somewhere else with a warp-in (and a new `life`, so effects of the old one do not carry over).
//
// Pure: injected clock values and a seeded Rng; no allocation in update() / poseAt().

import { Rng } from '../fx/rng';
import { ARM_R, ARM_TO } from './droneBody';
import {
  azimuthOf,
  basisFromHeading,
  copyBasis,
  createBasis,
  dirFromAzEl,
  elevationOf,
  fixedBasis,
  reframe,
  vec3,
  wrapDeg,
  type CameraBasis,
} from '../ar/devicePose';

export const DRONE_COUNT = 3;
export const DRONE_MAX_HEALTH = 60;
export const DRONE_COLOR = '#E5867A';
/** Physical radius used for the apparent size (hull width = 2 · f · R / distance). */
export const DRONE_RADIUS_M = 0.3;
export const DRONE_DIST_MIN = 3.5;
export const DRONE_DIST_MAX = 5.5;
export const WARP_IN_MS = 450;
/** Minimum angular separation between drones when one relocates (world mode; at least droneSeparationDeg()). */
export const MIN_SEPARATION_DEG = 14;
/** Spacing between two drones' bases, in multiples of the sum of their hit-shape half widths. */
export const SEPARATION_FACTOR = 1.1;
/** Relocation range around the current heading in world mode. */
export const RELOCATE_RANGE_DEG = 70;
/** Fraction of the half field of view that fallback (screen mode) patrols stay inside. */
export const SCREEN_INNER = 0.8;
/** Speed-up per kill, capped. */
export const SPEED_PER_KILL = 0.08;
export const MAX_SPEED = 2;

export type DroneState = 'warping' | 'alive' | 'destroyed';

export interface Drone {
  readonly slot: number;
  /** PracticeAuthority player id ("drone-<n>"). */
  readonly playerId: string;
  /** "DRONE n". */
  readonly name: string;
  /** Increments on every respawn (the game derives a new track id from it). */
  life: number;
  state: DroneState;
  warpT0: number;
  baseAz: number;
  baseEl: number;
  dist: number;
  ampAz: number;
  ampEl: number;
  /** Angular frequency of the patrol (rad per simulated second). */
  omega: number;
  phase: number;
  phase2: number;
  /** Phase of the small hover bob (never reset, so a patrol restart does not move the drone). */
  bobPhase: number;
  /** Screen mode: the base glides from (fromAz, fromEl) to (baseAz, baseEl) over dashDur seconds from dashT0. */
  fromAz: number;
  fromEl: number;
  dashT0: number;
  dashDur: number;
  nextDashAt: number;
  /** Drone 1 at the start: hovers straight ahead with a tiny patrol until its first respawn. */
  pinned: boolean;
}

export interface DronePose {
  az: number;
  el: number;
  /** Visual tilt (radians) in the direction of motion. */
  bank: number;
  dist: number;
  /** Warp-in progress 0..1 (1 = fully there). */
  warp: number;
}

/** What the camera currently sees, in the drones' frame (degrees). */
export interface DroneView {
  /** True = world mode (sensor pose), false = screen mode (fixed basis). */
  world: boolean;
  headingAz: number;
  headingEl: number;
  /** Half field of view across the screen width / height at zoom 1. */
  halfX: number;
  halfY: number;
  /**
   * The camera basis the drones are projected with this update (sensor pose, or fixedBasis in screen mode). Used
   * to keep drones in place on screen when the frame changes. Without it the basis is derived from the heading
   * (no roll).
   */
  basis?: CameraBasis;
}

export interface DroneFieldOptions {
  count?: number;
  seed?: number;
  /**
   * Optional spawn filter: true rejects a candidate position (az, el in the current frame), e.g. one that would
   * cover a real person in view. Set once; called only when a drone (re)spawns.
   */
  rejectSpawn?: (az: number, el: number, world: boolean) => boolean;
}

const BOB_DEG = 0.6;
const BOB_RATE = 1.7;

/** Angular half width (degrees) of a drone's hit shapes (rotor arm tips) at `dist` metres. */
export function droneHalfSpanDeg(dist: number): number {
  const hullDeg = (2 * Math.atan(DRONE_RADIUS_M / Math.max(0.5, dist)) * 180) / Math.PI;
  return (ARM_TO.u + ARM_R) * hullDeg;
}

/** Minimum spacing (degrees) between two drones' bases so their shapes do not overlap at rest. */
export function droneSeparationDeg(distA: number, distB: number): number {
  return SEPARATION_FACTOR * (droneHalfSpanDeg(distA) + droneHalfSpanDeg(distB));
}

/** A warping-in drone becomes hittable from this warp progress on (its sprite grows from ~1 % until then). */
export const DRONE_HITTABLE_WARP = 0.6;

/** May shots hit this drone pose? (drawn from the start of the warp-in, hittable once it is mostly there) */
export function isDroneHittable(pose: DronePose): boolean {
  return pose.warp >= DRONE_HITTABLE_WARP;
}

export function createPose(): DronePose {
  return { az: 0, el: 0, bank: 0, dist: 4.5, warp: 1 };
}

export class DroneField {
  readonly drones: Drone[] = [];
  private readonly rng: Rng;
  private readonly rejectSpawn: DroneFieldOptions['rejectSpawn'];
  private world = false;
  private started = false;
  /** Simulated seconds (advances at the difficulty speed). */
  private clock = 0;
  private lastNow = NaN;
  private speed = 1;
  /** Camera heading of the latest world-mode update (to re-express drones when the sensor drops out). */
  private readonly tmp: DronePose = createPose();
  /** Camera basis of the previous update, and of this one (when the view does not carry one). */
  private readonly prevBasis: CameraBasis = createBasis();
  private readonly ownBasis: CameraBasis = createBasis();
  private readonly tmpDir = vec3();

  constructor(opts: DroneFieldOptions = {}) {
    this.rng = new Rng(opts.seed ?? 0x0d70e5);
    this.rejectSpawn = opts.rejectSpawn;
    const n = Math.max(0, Math.min(8, Math.floor(opts.count ?? DRONE_COUNT)));
    for (let i = 0; i < n; i++) {
      this.drones.push({
        slot: i,
        playerId: `drone-${i + 1}`,
        name: `DRONE ${i + 1}`,
        life: 0,
        state: 'alive',
        warpT0: -Infinity,
        baseAz: 0,
        baseEl: 0,
        dist: 4.5,
        ampAz: 0,
        ampEl: 0,
        omega: 0.5,
        phase: 0,
        phase2: 0,
        bobPhase: 0,
        fromAz: 0,
        fromEl: 0,
        dashT0: -Infinity,
        dashDur: 1,
        nextDashAt: Infinity,
        pinned: false,
      });
    }
  }

  get isWorld(): boolean {
    return this.world;
  }

  get isStarted(): boolean {
    return this.started;
  }

  get simSeconds(): number {
    return this.clock;
  }

  get speedFactor(): number {
    return this.speed;
  }

  /** Patrol speed grows with the practice kill count (capped at MAX_SPEED). */
  setKills(kills: number): void {
    this.speed = Math.min(MAX_SPEED, 1 + SPEED_PER_KILL * Math.max(0, kills));
  }

  /**
   * Places the drones around the view: drone 1 straight ahead (an instant target), the others to the sides.
   * Called on the first update() automatically.
   */
  start(view: DroneView, now: number): void {
    this.started = true;
    this.world = view.world;
    this.lastNow = now;
    if (view.basis) copyBasis(view.basis, this.prevBasis);
    else if (view.world) basisFromHeading(view.headingAz, view.headingEl, this.prevBasis);
    else fixedBasis(this.prevBasis);
    const rng = this.rng;
    const el0 = view.world ? clamp(view.headingEl, -15, 20) : 0;
    for (const d of this.drones) {
      d.state = 'warping';
      d.warpT0 = now;
      d.dist = rng.range(DRONE_DIST_MIN, DRONE_DIST_MAX);
      d.phase = rng.range(0, Math.PI * 2);
      d.phase2 = rng.range(0, Math.PI * 2);
      d.bobPhase = rng.range(0, Math.PI * 2);
      d.omega = rng.range(0.35, 0.7);
      if (d.slot === 0) {
        d.pinned = true;
        d.baseAz = view.world ? view.headingAz : 0;
        d.baseEl = el0;
        d.dist = 4.5;
        this.pinnedAmplitude(d);
      } else {
        const side = d.slot % 2 === 1 ? 1 : -1;
        const ring = Math.ceil(d.slot / 2);
        if (view.world) {
          d.baseAz = wrapDeg(view.headingAz + side * 35 * ring);
          d.baseEl = el0 + rng.range(-3, 8);
        } else {
          d.baseAz = side * Math.min(0.55 * ring, 0.7) * view.halfX;
          d.baseEl = rng.range(-0.25, 0.25) * view.halfY;
          this.patrolAmplitude(d, view); // clamps the base into the view
          // Portrait: the sides are close to the centre drone; move up / down until the shapes do not overlap.
          const maxEl = SCREEN_INNER * view.halfY - BOB_DEG - d.ampEl;
          for (let k = 0; k < d.slot; k++) {
            const o = this.drones[k];
            const min = droneSeparationDeg(o.dist, d.dist);
            const daz = d.baseAz - o.baseAz;
            if (Math.hypot(daz, d.baseEl - o.baseEl) >= min) continue;
            const need = Math.sqrt(Math.max(0, min * min - daz * daz));
            d.baseEl = clamp(o.baseEl + (side > 0 ? need : -need), -maxEl, maxEl);
          }
        }
        if (view.world) this.patrolAmplitude(d, view);
      }
      this.resetMotion(d, view);
    }
  }

  /**
   * Advances the simulation to `now` (ms). `alive[slot]` is the authority's view of each drone. Switches frames
   * when `view.world` changes, keeping every drone where it is on screen.
   */
  update(now: number, view: DroneView, alive: ReadonlyArray<boolean>): void {
    if (!this.started) this.start(view, now);
    const dt = Number.isNaN(this.lastNow) ? 0 : Math.max(0, Math.min(0.1, (now - this.lastNow) / 1000));
    this.lastNow = now;
    const basis = view.basis ?? (view.world ? basisFromHeading(view.headingAz, view.headingEl, this.ownBasis) : fixedBasis(this.ownBasis));
    if (view.world !== this.world) this.switchFrame(view, basis);
    copyBasis(basis, this.prevBasis);
    this.clock += dt * this.speed;
    for (const d of this.drones) {
      const isAlive = alive[d.slot] !== false;
      if (!isAlive) {
        d.state = 'destroyed';
        continue;
      }
      if (d.state === 'destroyed') {
        this.relocate(d, view, now);
        continue;
      }
      if (d.state === 'warping' && now - d.warpT0 >= WARP_IN_MS) d.state = 'alive';
      if (!this.world && !d.pinned && this.clock >= d.nextDashAt) this.dash(d, view);
    }
  }

  /** Pose of drone `slot` at `now` (ms) into out. */
  poseAt(slot: number, now: number, out: DronePose): DronePose {
    const d = this.drones[slot];
    const c = this.clock;
    let bAz = d.baseAz;
    let bEl = d.baseEl;
    let dashVel = 0;
    if (c < d.dashT0 + d.dashDur) {
      const k = clamp((c - d.dashT0) / d.dashDur, 0, 1);
      const e = k * k * (3 - 2 * k);
      bAz = d.fromAz + wrapDeg(d.baseAz - d.fromAz) * e;
      bEl = d.fromEl + (d.baseEl - d.fromEl) * e;
      dashVel = (wrapDeg(d.baseAz - d.fromAz) * 6 * k * (1 - k)) / d.dashDur;
    }
    const a = d.omega * c + d.phase;
    out.az = this.world ? wrapDeg(bAz + d.ampAz * Math.sin(a)) : bAz + d.ampAz * Math.sin(a);
    out.el = bEl + d.ampEl * Math.sin(2 * d.omega * c + d.phase2) + BOB_DEG * Math.sin(BOB_RATE * c + d.bobPhase);
    // Tilt towards the direction of motion (deg/s → radians, capped).
    const vAz = d.ampAz * d.omega * Math.cos(a) * this.speed + dashVel * this.speed;
    out.bank = clamp(vAz * 0.012, -0.35, 0.35);
    out.dist = d.dist;
    out.warp = d.state === 'warping' ? clamp((now - d.warpT0) / WARP_IN_MS, 0, 1) : 1;
    return out;
  }

  /** World mode: shifts every drone by `deltaAz` degrees (e.g. the sensor's yaw reference changed). */
  reanchor(deltaAz: number): void {
    if (!Number.isFinite(deltaAz) || deltaAz === 0) return;
    for (const d of this.drones) {
      d.baseAz = wrapDeg(d.baseAz + deltaAz);
      d.fromAz = wrapDeg(d.fromAz + deltaAz);
    }
  }

  /** World mode: turns the whole group so that its centre (circular mean azimuth) is at `headingAz`. */
  recenter(headingAz: number, headingEl?: number): void {
    let sx = 0;
    let sy = 0;
    let n = 0;
    let el = 0;
    for (const d of this.drones) {
      if (d.state === 'destroyed') continue;
      const r = (d.baseAz * Math.PI) / 180;
      sx += Math.sin(r);
      sy += Math.cos(r);
      el += d.baseEl;
      n++;
    }
    if (n === 0) return;
    const mean = (Math.atan2(sx, sy) * 180) / Math.PI;
    this.reanchor(wrapDeg(headingAz - mean));
    if (headingEl !== undefined && Number.isFinite(headingEl)) {
      const dEl = clamp(headingEl, -15, 20) - el / n;
      for (const d of this.drones) {
        d.baseEl += dEl;
        d.fromEl += dEl;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------------------

  private pinnedAmplitude(d: Drone): void {
    d.ampAz = 0.6;
    d.ampEl = 0.4;
  }

  private patrolAmplitude(d: Drone, view: DroneView): void {
    if (view.world) {
      d.ampAz = this.rng.range(4, 10);
      d.ampEl = this.rng.range(1.5, 4);
    } else {
      d.ampAz = this.rng.range(0.15, 0.28) * view.halfX;
      d.ampEl = this.rng.range(0.08, 0.18) * view.halfY;
      // Keep the whole patrol inside the inner part of the view.
      const maxAz = SCREEN_INNER * view.halfX;
      const maxEl = SCREEN_INNER * view.halfY - BOB_DEG;
      d.ampAz = Math.min(d.ampAz, maxAz * 0.5);
      d.baseAz = clamp(d.baseAz, -maxAz + d.ampAz, maxAz - d.ampAz);
      d.baseEl = clamp(d.baseEl, -maxEl + d.ampEl, maxEl - d.ampEl);
    }
  }

  /** Restarts the patrol so the drone is at its base right now (continuous position after a change). */
  private resetMotion(d: Drone, view: DroneView): void {
    d.phase = -d.omega * this.clock;
    d.phase2 = -2 * d.omega * this.clock;
    d.fromAz = d.baseAz;
    d.fromEl = d.baseEl;
    d.dashT0 = -Infinity;
    d.nextDashAt = !view.world && !d.pinned ? this.clock + this.rng.range(3, 6) : Infinity;
  }

  private switchFrame(view: DroneView, basis: CameraBasis): void {
    const toWorld = view.world;
    const dir = this.tmpDir;
    for (const d of this.drones) {
      // Where the drone is drawn now (previous basis) → the direction at that screen point through the new basis.
      const p = this.poseAt(d.slot, this.lastNow, this.tmp);
      dirFromAzEl(p.az, p.el, dir);
      reframe(this.prevBasis, basis, dir, dir);
      d.baseAz = azimuthOf(dir);
      // The bob keeps running: take its current offset out of the base.
      d.baseEl = elevationOf(dir) - BOB_DEG * Math.sin(BOB_RATE * this.clock + d.bobPhase);
      // Same patrol (no new random amplitudes), restarted from where the drone is.
      if (d.pinned) this.pinnedAmplitude(d);
      else this.fitAmplitude(d, view);
      this.resetMotion(d, view);
      if (!toWorld) {
        const maxAz = SCREEN_INNER * view.halfX;
        const maxEl = SCREEN_INNER * view.halfY - BOB_DEG;
        if (Math.abs(d.baseAz) > maxAz - d.ampAz || Math.abs(d.baseEl) > maxEl - d.ampEl) {
          // Outside the screen-mode area (possibly off screen): glide back in with a dash right away.
          d.pinned = false;
          d.nextDashAt = this.clock;
        }
      }
    }
    this.world = toWorld;
  }

  /** Keeps a drone's patrol amplitudes, clamped to the range of the current frame (no random draw). */
  private fitAmplitude(d: Drone, view: DroneView): void {
    if (view.world) {
      d.ampAz = clamp(d.ampAz, 2, 10);
      d.ampEl = clamp(d.ampEl, 1, 4);
    } else {
      d.ampAz = Math.min(d.ampAz, 0.28 * view.halfX, SCREEN_INNER * view.halfX * 0.5);
      d.ampEl = Math.min(d.ampEl, 0.18 * view.halfY);
    }
  }

  private dash(d: Drone, view: DroneView): void {
    const p = this.poseAt(d.slot, this.lastNow, this.tmp);
    d.fromAz = p.az - d.ampAz * Math.sin(d.omega * this.clock + d.phase);
    d.fromEl = d.baseEl;
    const maxAz = SCREEN_INNER * view.halfX - d.ampAz;
    const maxEl = SCREEN_INNER * view.halfY - d.ampEl - BOB_DEG;
    // A new spot away from the other drones (they still cross paths now and then).
    for (let attempt = 0; attempt < 8; attempt++) {
      d.baseAz = this.rng.range(-1, 1) * Math.max(0, maxAz);
      d.baseEl = this.rng.range(-1, 1) * Math.max(0, maxEl) * 0.7;
      if (!this.tooClose(d, d.baseAz, d.baseEl)) break;
    }
    d.dashT0 = this.clock;
    d.dashDur = this.rng.range(0.7, 1.2);
    d.nextDashAt = this.clock + d.dashDur + this.rng.range(3, 6);
  }

  /** A revived drone reappears elsewhere: new position, distance and patrol; life++ and a warp-in. */
  private relocate(d: Drone, view: DroneView, now: number): void {
    const rng = this.rng;
    d.pinned = false;
    d.dist = rng.range(DRONE_DIST_MIN, DRONE_DIST_MAX);
    d.omega = rng.range(0.35, 0.7);
    let az = 0;
    let el = 0;
    // Fallback when no spot passes both filters: the first one that does not cover a person (people stay
    // shootable; drones overlapping for a while is the lesser evil), else the last candidate.
    let freeAz = NaN;
    let freeEl = NaN;
    let found = false;
    for (let attempt = 0; attempt < 24; attempt++) {
      if (this.world) {
        az = wrapDeg(view.headingAz + rng.range(-RELOCATE_RANGE_DEG, RELOCATE_RANGE_DEG));
        el = clamp(view.headingEl, -15, 20) + rng.range(-3, 8);
      } else {
        az = rng.range(-0.65, 0.65) * view.halfX;
        el = rng.range(-0.5, 0.5) * view.halfY;
      }
      const covers = !!this.rejectSpawn && this.rejectSpawn(az, el, this.world);
      if (covers) continue;
      if (Number.isNaN(freeAz)) {
        freeAz = az;
        freeEl = el;
      }
      if (this.tooClose(d, az, el)) continue;
      found = true;
      break;
    }
    if (!found && !Number.isNaN(freeAz)) {
      az = freeAz;
      el = freeEl;
    }
    d.baseAz = az;
    d.baseEl = el;
    this.patrolAmplitude(d, view);
    this.resetMotion(d, view);
    d.life++;
    d.state = 'warping';
    d.warpT0 = now;
  }

  private tooClose(self: Drone, az: number, el: number): boolean {
    for (const o of this.drones) {
      if (o === self || o.state === 'destroyed') continue;
      const pair = droneSeparationDeg(o.dist, self.dist);
      const min = this.world ? Math.max(MIN_SEPARATION_DEG, pair) : pair;
      if (Math.hypot(wrapDeg(o.baseAz - az), o.baseEl - el) < min) return true;
    }
    return false;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
