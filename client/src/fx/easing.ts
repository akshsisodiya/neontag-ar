// Small, allocation-free math helpers used by the effects renderer (easing curves, smoothing,
// springs). Everything here is pure so it can be unit-tested in node.

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Inverse of lerp: where x lies between a and b (unclamped). */
export function invLerp(a: number, b: number, x: number): number {
  return a === b ? 0 : (x - a) / (b - a);
}

/** Hermite smoothstep between edges e0 and e1. */
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01(invLerp(e0, e1, x));
  return t * t * (3 - 2 * t);
}

export function easeInQuad(t: number): number {
  return t * t;
}

export function easeOutQuad(t: number): number {
  return t * (2 - t);
}

export function easeInCubic(t: number): number {
  return t * t * t;
}

export function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Overshoots slightly past 1 before settling (pop-in animations). */
export function easeOutBack(t: number, overshoot = 1.70158): number {
  const c3 = overshoot + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + overshoot * u * u;
}

export function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

/**
 * Frame-rate independent exponential smoothing: moves `current` towards `target` so that the
 * remaining distance shrinks by e^(-lambda*dt). lambda is in 1/s, dt in seconds.
 */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * dt);
}

/** Normalised age of an effect: 0 at start, 1 at the end of its life (clamped). */
export function progress(now: number, t0: number, lifeMs: number): number {
  return lifeMs <= 0 ? 1 : clamp01((now - t0) / lifeMs);
}

/** Envelope that rises quickly to 1, holds, then falls to 0 over the last `fadeOut` fraction. */
export function fadeEnvelope(t: number, fadeIn: number, fadeOut: number): number {
  if (t <= 0 || t >= 1) return 0;
  const a = fadeIn > 0 ? clamp01(t / fadeIn) : 1;
  const b = fadeOut > 0 ? clamp01((1 - t) / fadeOut) : 1;
  return a < b ? a : b;
}

/** Damped spring state (position + velocity), e.g. weapon recoil. */
export interface Spring {
  x: number;
  v: number;
}

/**
 * Advances a damped spring towards `target` using semi-implicit Euler with fixed sub-steps
 * (stable for large frame times). stiffness in 1/s^2, damping in 1/s, dt in seconds.
 */
export function springStep(s: Spring, dt: number, stiffness: number, damping: number, target = 0): void {
  if (!(dt > 0)) return;
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const a = -stiffness * (s.x - target) - damping * s.v;
    s.v += a * h;
    s.x += s.v * h;
  }
  // Settle tiny residuals so idle frames are exactly at rest.
  if (Math.abs(s.x - target) < 1e-5 && Math.abs(s.v) < 1e-4) {
    s.x = target;
    s.v = 0;
  }
}

/**
 * Heartbeat-shaped pulse for low-health effects: two bumps ("lub-dub") per period, 0..1.
 * t and period in seconds.
 */
export function heartbeatPulse(t: number, period: number): number {
  const p = (((t % period) + period) % period) / period;
  return clamp01(gaussBump(p, 0.08, 0.05) + 0.7 * gaussBump(p, 0.26, 0.06));
}

function gaussBump(x: number, centre: number, width: number): number {
  const d = (x - centre) / width;
  return Math.exp(-d * d);
}

/** Smooth pseudo-random wobble in [-1, 1] built from incommensurate sines (no allocation, no RNG state). */
export function wobble(t: number, seed: number): number {
  return (
    Math.sin(t * 1.0 + seed * 12.9898) * 0.5 +
    Math.sin(t * 2.31 + seed * 78.233) * 0.3 +
    Math.sin(t * 4.77 + seed * 37.719) * 0.2
  );
}
