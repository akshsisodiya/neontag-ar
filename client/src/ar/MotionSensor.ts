// Motion sensor glue for world-locked practice drones (SPEC §5.10, ADR-0031).
//
// Listens to `deviceorientation` (relative: Android's game rotation vector, iOS's gyro-fused attitude with an
// arbitrary yaw reference; smooth, no magnetic jumps) and falls back to `deviceorientationabsolute` only when the
// relative events carry no α. Samples go into a preallocated PoseBuffer (no allocation per event).
//
// Permission (iOS 13+): `DeviceOrientationEvent.requestPermission()` must be called inside a user gesture, so
// request() calls it synchronously as its first step: callers call request() as the FIRST statement of a click
// handler (Home → Practice, and the in-game "MOTION OFF · TAP TO ENABLE" chip). The result is advisory only:
// desktop Chromium also exposes requestPermission and answers 'prompt' while delivering nothing, and some
// browsers deliver events after 'denied'. Whether sensors work is decided from the events themselves:
//  - 'active'      : ≥ 3 valid samples since listening (re)started, and the stream has not stalled. Browsers may
//                    send `deviceorientation` only when an angle changes (Chromium: by ≥ 0.1°), so silence alone
//                    is not a stall: a phone at rest on a table sends nothing. `devicemotion`, which browsers fire
//                    at a steady rate, is the heartbeat: the stream counts as stalled only when NEITHER event came
//                    for STALL_MS. Without a heartbeat (no `devicemotion` with data seen since listening started)
//                    the last pose is kept: a frozen pose is harmless (drones stay where they are on screen),
//                    whereas dropping to the on-screen fallback whenever the phone is still would move them;
//  - 'pending'     : listening, waiting for samples (< NO_EVENTS_MS since listening started);
//  - 'denied'      : the permission answer was 'denied' and no samples flow;
//  - 'unavailable' : listening, but no valid samples (headless / desktop Chromium fires one all-null event) or the
//                    stream stalled; a later valid sample makes it active again;
//  - 'idle'        : not listening.
// State is computed from timestamps when read (no timers), so the module is unit-tested with a fake clock.

import type { MotionPermission, MotionSensorApi, MotionState } from '../types';
import { PoseBuffer, normalizeScreenAngle, type Quat } from './devicePose';

export type { MotionPermission, MotionSensorApi, MotionState };

/** Samples needed before the sensor counts as working. */
export const MIN_SAMPLES = 3;
/** No valid sample within this long after listening started → unavailable. */
export const NO_EVENTS_MS = 1200;
/**
 * Neither an orientation sample nor a `devicemotion` heartbeat for this long while active → unavailable (fallback)
 * until samples flow again. Only applies once a heartbeat has been seen (see the header).
 */
export const STALL_MS = 1000;

/** The subset of DeviceOrientationEvent read here. */
export interface OrientationSample {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
}

/** The subset of DeviceMotionEvent read here (the heartbeat). */
export interface MotionSample {
  rotationRate?: { alpha: number | null; beta: number | null; gamma: number | null } | null;
  accelerationIncludingGravity?: { x: number | null; y: number | null; z: number | null } | null;
}

function isNum(v: unknown): boolean {
  return typeof v === 'number' && Number.isFinite(v);
}

export interface MotionSensorDeps {
  /** Where the orientation events are dispatched (window). */
  target: {
    addEventListener(type: string, cb: (e: Event) => void): void;
    removeEventListener(type: string, cb: (e: Event) => void): void;
  };
  /** The iOS permission function, if the browser has one. */
  requestPermission?: (() => Promise<string>) | null;
  now: () => number;
  screenAngle: () => number;
}

export class MotionSensor implements MotionSensorApi {
  private readonly deps: MotionSensorDeps;
  private readonly buffer = new PoseBuffer(32);
  private listening = false;
  private listenSince = 0;
  private validCount = 0;
  private lastValidAt = -Infinity;
  /** Latest `devicemotion` event carrying data (the heartbeat), -Infinity = none since listening (re)started. */
  private lastBeatAt = -Infinity;
  private perm: MotionPermission;
  private gestureAnswered = false;
  /** Relative events had no α: use the absolute stream instead. */
  private useAbsolute = false;

  constructor(deps: MotionSensorDeps) {
    this.deps = deps;
    this.perm = typeof deps.requestPermission === 'function' ? 'unknown' : 'not_needed';
  }

  get permission(): MotionPermission {
    return this.perm;
  }

  get needsGesture(): boolean {
    return typeof this.deps.requestPermission === 'function' && !this.gestureAnswered && this.state !== 'active';
  }

