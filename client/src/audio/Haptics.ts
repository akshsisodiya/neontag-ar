// Vibration feedback via navigator.vibrate (SPEC §6). A silent no-op where unsupported (iOS
// Safari, desktop) or when disabled in the settings; never throws.

import type { HapticPattern, HapticsApi } from '../types';

/** Anything with a vibrate() method (navigator, or a fake in tests). */
export interface VibrateTarget {
  vibrate?: (pattern: number | number[]) => boolean;
}

/** Vibration patterns in ms ([on, off, on, ...]). Short and distinct so they stay readable. */
export const HAPTIC_PATTERNS: Readonly<Record<HapticPattern, number | readonly number[]>> = {
  shot: 12,
  hit: [10, 28, 16],
  hurt: [45, 35, 70],
  kill: [22, 40, 22, 40, 90],
  death: [160, 80, 260],
  tap: 8,
  /** Bonus target appeared / claimed (ADR-0034): barely there. */
  bonus: 12,
  /** Hit while a bonus shield absorbs it. */
  shield: 15,
};

/**
 * Minimum gap between two pulses of the same pattern (ms). Automatic fire would otherwise
 * request a vibration every 110 ms, which merges into a constant buzz on most phones.
 */
const MIN_GAP_MS: Readonly<Record<HapticPattern, number>> = {
  shot: 70,
  hit: 60,
  hurt: 120,
  kill: 200,
  death: 400,
  tap: 40,
  bonus: 200,
  shield: 80,
};

/** Higher priority patterns are not cut off by lower priority ones while they still play. */
const PRIORITY: Readonly<Record<HapticPattern, number>> = {
  tap: 0,
  bonus: 0,
  shot: 1,
  shield: 2,
  hit: 2,
  hurt: 3,
  kill: 4,
  death: 5,
};

export function patternDuration(p: number | readonly number[]): number {
  if (typeof p === 'number') return p;
  let total = 0;
  for (const x of p) total += x;
  return total;
}

function defaultTarget(): VibrateTarget | null {
  return typeof navigator !== 'undefined' ? (navigator as VibrateTarget) : null;
}

export class Haptics implements HapticsApi {
  private enabled = true;
  private readonly target: VibrateTarget | null;
  private readonly clock: () => number;
  private readonly lastAt = new Map<HapticPattern, number>();
  private busyUntil = -Infinity;
  private busyPriority = -1;

  constructor(target: VibrateTarget | null = defaultTarget(), clock: () => number = () => Date.now()) {
    this.target = target;
    this.clock = clock;
  }

  /** True when the device exposes a vibration API. */
  get supported(): boolean {
    return !!this.target && typeof this.target.vibrate === 'function';
  }

  pulse(pattern: HapticPattern): void {
    if (!this.enabled || !this.supported) return;
    const p = HAPTIC_PATTERNS[pattern];
    if (p === undefined) return;
    const now = this.clock();
    const last = this.lastAt.get(pattern);
    if (last !== undefined && now - last < MIN_GAP_MS[pattern]) return;
    const prio = PRIORITY[pattern];
    if (now < this.busyUntil && prio < this.busyPriority) return;
    this.lastAt.set(pattern, now);
    this.busyUntil = now + patternDuration(p);
    this.busyPriority = prio;
    this.vibrate(typeof p === 'number' ? p : p.slice());
  }

  setEnabled(enabled: boolean): void {
    this.enabled = !!enabled;
    if (!this.enabled) {
      // Stop anything still running.
      this.busyUntil = -Infinity;
      this.busyPriority = -1;
      if (this.supported) this.vibrate(0);
    }
  }

  private vibrate(p: number | number[]): void {
    const t = this.target;
    if (!t || typeof t.vibrate !== 'function') return;
    try {
      // Called as a method so `this` is the navigator (a detached call throws Illegal invocation).
      t.vibrate(p);
    } catch {
      // Some browsers throw when called without user activation; vibration is best-effort.
    }
  }
}
