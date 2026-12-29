// Turn, tilt, roll and compass of this phone, whichever way it is held (issue #94).
//
// The turn is the direction the BACK CAMERA points, from the whole rotation of the phone: it is the same for both landscape
// directions and has no jump when the phone is upright, where the browser's alpha and gamma do. MotionSensor delivers that
// rotation with an arbitrary zero. The compass only adds the missing zero, slowly averaged, so its jitter does not end up in
// the turn:
// - iPhone: `webkitCompassHeading` is the direction of the phone's TOP edge. In landscape the top edge is level, so its
//   direction in our own rotation can be compared with it. With the top edge pointing up or down it means nothing: skipped.
// - Android: `deviceorientationabsolute` is a second complete rotation with north as its zero.

import type { MotionSensorApi } from '../types';
import { azimuthOf, cameraBasis, createBasis, elevationOf, quat, quatFromEuler, rotateVec, vec3, type Quat, type Vec3 } from './devicePose';
import { wrapDegrees } from '../../../shared/motionMatch';
import { MOTION_MAX_SAMPLES, MOTION_MAX_SPAN_MS, type CompassSource, type WireSample } from '../../../shared/motionWire';

export interface OrientationReading {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

/** Where `deviceorientation` and `deviceorientationabsolute` come from: the browser's window. */
export interface CompassEvents {
  addEventListener(type: string, cb: (e: object) => void): void;
  removeEventListener(type: string, cb: (e: object) => void): void;
}

/** A second complete rotation of the phone with north as its zero (native app). `at`: when it was measured, performance.now() time. */
export interface AbsoluteRotations {
  onAbsolute(cb: (q: Readonly<Quat>, at: number) => void): () => void;
}

export interface MotionReading {
  yaw: number;
  pitch: number;
  roll: number;
  heading: number | null;
}

/** An axis has to be this level to have a direction (cosine). */
const MIN_LEVEL = 0.6;
/** Averaging time of the compass correction. */
const COMPASS_TAU_MS = 1500;
/** Readings older than this are not used any more. */
const COMPASS_STALE_MS = 5000;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const level = (v: Vec3): number => Math.hypot(v.x, v.y);
const R2D = 180 / Math.PI;

export class PhoneMotion {
  source: CompassSource = 'none';
  private readonly q: Quat = quat();
  private readonly basis = createBasis();
  private readonly a: Vec3 = vec3();
  private readonly b: Vec3 = vec3();
  private readonly qa: Quat = quat();
  /** Compass minus turn, averaged as a vector. */
  private cx = 0;
  private cy = 0;
  private compassAt = -Infinity;

  constructor(private readonly sensor: MotionSensorApi, private readonly now: () => number = () => performance.now()) {}

  /** Starts listening for the compass; the sensor itself is started by sensor.request() or start(). Returns how to stop. */
  listen(target: CompassEvents | AbsoluteRotations): () => void {
    if ('onAbsolute' in target) return target.onAbsolute((q, at) => this.handleAbsolute(q, at));
    const relative = (e: object): void => this.handle(e as OrientationReading, false);
    const absolute = (e: object): void => this.handle(e as OrientationReading, true);
    target.addEventListener('deviceorientation', relative);
    target.addEventListener('deviceorientationabsolute', absolute);
    return () => {
      target.removeEventListener('deviceorientation', relative);
      target.removeEventListener('deviceorientationabsolute', absolute);
    };
  }

  /** The turn may have a new zero (the page was hidden): the compass correction no longer fits. */
  forgetCompass(): void {
    this.source = 'none';
    this.compassAt = -Infinity;
  }

  /** One browser event (public for tests). */
  handle(e: OrientationReading, absoluteEvent: boolean): void {
    if (!num(e.alpha) || !num(e.beta) || !num(e.gamma)) return;
    quatFromEuler(e.alpha, e.beta, e.gamma, this.qa);
    if (num(e.webkitCompassHeading)) {
      if (e.webkitCompassHeading < 0 || (num(e.webkitCompassAccuracy) && e.webkitCompassAccuracy < 0)) return; // not calibrated
      const top = rotateVec(this.qa, { x: 0, y: 1, z: 0 }, this.a);
      if (level(top) < MIN_LEVEL) return;
      this.correct('ios', e.webkitCompassHeading - azimuthOf(top));
      return;
    }
    if (!absoluteEvent && e.absolute !== true) return;
    this.handleAbsolute(this.qa, this.now());
  }

