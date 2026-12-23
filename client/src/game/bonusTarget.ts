// The local player's bonus target (SPEC §7.3, ADR-0034): a faceted crystal that appears on the server's (or practice's)
// schedule, lives for BONUS_LIFETIME_MS and is claimed by shooting it. Every player only ever sees their own.
//
// Two frames, like the practice drones (ADR-0031):
//  - world mode (motion sensors active, rear camera): a direction (az / el, degrees) plus a distance, 20-60° to the
//    side of where the camera looked at spawn time, so the player turns to find it (the game shows an edge chevron);
//    world-locked, with a slow drift and a tiny bob;
//  - screen mode (no sensors, front camera, desktop): the crosshair cannot move over the picture, so the cache comes
//    to it: it sweeps a slow figure-eight through the screen centre (eased: it slows down at the centre and at the
//    ends), starting away from the crosshair and crossing it 1.2-3.5 s after it appears and again about 5 s later.
//    The path is pushed away from people's boxes (and the person-first aim rule decides anyway), so a shot aimed at
//    a person never lands on it by accident.
// A world → screen → world round trip (a sensor stall, a hidden page) keeps the world direction: the cache does not
// jump to a new spot while the player turns towards it.
// Hittable once it has mostly warped in, BONUS_CLIENT_MIN_CLAIM_MS after the server spawned it, and before it expires.
//
// Pure: time comes in as arguments (authority clock, ms), randomness from a seeded Rng; no allocation in update().

import { BONUS_CLIENT_MIN_CLAIM_MS } from '../../../shared/constants';
import { Rng } from '../fx/rng';
import { wrapDeg } from '../ar/devicePose';

/** Warp-in duration (ms) and the progress from which it can be hit. */
export const BONUS_WARP_MS = 450;
export const BONUS_HITTABLE_WARP = 0.6;
/** Physical radius used for the apparent size in world mode (hull width = 2 · f · R / distance). */
export const BONUS_RADIUS_M = 0.22;
export const BONUS_DIST_MIN = 3;
export const BONUS_DIST_MAX = 4;
/** World mode: spawn this far to the side of the heading (degrees) and within this elevation band. */
export const BONUS_SIDE_MIN_DEG = 20;
export const BONUS_SIDE_MAX_DEG = 60;
export const BONUS_EL_MIN_DEG = -5;
export const BONUS_EL_MAX_DEG = 12;
/** World-mode drift amplitude (degrees) and bob (degrees). */
const WORLD_DRIFT_DEG = 3;
const WORLD_BOB_DEG = 0.4;
/** Screen mode: figure-eight half-widths (fractions of the view) and path speed (rad/s). */
export const SCREEN_SWEEP_X_MIN = 0.22;
export const SCREEN_SWEEP_X_MAX = 0.3;
export const SCREEN_SWEEP_Y_MIN = 0.08;
export const SCREEN_SWEEP_Y_MAX = 0.11;
const SCREEN_OMEGA_MIN = 0.55;
const SCREEN_OMEGA_MAX = 0.7;
/** Screen mode: the first pass through the crosshair comes this long (s) after the cache appears on screen. */
export const SCREEN_FIRST_PASS_MIN_S = 1.2;
export const SCREEN_FIRST_PASS_MAX_S = 3.5;
/** Reduced motion: the sweep runs at this fraction of its speed (it is the only way to claim, so it stays). */
const REDUCED_SWEEP_SPEED = 0.75;
/** Screen mode: the margin (px) the cache keeps from people's boxes. */
const PERSON_MARGIN_PX = 24;
/** How fast the repulsion offset follows its target (1/s). */
const REPEL_RATE = 3;
/** How fast it drifts back to its path once clear (1/s). */
const RETURN_RATE = 0.25;
/** Screen-mode size: fraction of the short side, clamped (CSS px). */
const SCREEN_SIZE_FRAC = 0.2;
const SCREEN_SIZE_MIN = 60;
const SCREEN_SIZE_MAX = 140;
/** Screen mode: the cache stays within this band (fractions of the view) so it never sits under the HUD panels. */
export const SCREEN_BAND_X = 0.12;
export const SCREEN_BAND_TOP = 0.2;
export const SCREEN_BAND_BOTTOM = 0.74;
/** Reduced motion: only a 1° float. */
const REDUCED_DRIFT_DEG = 1;

