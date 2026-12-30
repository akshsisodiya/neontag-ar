// The parts of a nameplate that are numbers, not drawing: health with its damage ghost, ticks, confidence, keeping plates apart.
// Shared by the canvas renderer (nameplate.ts) and the native app.

import type { PanelRect } from '../types';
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
  /** Vertical adjustment (< 0 moves the plate up) computed by declutterPlates. */
  dy: number;
  /** The least `bottom` that keeps the plate below the HUD panels above it. Default: none. */
  floor?: number;
  /** Whether this box takes part in the current frame. */
  active: boolean;
}

/** Where a plate goes that would be hidden by the HUD. */
export interface ClearPlace {
  cx: number;
  bottom: number;
  /** 0 = its own place is free; -1 / 1 = left / right of the head; 2 = straight below the panel. */
  side: -1 | 0 | 1 | 2;
  floor: number;
}

/** Space between a plate and the HUD, and how much more is needed before a plate returns over its head. */
const PANEL_GAP = 5;
const RETURN_GAP = 12;

function panelAt(panels: readonly PanelRect[], cx: number, bottom: number, w: number, h: number, gap: number): PanelRect | null {
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    if (cx + w / 2 > p.x - gap && cx - w / 2 < p.x + p.w + gap && bottom > p.y - gap && bottom - h < p.y + p.h + gap) return p;
  }
  return null;
}

/**
 * Keeps a plate out from under the HUD (the match clock hangs where the heads of close targets are). It moves beside the head, so that the
 * face stays free; when the head itself is behind the panel or above the picture, it goes straight below the panel. `out.side` holds the
 * last answer: the plate stays on its side, and returns only when there is clearly room. `halfW`: from the middle of the head to what the
 * plate must not cover beside it (a drone's rotors reach far beyond its core).
 */
export function clearOfPanels(out: ClearPlace, cx: number, bottom: number, w: number, h: number, headX: number, headY: number, headR: number, halfW: number, panels: readonly PanelRect[], screenW: number): void {
  const last = out.side;
  out.cx = cx;
  out.bottom = bottom;
  out.side = 0;
  out.floor = -Infinity;
  const hit = panelAt(panels, cx, bottom, w, h, last === 0 ? 0 : RETURN_GAP);
  if (hit) {
    const below = hit.y + hit.h + PANEL_GAP + h;
    out.side = 2;
    out.bottom = Math.max(bottom, below);
    if (headY + 0.6 * headR > hit.y + hit.h) {
      const first = last === 1 ? 1 : -1;
      for (let k = 0; k < 2 && out.side === 2; k++) {
        const side = k === 0 ? first : first === 1 ? -1 : 1;
        const x = headX + side * (halfW + 8 + w / 2);
        if (x - w / 2 < 4 || x + w / 2 > screenW - 4) continue;
        let y = Math.max(below, headY + h / 2);
        // Another panel there: below that one, as long as it is still beside the head.
        const other = panelAt(panels, x, y, w, h, 0);
        if (other) y = other.y + other.h + PANEL_GAP + h;
        if (y - h > headY + headR || panelAt(panels, x, y, w, h, 0)) continue;
        out.side = side;
        out.cx = x;
        out.bottom = y;
      }
    }
  }
  if (out.side === 2) {
    // Panels hang below each other ("RECONNECTING…" under the clock): below all of them.
    for (let i = 0; i < panels.length; i++) {
      const p = panelAt(panels, out.cx, out.bottom, w, h, 0);
      if (!p) break;
      out.bottom = p.y + p.h + PANEL_GAP + h;
    }
  }
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    if (out.cx + w / 2 > p.x && out.cx - w / 2 < p.x + p.w && out.bottom - h >= p.y + p.h) out.floor = Math.max(out.floor, p.y + p.h + PANEL_GAP + h);
  }
}

/** Moves the arrow at `p` (`r` = half its size) out from under the HUD: down, or towards the middle of the screen, whichever is nearer. */
export function clearPointer(p: { x: number; y: number }, r: number, panels: readonly PanelRect[], screenW: number): void {
  for (let i = 0; i < panels.length; i++) {
    const q = panels[i];
    if (p.x + r <= q.x || p.x - r >= q.x + q.w || p.y + r <= q.y || p.y - r >= q.y + q.h) continue;
    const down = q.y + q.h + r - p.y;
    const aside = q.x + q.w / 2 < screenW / 2 ? q.x + q.w + r - p.x : q.x - r - p.x;
    if (down <= Math.abs(aside)) p.y += down;
    else p.x += aside;
  }
}

/** Moves the upper box `a` up as far as the HUD allows, and `b` down by the rest. */
function part(a: PlateBox, b: PlateBox, push: number): void {
  const up = Math.min(push, Math.max(0, a.bottom + a.dy - (a.floor ?? -Infinity)));
  a.dy -= up;
  b.dy += push - up;
}

/**
 * Pushes overlapping plates apart vertically (the higher one moves up, but never under a panel of the HUD: then the lower one moves
 * down). A few relaxation passes are plenty for the handful of people on screen.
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
        if (aBot <= bBot) part(a, b, push);
        else part(b, a, push);
        moved = true;
      }
    }
    if (!moved) break;
  }
}
