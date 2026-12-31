// The local player's bonus target on the screen (ADR-0034, SPEC §7.3): follows the authority's state, places the target through the
// camera pose (ArView) or on screen away from people, and decides when a shot claims it. Rewards are handled by the caller.
// Everything is allocated once; the frame loop only writes into it.

import { BONUS_WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import { dirFromAzEl, project, toCamera } from '../ar/devicePose';
import type { ActiveBonus, BonusVisual, GameAuthority, ScreenPointer, SfxName } from '../types';
import type { ArView, Scene } from './arView';
import { BonusClaimTracker } from './bonusClaim';
import { BONUS_RADIUS_M, BonusTarget, bonusDistance, bonusWinsAim, createAvoidBoxes, pushAvoidBox } from './bonusTarget';
import { createPointer, edgePointer } from './pointers';

/** Expired bonus target: grey shrink (ms). */
const BONUS_FIZZLE_MS = 300;
/** Spin of the crystal (radians per second). */
const BONUS_SPIN = 0.9;

export class BonusStage {
  readonly field = new BonusTarget();
  readonly visual: BonusVisual = {
    active: false,
    x: 0,
    y: 0,
    size: 0,
    warp: 0,
    life: 0,
    state: 'idle',
    fizzle: 0,
    spin: 0,
    aimed: false,
  };
  readonly pointer: ScreenPointer = { ...createPointer(), kind: 'bonus', color: BONUS_WEAPONS.nova.accent, progress: 1 };
  onScreen = false;
  /** The crosshair is on the bonus target this frame (a shot claims it). */
  aimed = false;
  reducedMotion = false;
  private readonly avoid = createAvoidBoxes();
  private fizzleStart = 0;
  /** Claim shots for the current bonus id (one in flight, retries, the id that ended here). */
  private readonly claims = new BonusClaimTracker();
  private lastStepAt = 0;

  constructor(
    private readonly ar: ArView,
    private readonly scene: Scene,
    private readonly authority: GameAuthority,
    private readonly play: (name: SfxName, volume?: number) => void,
  ) {}

  /** Follows the authority's bonus (spawned while another screen was shown, or withdrawn by a death). */
  private sync(b: ActiveBonus | null, W: number, H: number, serverNow: number): void {
    const f = this.field;
    if (!b) {
      if (f.active && this.visual.state !== 'fizzle') this.clear();
      return;
    }
    if ((f.active && f.id === b.id) || this.claims.isDone(b.id)) return;
    const { ar } = this;
    f.spawn(b.id, b.spawnAt, b.expiresAt, ar.world ? 'world' : 'screen', ar.view.headingAz, ar.view.headingEl, W, H, serverNow);
    this.visual.state = 'idle';
    this.visual.fizzle = 0;
    this.claims.begin(b.id);
  }

  startFizzle(now: number): void {
    if (!this.field.active) return;
    this.visual.state = 'fizzle';
    this.fizzleStart = now;
    this.claims.end(this.field.id);
    this.play('bonus_fizzle', 0.8);
  }

  clear(): void {
    if (this.field.active) this.claims.end(this.field.id);
    this.field.clear();
    this.visual.active = false;
    this.visual.state = 'idle';
    this.visual.aimed = false;
    this.pointer.active = false;
    this.onScreen = false;
    this.aimed = false;
  }

  /** Every frame, after people and drones are known. No allocation. */
  step(now: number, W: number, H: number, serverNow: number): void {
    this.place(now, W, H, serverNow);
    this.lastStepAt = now;
  }

  /** World mode through the camera pose, screen mode clear of people's boxes; an edge chevron while it is off screen. */
  private place(now: number, W: number, H: number, serverNow: number): void {
    this.sync(this.authority.bonus(), W, H, serverNow);
    const { ar, scene } = this;
    const f = this.field;
    const v = this.visual;
    const ptr = this.pointer;
    ptr.active = false;
    this.onScreen = false;
    if (!f.active) {
      v.active = false;
      return;
    }
    if (v.state === 'fizzle') {
      v.fizzle = Math.min(1, (now - this.fizzleStart) / BONUS_FIZZLE_MS);
      if (v.fizzle >= 1) {
        this.clear();
        return;
      }
    } else if (serverNow >= f.expiresAt) {
      // Local hide at the expiry even if bonus_end is late.
      this.startFizzle(now);
    }
    const claim = this.claims.step(now);
    if (claim === 'retry' && v.state === 'claiming') v.state = 'idle';
    // Every claim went unanswered (rate limit, a skewed clock, packet loss): end it here rather than keep a gold
    // lock on a target this client will never claim.
    else if (claim === 'exhausted' && v.state !== 'fizzle') this.startFizzle(now);
    if (v.state !== 'fizzle') f.setMode(ar.world ? 'world' : 'screen', serverNow, ar.view.headingAz, ar.view.headingEl);
    // People's boxes (not drones) for the screen-mode repulsion.
    const avoid = this.avoid;
    avoid.count = 0;
    for (let i = 0; i < scene.targets.length; i++) {
      const t = scene.targets[i];
      if (t.drone) continue;
      const b = t.body.bounds;
      pushAvoidBox(avoid, b.x, b.y, b.w, b.h);
    }
    const dt = this.lastStepAt > 0 ? Math.min(0.05, Math.max(0, (now - this.lastStepAt) / 1000)) : 0;
    f.update(serverNow, dt, W, H, avoid, this.reducedMotion);
    let x: number;
    let y: number;
    let size: number;
    if (f.mode === 'world') {
      dirFromAzEl(f.az, f.el, ar.dir);
      const inFront = project(ar.basis, ar.dir, ar.focal, W / 2, H / 2, ar.proj);
      size = inFront ? Math.min(220, Math.max(28, (2 * ar.focal * BONUS_RADIUS_M) / (f.dist * Math.max(0.05, ar.proj.depth)))) : 0;
      x = ar.proj.x;
      y = ar.proj.y;
      const m = size * 0.5;
      this.onScreen = inFront && x >= -m && x <= W + m && y >= -m && y <= H + m;
      if (!this.onScreen && v.state !== 'fizzle') {
        toCamera(ar.basis, ar.dir, ar.cam);
        edgePointer(ar.cam.x, -ar.cam.y, W, H, 28, ptr);
        ptr.alpha = 0.95;
        ptr.progress = f.life(serverNow);
      }
    } else {
      x = f.x;
      y = f.y;
      size = f.size(W, H, 1);
      this.onScreen = true;
    }
    v.active = this.onScreen;
    v.x = x;
    v.y = y;
    v.size = size;
    v.warp = f.warp(serverNow);
    v.life = f.life(serverNow);
    v.spin = this.reducedMotion ? 0 : (now / 1000) * BONUS_SPIN;
  }

  /**
   * Decides whether the crosshair is on the bonus target (A7: a person always wins). Call after pickAimedTarget.
   * `person`: distance (px) of the aimed person or drone, or null. `off`: nothing can be aimed at (the player is dead).
   */
  aim(W: number, H: number, serverNow: number, tol: number, person: number | null, off: boolean): void {
    const f = this.field;
    const v = this.visual;
    let dist: number | null = null;
    if (f.active && this.onScreen && v.state !== 'fizzle' && f.hittable(serverNow) && !off) {
      dist = bonusDistance(v.x, v.y, v.size, W / 2, H / 2);
    }
    this.aimed = bonusWinsAim(dist, tol, person);
    v.aimed = this.aimed;
  }

  /** A shot at the bonus target: the claim (one in flight per id, at most BONUS_CLAIM_TRIES). */
  claim(seq: number, weapon: AnyWeaponId, now: number): boolean {
    const f = this.field;
    if (!f.active || !this.claims.canClaim(f.id)) return false;
    this.authority.sendShot(seq, weapon, null, f.id);
    this.claims.sent(now);
    this.visual.state = 'claiming';
    return true;
  }
}