export type BonusMode = 'world' | 'screen';

/** Axis-aligned boxes (CSS px) the cache keeps clear of: x, y, w, h per entry, `count` used. */
export interface AvoidBoxes {
  data: Float64Array;
  count: number;
}

export function createAvoidBoxes(capacity = 16): AvoidBoxes {
  return { data: new Float64Array(capacity * 4), count: 0 };
}

export function pushAvoidBox(b: AvoidBoxes, x: number, y: number, w: number, h: number): void {
  if ((b.count + 1) * 4 > b.data.length) return;
  const i = b.count * 4;
  b.data[i] = x;
  b.data[i + 1] = y;
  b.data[i + 2] = w;
  b.data[i + 3] = h;
  b.count++;
}

export class BonusTarget {
  /** A bonus target is live (spawned, not claimed / ended). */
  active = false;
  id = 0;
  /** Authority-clock spawn and expiry (ms). */
  spawnAt = 0;
  expiresAt = 0;
  mode: BonusMode = 'screen';
  /** World mode: base direction (degrees) and distance (m). */
  baseAz = 0;
  baseEl = 0;
  dist = 3.5;
  /** Screen mode: sweep half-widths (fractions of the view), y direction, start time (authority ms) and phase. */
  sweepX = 0.26;
  sweepY = 0.1;
  private sweepDirY = 1;
  private screenT0 = 0;
  private screenPhase = 0;
  /** World mode: baseAz / baseEl were placed for this target (kept across a world → screen → world round trip). */
  private worldPlaced = false;
  /** Current position this frame (world: az / el degrees; screen: CSS px). Written by update(). */
  az = 0;
  el = 0;
  x = 0;
  y = 0;
  /** Screen-mode repulsion offset (CSS px), eased towards its target. */
  private repelX = 0;
  private repelY = 0;
  private phase1 = 0;
  private phase2 = 0;
  private omega1 = 0.9;
  private omega2 = 0.7;
  private readonly rng: Rng;

  constructor(seed = 0xb0a5) {
    this.rng = new Rng(seed);
  }

  /**
   * A new bonus target. World mode places it to one side of `headingAz` (random side); screen mode starts its sweep
   * inside the view of size w × h at authority time `now` (default: the spawn time; later when a screen mounted
   * after the spawn picks it up). Times in the authority clock.
   */
  spawn(id: number, spawnAt: number, expiresAt: number, mode: BonusMode, headingAz: number, headingEl: number, w: number, h: number, now = spawnAt): void {
    this.active = true;
    this.id = id;
    this.spawnAt = spawnAt;
    this.expiresAt = expiresAt;
    this.repelX = 0;
    this.repelY = 0;
    this.phase1 = this.rng.range(0, Math.PI * 2);
    this.phase2 = this.rng.range(0, Math.PI * 2);
    this.omega1 = this.rng.range(0.75, 1.15);
    this.omega2 = this.rng.range(SCREEN_OMEGA_MIN, SCREEN_OMEGA_MAX);
    this.sweepX = this.rng.range(SCREEN_SWEEP_X_MIN, SCREEN_SWEEP_X_MAX);
    this.sweepY = this.rng.range(SCREEN_SWEEP_Y_MIN, SCREEN_SWEEP_Y_MAX);
    this.sweepDirY = this.rng.next() < 0.5 ? -1 : 1;
    this.dist = this.rng.range(BONUS_DIST_MIN, BONUS_DIST_MAX);
    this.worldPlaced = false;
    this.place(mode, headingAz, headingEl, Math.max(spawnAt, now));
  }

