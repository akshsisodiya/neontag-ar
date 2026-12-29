// The parts of a nameplate that are numbers, not drawing: health with its damage ghost, ticks, confidence, keeping plates apart.
// Shared by the canvas renderer (nameplate.ts) and the native app.

import { clamp01, easeInOutCubic, lerp } from './easing';

/** Health ghost: hold time before the white "damage ghost" starts draining, and drain time. */
export const GHOST_HOLD_MS = 160;
export const GHOST_DRAIN_MS = 400;
/** HP per segment tick on the health bar. */
export const HEALTH_TICK_HP = 25;

/**
 * Health bar state with a "damage ghost": after a hit the fill drops immediately while a white
 * segment shows the lost health and drains away shortly after. Pure and time-based (testable).
 */
export class HealthMeter {
  /** Health fraction shown by the fill. */
  value = 1;
  /** End of the white ghost segment (>= value). */
  ghost = 1;
  /** Time of the last damage (for flash / shake reactions). */
  hitAt = -Infinity;
  private ghostFrom = 1;
  private drainStart = 0;
  private initialized = false;

  update(fraction: number, now: number): void {
    const f = clamp01(Number.isFinite(fraction) ? fraction : 0);
    if (!this.initialized) {
      this.reset(f);
      return;
    }
    if (f < this.value - 1e-6) {
      // Damage: the ghost continues from wherever it currently is (stacking hits extend it).
      this.ghostFrom = Math.max(this.ghostAt(now), this.value);
      this.value = f;
      this.drainStart = now + GHOST_HOLD_MS;
      this.hitAt = now;
    } else if (f > this.value + 1e-6) {
      // Heal / respawn: snap up, no ghost.
      this.value = f;
      this.ghostFrom = f;
      this.drainStart = now;
    }
    this.ghost = this.ghostAt(now);
  }

  reset(fraction: number): void {
    const f = clamp01(fraction);
    this.value = f;
    this.ghost = f;
    this.ghostFrom = f;
    this.drainStart = 0;
    this.hitAt = -Infinity;
    this.initialized = true;
  }

  private ghostAt(now: number): number {
    if (now <= this.drainStart) return Math.max(this.ghostFrom, this.value);
    const t = clamp01((now - this.drainStart) / GHOST_DRAIN_MS);
    return Math.max(this.value, lerp(this.ghostFrom, this.value, easeInOutCubic(t)));
  }
}

/** Fractions (0..1) along the bar where segment ticks go, every HEALTH_TICK_HP. */
export function healthTicks(maxHealth: number, out: number[]): number[] {
  out.length = 0;
  if (!(maxHealth > HEALTH_TICK_HP)) return out;
  for (let hp = HEALTH_TICK_HP; hp < maxHealth - 1e-6; hp += HEALTH_TICK_HP) out.push(hp / maxHealth);
  return out;
}

/** Number of filled identity-confidence dots (0..3). */
export function confidenceDots(confidence: number): number {
  if (!(confidence > 0)) return 0;
  if (confidence >= 0.75) return 3;
  if (confidence >= 0.45) return 2;
  return 1;
}

/** Opacity multiplier for a label's identity confidence (unsure identities are dimmer). */
export function confidenceAlpha(confidence: number): number {
  return 0.55 + 0.45 * clamp01((Number.isFinite(confidence) ? confidence : 0) / 0.6);
}

/** Axis-aligned plate box used to avoid overlapping nameplates. */
export interface PlateBox {
  /** Centre x. */
  cx: number;
  /** Bottom y (the pointer tip) before adjustment. */
  bottom: number;
  w: number;
  h: number;
  /** Vertical adjustment (<= 0 moves the plate up) computed by declutterPlates. */
  dy: number;
  /** Whether this box takes part in the current frame. */
  active: boolean;
}

/**
 * Pushes overlapping plates apart vertically (the higher one moves up). A few relaxation passes
 * are plenty for the handful of people on screen.
 */
export function declutterPlates(boxes: readonly PlateBox[], margin: number): void {
  for (const b of boxes) b.dy = 0;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i];
      if (!a.active) continue;
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j];
        if (!b.active) continue;
        const ox = Math.min(a.cx + a.w / 2, b.cx + b.w / 2) - Math.max(a.cx - a.w / 2, b.cx - b.w / 2);
        if (ox <= 0) continue;
        const aBot = a.bottom + a.dy;
        const bBot = b.bottom + b.dy;
        const oy = Math.min(aBot, bBot) - Math.max(aBot - a.h, bBot - b.h);
        if (oy <= -margin) continue;
        const push = oy + margin;
        if (aBot <= bBot) a.dy -= push;
        else b.dy -= push;
        moved = true;
      }
    }
    if (!moved) break;
  }
}
