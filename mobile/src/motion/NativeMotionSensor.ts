// MotionSensorApi (client/src/types.ts) on top of the native rotation sensors, so the reused MatchEngine, PhoneMotion and MovementLink work
// as on the web. Readings stay on the phone; only MovementLink sends them, and it asks motionRefused() first. Therefore `permission` is the
// answer to the app's own question and says nothing about whether readings arrive: `state` does.

import type { NeonTagMotionSpec } from '../../modules/neontag-native/src';
import { PoseBuffer, normalizeScreenAngle, type AbsoluteRotations, type MotionSensorApi, type MotionState, type Quat } from '../logic';
import { ClockSync } from '../vision/clock';

export type MotionPort = Pick<NeonTagMotionSpec, 'start' | 'stop' | 'readSamples'>;

/** Layout of readSamples(), see src/specs/NativeNeonTagMotion.ts. */
export const MOTION_LAYOUT = 1;
export const MOTION_HEADER = 3;
export const MOTION_SAMPLE = 6;
const ABSOLUTE = 1;
const MAX_SAMPLES = 128;

/** As ar/MotionSensor.ts: readings needed, how long to wait for them, and when silence means that the sensor has stopped. */
const MIN_SAMPLES = 3;
const NO_SAMPLES_MS = 1200;
const STALL_MS = 1000;
/** Several questions within one picture are answered from one look at the native side. */
const PULL_MS = 4;
/** Readings only go back in time when the clocks were measured anew. By more than this, the old ones are worth nothing. */
const REWIND_MS = 100;

export class NativeMotionSensor implements MotionSensorApi, AbsoluteRotations {
  readonly askedByGame = true;
  /** The phone has no question of its own. */
  readonly needsGesture = false;

  private readonly clock: ClockSync;
  private readonly target = new ArrayBuffer((MOTION_HEADER + MAX_SAMPLES * MOTION_SAMPLE) * 8);
  private readonly values = new Float64Array(this.target);
  private readonly poses = new PoseBuffer(32);
  private readonly compassListeners = new Set<(q: Readonly<Quat>, at: number) => void>();
  /** Somebody wants readings; `running`: the native side was told so (not in the background). */
  private wanted = false;
  private running = false;
  private away = false;
  private available = true;
  private since = 0;
  private count = 0;
  private lastAt = -Infinity;
  private pulledAt = -Infinity;
  /** The compass listeners ask for a pose while the buffer is being read. */
  private pulling = false;
  private angle = 90;

  constructor(
    private readonly native: MotionPort,
    /** The clock of the readings and of the camera pictures: NeonTagVision.nowMs(). */
    nativeNow: () => number,
    private readonly answer: () => 'unknown' | 'granted' | 'denied',
    private readonly now: () => number = () => performance.now(),
  ) {
    this.clock = new ClockSync(nativeNow, now);
  }

  get permission(): 'unknown' | 'granted' | 'denied' {
    return this.answer();
  }

  get state(): MotionState {
    if (!this.wanted) return 'idle';
    this.pull();
    if (!this.available) return 'unavailable';
    const now = this.now();
    if (this.count >= MIN_SAMPLES && now - this.lastAt <= STALL_MS) return 'active';
    return now - Math.max(this.since, this.lastAt) <= NO_SAMPLES_MS && this.count < MIN_SAMPLES ? 'pending' : 'unavailable';
  }

  /** Starts; the question about sharing is asked by AppController. */
  request(): Promise<MotionState> {
    this.start();
    return Promise.resolve(this.state);
  }

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.run();
  }

  stop(): void {
    this.wanted = false;
    this.halt();
  }

  /** The app goes to the background: no readings there. */
  suspend(): void {
    this.away = true;
    this.halt();
  }

  resume(): void {
    this.away = false;
    this.run();
  }

  clearSamples(): void {
    this.poses.clear();
    this.count = 0;
    this.lastAt = -Infinity;
    this.since = this.now();
    if (!this.running) return;
    // What the native side still holds is from before.
    this.native.readSamples(this.target);
  }

  readPose(at: number, out: Quat): boolean {
    this.pull();
    return this.poses.sampleAt(at, out);
  }

  screenAngle(): number {
    this.pull();
    return this.angle;
  }

  onAbsolute(cb: (q: Readonly<Quat>, at: number) => void): () => void {
    this.compassListeners.add(cb);
    return () => {
      this.compassListeners.delete(cb);
    };
  }

  private run(): void {
    if (!this.wanted || this.away || this.running) return;
    this.clock.sync();
    this.available = this.native.start();
    this.running = this.available;
    this.clearSamples();
  }

  private halt(): void {
    if (this.running) this.native.stop();
    this.running = false;
    this.poses.clear();
    this.count = 0;
    this.lastAt = -Infinity;
  }

  private pull(): void {
    const now = this.now();
    if (this.pulling || now - this.pulledAt < PULL_MS) return;
    this.pulledAt = now;
    this.pulling = true;
    try {
      this.take();
    } finally {
      this.pulling = false;
    }
  }

  private take(): void {
    const bytes = this.native.readSamples(this.target);
    const v = this.values;
    if (bytes < MOTION_HEADER * 8 || v[0] !== MOTION_LAYOUT) return;
    this.angle = normalizeScreenAngle(v[2]);
    if (!this.running) return;
    const count = Math.min(v[1], MAX_SAMPLES);
    // First the turns, so that a compass reading finds the turn of its own time.
    for (let i = 0; i < count; i++) if (v[MOTION_HEADER + i * MOTION_SAMPLE] !== ABSOLUTE) this.takePose(MOTION_HEADER + i * MOTION_SAMPLE);
    if (this.compassListeners.size === 0) return;
    for (let i = 0; i < count; i++) if (v[MOTION_HEADER + i * MOTION_SAMPLE] === ABSOLUTE) this.takeCompass(MOTION_HEADER + i * MOTION_SAMPLE);
  }

  private takePose(o: number): void {
    const v = this.values;
    const at = this.clock.toJs(v[o + 1]);
    if (at <= this.lastAt) {
      if (this.lastAt - at < REWIND_MS) return;
      this.poses.clear();
    }
    this.poses.pushQuat(at, v[o + 2], v[o + 3], v[o + 4], v[o + 5]);
    this.lastAt = at;
    this.count++;
  }

  private takeCompass(o: number): void {
    if (this.count === 0) return;
    const v = this.values;
    const at = this.clock.toJs(v[o + 1]);
    const q = { x: v[o + 2], y: v[o + 3], z: v[o + 4], w: v[o + 5] };
    for (const cb of this.compassListeners) cb(q, at);
  }
}