  /**
   * Switches frame (motion sensors came / went) at authority time `t`, same id and times. Screen mode starts a new
   * sweep; world mode keeps the direction it had before (else 20-60° beside the heading).
   */
  setMode(mode: BonusMode, t: number, headingAz: number, headingEl: number): void {
    if (!this.active || mode === this.mode || this.frozen) return;
    this.place(mode, headingAz, headingEl, t);
  }

  /** Screen mode: pins it under the crosshair (tests: `__neontag.centerBonus()`). */
  centre(): void {
    this.mode = 'screen';
    this.repelX = 0;
    this.repelY = 0;
    this.frozen = true;
  }

  /** Set by centre(): no drift or repulsion (deterministic tests). */
  frozen = false;

  clear(): void {
    this.active = false;
    this.frozen = false;
  }

  /** Warp-in progress 0..1 at authority time `t`. */
  warp(t: number): number {
    return clamp01((t - this.spawnAt) / BONUS_WARP_MS);
  }

  /** Life left 0..1 (countdown ring). */
  life(t: number): number {
    const span = this.expiresAt - this.spawnAt;
    return span > 0 ? clamp01((this.expiresAt - t) / span) : 0;
  }

  /** Can be claimed now: mostly warped in, the client's minimum claim time passed, not expired (A1). */
  hittable(t: number): boolean {
    return this.active && this.warp(t) >= BONUS_HITTABLE_WARP && t >= this.spawnAt + BONUS_CLIENT_MIN_CLAIM_MS && t < this.expiresAt;
  }

  /**
   * Position this frame. World mode: az / el. Screen mode: x / y in CSS px for a w × h view, kept clear of the
   * `avoid` boxes (people) by a soft push. `dt` in seconds. No allocation.
   */
  update(t: number, dt: number, w: number, h: number, avoid: AvoidBoxes | null, reducedMotion: boolean): void {
    if (!this.active) return;
    const s = (t - this.spawnAt) / 1000;
    if (this.mode === 'world') {
      const amp = reducedMotion ? REDUCED_DRIFT_DEG : WORLD_DRIFT_DEG;
      this.az = wrapDeg(this.baseAz + amp * Math.sin(this.omega1 * s + this.phase1));
      this.el = this.baseEl + (reducedMotion ? 0 : WORLD_BOB_DEG * Math.sin(2.1 * s + this.phase2)) + (amp * 0.4) * Math.sin(this.omega2 * s + this.phase2);
      return;
    }
    let x = w * 0.5;
    let y = h * 0.5;
    if (!this.frozen) {
      // Eased figure-eight through the centre: x ∝ sin u·|sin u|, y ∝ sin 2u·|sin 2u| (both 0 at u = kπ).
      const speed = reducedMotion ? REDUCED_SWEEP_SPEED : 1;
      const u = this.omega2 * speed * Math.max(0, (t - this.screenT0) / 1000) + this.screenPhase;
      const sx = Math.sin(u);
      const sy = Math.sin(2 * u);
      x += w * this.sweepX * sx * Math.abs(sx);
      y += h * this.sweepY * this.sweepDirY * sy * Math.abs(sy);
    }
    // Soft repulsion from people's boxes: the target offset pushes the cache to the nearest outside edge.
    let tx = 0;
    let ty = 0;
    if (avoid && !this.frozen) {
      const r = this.size(w, h, 1) * 0.5 + PERSON_MARGIN_PX;
      const d = avoid.data;
      for (let i = 0; i < avoid.count; i++) {
        const bx = d[i * 4];
        const by = d[i * 4 + 1];
        const bw = d[i * 4 + 2];
        const bh = d[i * 4 + 3];
        const cx = x + this.repelX;
        const cy = y + this.repelY;
        if (cx < bx - r || cx > bx + bw + r || cy < by - r || cy > by + bh + r) continue;
        // Distances to push out through each side; take the shortest (horizontal preferred on ties).
        const left = cx - (bx - r);
        const right = bx + bw + r - cx;
        const up = cy - (by - r);
        const down = by + bh + r - cy;
        const mx = left < right ? -left : right;
        const my = up < down ? -up : down;
        if (Math.abs(mx) <= Math.abs(my)) tx += mx;
        else ty += my;
      }
    }
    // Ease towards the push needed; with nothing to avoid, drift slowly back to the path.
    const k = 1 - Math.exp(-REPEL_RATE * Math.max(0, dt));
    if (tx !== 0 || ty !== 0) {
      this.repelX += tx * k;
      this.repelY += ty * k;
    } else {
      const back = 1 - Math.exp(-RETURN_RATE * Math.max(0, dt));
      this.repelX -= this.repelX * back;
      this.repelY -= this.repelY * back;
    }
    x += this.repelX;
    y += this.repelY;
    // Stay inside the play band: clear of the top bar and the bottom controls (the HUD panels), and the edges.
    const m = this.size(w, h, 1) * 0.6;
    this.x = Math.min(Math.max(m, w * (1 - SCREEN_BAND_X)), Math.max(m, w * SCREEN_BAND_X, x));
    this.y = Math.min(Math.max(m, h * SCREEN_BAND_BOTTOM - m), Math.max(m, h * SCREEN_BAND_TOP + m * 0.5, y));
  }