  get state(): MotionState {
    if (!this.listening) return 'idle';
    const now = this.deps.now();
    if (this.validCount >= MIN_SAMPLES) {
      if (this.lastBeatAt === -Infinity) return 'active'; // no heartbeat: keep the last pose
      if (now - Math.max(this.lastValidAt, this.lastBeatAt) <= STALL_MS) return 'active';
    }
    if (this.perm === 'denied') return 'denied';
    if (this.perm === 'requesting') return 'pending';
    if (this.validCount === 0 && now - this.listenSince < NO_EVENTS_MS) return 'pending';
    if (this.validCount > 0 && this.validCount < MIN_SAMPLES && now - this.lastValidAt <= STALL_MS) return 'pending';
    return 'unavailable';
  }

  request(): Promise<MotionState> {
    const req = this.deps.requestPermission;
    let answer: Promise<string> | null = null;
    if (typeof req === 'function') {
      // Must be the first thing that happens inside the user gesture (iOS transient activation).
      try {
        answer = req();
      } catch (err) {
        answer = Promise.reject(err);
      }
      this.perm = 'requesting';
    }
    this.start();
    if (!answer) return Promise.resolve(this.state);
    return answer.then(
      (result) => {
        this.perm = result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'prompt';
        this.gestureAnswered = true;
        // Fresh window for events after the answer (iOS starts delivering only once granted).
        this.listenSince = this.deps.now();
        return this.state;
      },
      () => {
        // Thrown (e.g. NotAllowedError without a user gesture): still needs a tap.
        this.perm = 'error';
        this.listenSince = this.deps.now();
        return this.state;
      },
    );
  }

  start(): void {
    if (this.listening) return;
    this.listening = true;
    this.listenSince = this.deps.now();
    this.deps.target.addEventListener('deviceorientation', this.onRelative);
    this.deps.target.addEventListener('deviceorientationabsolute', this.onAbsolute);
    this.deps.target.addEventListener('devicemotion', this.onMotion);
  }

  stop(): void {
    if (!this.listening) return;
    this.listening = false;
    this.deps.target.removeEventListener('deviceorientation', this.onRelative);
    this.deps.target.removeEventListener('deviceorientationabsolute', this.onAbsolute);
    this.deps.target.removeEventListener('devicemotion', this.onMotion);
    this.clearSamples();
    this.useAbsolute = false;
  }

  clearSamples(): void {
    this.buffer.clear();
    this.validCount = 0;
    this.lastValidAt = -Infinity;
    this.lastBeatAt = -Infinity;
    this.listenSince = this.deps.now();
  }

  readPose(at: number, out: Quat): boolean {
    return this.buffer.sampleAt(at, out);
  }

  screenAngle(): number {
    return normalizeScreenAngle(this.deps.screenAngle());
  }

  /** Feeds one event (exposed for tests; the listeners call it). */
  handle(e: OrientationSample, absolute: boolean): void {
    if (absolute) {
      if (!this.useAbsolute) return;
    } else {
      if (this.useAbsolute) return;
      // Relative events without α → switch to the absolute stream (Android without a game rotation vector).
      if (e.alpha === null && typeof e.beta === 'number' && Number.isFinite(e.beta) && typeof e.gamma === 'number' && Number.isFinite(e.gamma)) {
        this.useAbsolute = true;
        return;
      }
    }
    const a = e.alpha;
    const b = e.beta;
    const g = e.gamma;
    if (typeof a !== 'number' || typeof b !== 'number' || typeof g !== 'number') return;
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(g)) return;
    const now = this.deps.now();
    this.buffer.push(now, a, b, g);
    this.validCount++;
    this.lastValidAt = now;
  }

  /** Feeds one `devicemotion` event (the heartbeat; exposed for tests). Events without any data are ignored. */
  handleMotion(e: MotionSample): void {
    const r = e.rotationRate;
    const g = e.accelerationIncludingGravity;
    const hasData =
      (!!r && (isNum(r.alpha) || isNum(r.beta) || isNum(r.gamma))) || (!!g && (isNum(g.x) || isNum(g.y) || isNum(g.z)));
    if (hasData) this.lastBeatAt = this.deps.now();
  }

  private readonly onMotion = (e: Event): void => {
    this.handleMotion(e as unknown as MotionSample);
  };

  private readonly onRelative = (e: Event): void => {
    this.handle(e as unknown as OrientationSample, false);
  };

  private readonly onAbsolute = (e: Event): void => {
    this.handle(e as unknown as OrientationSample, true);
  };
}

/** The browser's motion sensor (window events, iOS requestPermission, screen orientation). */
export function createBrowserMotionSensor(): MotionSensor {
  const ctor = (globalThis as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  const req = ctor && typeof ctor.requestPermission === 'function' ? ctor.requestPermission.bind(ctor) : null;
  return new MotionSensor({
    target: window,
    requestPermission: req,
    now: () => performance.now(),
    screenAngle: () => {
      const so = typeof screen !== 'undefined' ? screen.orientation : undefined;
      if (so && typeof so.angle === 'number') return so.angle;
      const legacy = (window as unknown as { orientation?: number }).orientation;
      return typeof legacy === 'number' ? legacy : 0;
    },
  });
}
