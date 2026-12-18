// One Euro filter (Casiez et al., CHI 2012): an adaptive low-pass filter whose cutoff frequency rises with
// the signal's speed — strong smoothing when still (kills jitter), little lag when moving.
//
// The derivative can be divided by a `scale` (e.g. the person's size) so the same parameters work for
// near and far people: speeds are then measured in "body sizes per second".

export interface OneEuroParams {
  /** Cutoff (Hz) at zero speed. Lower = smoother when still. */
  minCutoff: number;
  /** Cutoff increase per unit of (scaled) speed. Higher = less lag when moving. */
  beta: number;
  /** Cutoff (Hz) of the derivative low-pass. */
  dCutoff: number;
}

/**
 * Defaults tuned for pose landmarks with speeds measured in shoulder widths per second, at 10–30 detection
 * frames per second: a still person's jitter std drops to ~40 % (15 fps), a person walking at
 * 2.5 shoulder widths/s lags well under one detection frame.
 */
export const DEFAULT_ONE_EURO: Readonly<OneEuroParams> = Object.freeze({ minCutoff: 0.8, beta: 1.5, dCutoff: 1.0 });

/** Smallest time step used (ms) when timestamps repeat or go backwards. */
const MIN_DT_MS = 1;

/** EMA weight of the new sample for a first-order low-pass with the given cutoff. */
export function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * Math.max(1e-6, cutoffHz));
  return 1 / (1 + tau / dtSec);
}

/** Scalar One Euro filter. Timestamps in milliseconds. */
export class OneEuroFilter {
  private readonly p: OneEuroParams;
  private x = 0;
  private dx = 0;
  private tPrev = 0;
  private initialized = false;

  constructor(params: Partial<OneEuroParams> = {}) {
    this.p = { ...DEFAULT_ONE_EURO, ...params };
  }

  /** Current filtered value (0 before the first sample). */
  get value(): number {
    return this.x;
  }

  filter(value: number, tMs: number, scale = 1): number {
    if (!Number.isFinite(value)) return this.x;
    if (!this.initialized) {
      this.x = value;
      this.dx = 0;
      this.tPrev = tMs;
      this.initialized = true;
      return value;
    }
    const dtMs = Math.max(MIN_DT_MS, tMs - this.tPrev);
    const dt = dtMs / 1000;
    const s = scale > 1e-9 && Number.isFinite(scale) ? scale : 1;
    const rawDx = (value - this.x) / dt / s;
    this.dx += smoothingAlpha(this.p.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx);
    this.x += smoothingAlpha(cutoff, dt) * (value - this.x);
    this.tPrev = Math.max(this.tPrev, tMs);
    return this.x;
  }

  reset(): void {
    this.initialized = false;
    this.x = 0;
    this.dx = 0;
  }
}

/**
 * Bank of `n` independent One Euro channels sharing one clock (e.g. 33 landmarks × 3 coordinates).
 * Uses typed arrays and writes into a caller-provided output buffer, so filtering allocates nothing.
 */
export class OneEuroVector {
  readonly size: number;
  private readonly p: OneEuroParams;
  private readonly x: Float64Array;
  private readonly dx: Float64Array;
  private tPrev = 0;
  private initialized = false;

  constructor(size: number, params: Partial<OneEuroParams> = {}) {
    this.size = size;
    this.p = { ...DEFAULT_ONE_EURO, ...params };
    this.x = new Float64Array(size);
    this.dx = new Float64Array(size);
  }

  /**
   * Filters `input` (length ≥ size) sampled at `tMs`; derivative divided by `scale`. Non-finite input
   * channels keep their previous value. Writes the result to `out` (may be the same array as `input`).
   */
  filter(input: ArrayLike<number>, tMs: number, scale: number, out: { [i: number]: number }): void {
    const n = this.size;
    if (!this.initialized) {
      for (let i = 0; i < n; i++) {
        const v = input[i];
        this.x[i] = Number.isFinite(v) ? v : 0;
        this.dx[i] = 0;
        out[i] = this.x[i];
      }
      this.tPrev = tMs;
      this.initialized = true;
      return;
    }
    const dt = Math.max(MIN_DT_MS, tMs - this.tPrev) / 1000;
    const s = scale > 1e-9 && Number.isFinite(scale) ? scale : 1;
    const aD = smoothingAlpha(this.p.dCutoff, dt);
    const { minCutoff, beta } = this.p;
    // smoothingAlpha inlined: alpha = 1 / (1 + tau/dt), tau = 1/(2π·cutoff).
    const twoPiDt = 2 * Math.PI * dt;
    for (let i = 0; i < n; i++) {
      const v = input[i];
      if (!Number.isFinite(v)) {
        out[i] = this.x[i];
        continue;
      }
      const rawDx = (v - this.x[i]) / dt / s;
      const d = this.dx[i] + aD * (rawDx - this.dx[i]);
      this.dx[i] = d;
      const cutoff = minCutoff + beta * Math.abs(d);
      const a = 1 / (1 + 1 / (twoPiDt * cutoff));
      const xi = this.x[i] + a * (v - this.x[i]);
      this.x[i] = xi;
      out[i] = xi;
    }
    this.tPrev = Math.max(this.tPrev, tMs);
  }

  reset(): void {
    this.initialized = false;
    this.x.fill(0);
    this.dx.fill(0);
  }
}