  /** Screen-mode hull width (CSS px); world mode is sized by the projection (BONUS_RADIUS_M / distance). */
  size(w: number, h: number, grow: number): number {
    const s = Math.min(SCREEN_SIZE_MAX, Math.max(SCREEN_SIZE_MIN, SCREEN_SIZE_FRAC * Math.min(w, h)));
    return s * grow;
  }

  private place(mode: BonusMode, headingAz: number, headingEl: number, t: number): void {
    this.mode = mode;
    this.frozen = false;
    if (mode === 'world') {
      if (!this.worldPlaced) {
        const side = this.rng.next() < 0.5 ? -1 : 1;
        this.baseAz = wrapDeg(headingAz + side * this.rng.range(BONUS_SIDE_MIN_DEG, BONUS_SIDE_MAX_DEG));
        this.baseEl = Math.max(-30, Math.min(30, headingEl * 0.3 + this.rng.range(BONUS_EL_MIN_DEG, BONUS_EL_MAX_DEG)));
        this.worldPlaced = true;
      }
      this.az = this.baseAz;
      this.el = this.baseEl;
      return;
    }
    // Screen: the sweep passes the centre when u = kπ; start so that the first pass comes after
    // SCREEN_FIRST_PASS_MIN..MAX_S (at full speed), on a random side.
    this.screenT0 = t;
    const firstPass = this.rng.range(SCREEN_FIRST_PASS_MIN_S, SCREEN_FIRST_PASS_MAX_S);
    this.screenPhase = (this.rng.next() < 0.5 ? 0 : Math.PI) + Math.PI - this.omega2 * firstPass;
    this.repelX = 0;
    this.repelY = 0;
  }
}

/** Distance (px) from `point` to the cache's core circle (radius 0.5 · size); 0 inside. */
export function bonusDistance(cx: number, cy: number, size: number, px: number, py: number): number {
  return Math.max(0, Math.hypot(px - cx, py - cy) - 0.5 * size);
}

/**
 * Targeting rule (A7, ADR-0034): a person always wins. The bonus is aimed only when the crosshair is within the
 * tolerance of the cache AND not inside any person's (or drone's) hit shape, and it is strictly closer than the
 * best regular target (ties go to the regular target).
 */
export function bonusWinsAim(bonusDist: number | null, tolerancePx: number, regularDist: number | null): boolean {
  if (bonusDist === null || !(bonusDist <= tolerancePx)) return false;
  if (regularDist === null) return true;
  if (regularDist <= 0) return false;
  return bonusDist < regularDist;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