  /** The rotation of the phone at time `at` with north as its zero. */
  handleAbsolute(qa: Readonly<Quat>, at: number): void {
    if (!this.sensor.readPose(at, this.q)) return;
    // The same axis in both rotations; whichever is more level.
    const axis = Math.abs(rotateVec(this.q, { x: 0, y: 0, z: -1 }, this.a).z) < 0.7 ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 };
    const mine = rotateVec(this.q, axis, this.a);
    const north = rotateVec(qa, axis, this.b);
    if (level(mine) < MIN_LEVEL || level(north) < MIN_LEVEL) return;
    this.correct('absolute', azimuthOf(north) - azimuthOf(mine));
  }

  private correct(source: CompassSource, offsetDeg: number): void {
    const t = this.now();
    const k = this.source === source && t - this.compassAt < COMPASS_STALE_MS ? 1 - Math.exp(-Math.max(1, t - this.compassAt) / COMPASS_TAU_MS) : 1;
    this.cx += k * (Math.cos(offsetDeg / R2D) - this.cx);
    this.cy += k * (Math.sin(offsetDeg / R2D) - this.cy);
    this.compassAt = t;
    this.source = source;
  }

  /** The phone at time `at` (performance.now()); null while the sensors give nothing. */
  read(at: number): MotionReading | null {
    if (!this.sensor.readPose(at, this.q)) return null;
    const b = cameraBasis(this.q, this.sensor.screenAngle(), this.basis);
    const yaw = azimuthOf(b.fwd);
    // A phone at rest may send no events for a long time (Chrome): the last correction stays valid while the turn does too.
    const heading = this.source === 'none' ? null : wrapDegrees(yaw + Math.atan2(this.cy, this.cx) * R2D);
    return { yaw, pitch: elevationOf(b.fwd), roll: Math.atan2(b.right.z, b.up.z) * R2D, heading };
  }
}

const tenths360 = (deg: number): number => ((Math.round(deg * 10) % 3600) + 3600) % 3600;

export function toWire(dt: number, r: MotionReading): WireSample {
  return [Math.round(dt), tenths360(r.yaw), Math.round(r.pitch * 10), Math.round(wrapDegrees(r.roll) * 10), r.heading === null ? null : tenths360(r.heading)];
}

/** Collects readings and hands them over in batches. Times in, times out: server clock. */
export class Batcher {
  private t0 = 0;
  private lastDt = -1;
  private s: WireSample[] = [];

  add(serverTime: number, r: MotionReading): void {
    if (!Number.isFinite(serverTime)) return;
    if (!this.s.length) {
      this.t0 = Math.round(serverTime);
      this.lastDt = -1;
    }
    const sample = toWire(serverTime - this.t0, r);
    // The clock estimate may step back a little when it improves.
    if (sample[0] <= this.lastDt || sample[0] > MOTION_MAX_SPAN_MS || this.s.length >= MOTION_MAX_SAMPLES) return;
    this.lastDt = sample[0];
    this.s.push(sample);
  }

  take(): { t0: number; s: WireSample[] } | null {
    if (!this.s.length) return null;
    const out = { t0: this.t0, s: this.s };
    this.s = [];
    return out;
  }
}

export type SensorHealth = 'waiting' | 'ok' | 'nothing' | 'denied' | 'frozen';

/** A hand is never this still: exactly the same values for so long mean that the sensor has stopped. */
const FROZEN_MS = 5000;

export class HealthCheck {
  private key = '';
  private changedAt = NaN;

  /** `mayRest`: the same values for a long time are fine. Chrome sends no event while a phone lies still. */
  constructor(private readonly mayRest = false) {}

  update(state: MotionSensorApi['state'], r: MotionReading | null, now: number): SensorHealth {
    if (state === 'denied') return 'denied';
    if (state === 'pending' || state === 'idle') return 'waiting';
    if (state === 'unavailable' || !r) return 'nothing';
    const key = `${r.yaw.toFixed(3)}|${r.pitch.toFixed(3)}|${r.roll.toFixed(3)}`;
    if (key !== this.key) {
      this.key = key;
      this.changedAt = now;
    }
    return !this.mayRest && now - this.changedAt > FROZEN_MS ? 'frozen' : 'ok';
  }
}
