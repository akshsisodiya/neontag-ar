// First-person weapon view: bakes each gun model (gunModel.ts) into a body sprite + glow sprite
// for the current screen size, then animates it every frame with cheap 2D transforms
// (idle sway, recoil springs, muzzle flash, reload dip, switch lower/raise, death drop).
//
// The sprite is placed so that its projection centre lies on the screen centre: the barrel then
// converges on the crosshair by perspective alone, exactly like a gun held in front of the camera.

import { BONUS_WEAPONS, WEAPONS, WEAPON_IDS, WEAPON_SWITCH_MS } from '../../../shared/constants';
import type { AnyWeaponId, WeaponId } from '../../../shared/constants';
import { isBonusWeaponId, weaponDef } from '../../../shared/rules';
import type { HudRenderState, Vec2 } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import type { Spring } from './easing';
import { clamp, clamp01, easeInCubic, easeInOutCubic, easeOutCubic, springStep } from './easing';
import { buildGunModel, drawGunBody, drawGunEmissive, modelBounds, placePoint, project, shadeModel } from './gunModel';
import type { Rng } from './rng';
import type { SpriteCache } from './sprites';

interface GunSprite {
  body: HTMLCanvasElement;
  glow: HTMLCanvasElement;
  /** Sprite size in CSS px. */
  w: number;
  h: number;
  /** Projection centre (vanishing point of the barrel) inside the sprite (CSS px). */
  ppX: number;
  ppY: number;
  /** Grip pivot and muzzle inside the sprite (CSS px). */
  gripX: number;
  gripY: number;
  muzzleX: number;
  muzzleY: number;
}

interface RecoilProfile {
  /** Peak backwards kick as a fraction of the gun reference size. */
  kick: number;
  /** Peak muzzle rise (radians). */
  rise: number;
  stiffness: number;
  damping: number;
  /** Muzzle flash size (fraction of reference size) and lifetime (ms). */
  flashSize: number;
  flashMs: number;
}

const RECOIL: Record<AnyWeaponId, RecoilProfile> = {
  blaster: { kick: 0.07, rise: 0.11, stiffness: 340, damping: 24, flashSize: 0.42, flashMs: 70 },
  rifle: { kick: 0.045, rise: 0.05, stiffness: 560, damping: 34, flashSize: 0.34, flashMs: 55 },
  rail: { kick: 0.13, rise: 0.2, stiffness: 150, damping: 15, flashSize: 0.75, flashMs: 110 },
  // Bonus weapon (ADR-0034): a heavy, slow push rather than a snap.
  nova: { kick: 0.11, rise: 0.15, stiffness: 170, damping: 17, flashSize: 0.62, flashMs: 120 },
};

/** Geometry a weapon is built from: the Nova Cannon (ADR-0034) is the lance frame in its gold finish. */
function modelOf(id: AnyWeaponId): WeaponId {
  return isBonusWeaponId(id) ? 'rail' : id;
}

/**
 * Gun reference size for a screen (CSS px). Landscape screens get a smaller gun (down to 0.5 x the height from a
 * 2:1 aspect on): the gun hangs at a fixed offset from the crosshair, so on a short, wide view a full-size gun would
 * cover much of the centre-right of the camera image, where opponents are.
 */
export function gunReferenceSize(w: number, h: number): number {
  const landscape = clamp01(w / Math.max(1, h) - 1); // 0 for portrait / square screens, 1 from 2:1 on
  return clamp((0.64 - 0.14 * landscape) * Math.min(w, h), 170, 420);
}

/** Reload pose 0..1 (0 = ready, 1 = fully lowered) for reload progress p. */
export function reloadDip(p: number): number {
  if (p <= 0 || p >= 1) return 0;
  if (p < 0.22) return easeInOutCubic(p / 0.22);
  if (p < 0.78) return 1;
  return 1 - easeInOutCubic((p - 0.78) / 0.22);
}

/**
 * Weapon switch: how far the gun is lowered (0..1) at switch progress p. The old weapon goes down
 * during the first half, the new one comes up during the second half (see switchShowsNew).
 */
export function switchDrop(p: number): number {
  if (p < 0.5) return easeInCubic(clamp01(p / 0.5));
  return 1 - easeOutCubic(clamp01((p - 0.5) / 0.5));
}

export function switchShowsNew(p: number): boolean {
  return p >= 0.5;
}

export class GunView {
  private readonly sprites = new Map<AnyWeaponId, GunSprite>();
  private w = 0;
  private h = 0;
  private dpr = 1;
  private ref = 200;
  private readonly kick: Spring = { x: 0, v: 0 };
  private readonly rise: Spring = { x: 0, v: 0 };
  private readonly drop: Spring = { x: 0, v: 0 };
  private recoilWeapon: AnyWeaponId = 'blaster';
  private flashT0 = -Infinity;
  private flashWeapon: AnyWeaponId = 'blaster';
  private flashRot = 0;
  private lastFireT = -Infinity;
  private reloadT0 = -Infinity;
  private reloadMs = 0;
  private switchT0 = -Infinity;
  private switchFrom: AnyWeaponId = 'blaster';
  private switchTo: AnyWeaponId = 'blaster';
  private shown: AnyWeaponId = 'blaster';
  private lastHudWeapon: AnyWeaponId | null = null;
  // Current transform (CSS px) of the sprite: pivot position + rotation.
  private px = 0;
  private py = 0;
  private rot = 0;
  private visible = false;
  /** Left-handed layout: drawn mirrored around the vertical centre line (bottom-left corner). */
  private mirrored = false;
  private glowAlpha = 1;
  private readonly accents: Record<AnyWeaponId, ColorEntry>;

  constructor(
    private readonly create: CanvasFactory,
    private readonly colors: ColorTable,
    private readonly spritesCache: SpriteCache,
    private readonly rng: Rng,
  ) {
    this.accents = {
      blaster: colors.get(WEAPONS.blaster.accent),
      rifle: colors.get(WEAPONS.rifle.accent),
      rail: colors.get(WEAPONS.rail.accent),
      nova: colors.get(BONUS_WEAPONS.nova.accent),
    };
  }

  resize(w: number, h: number, dpr: number): void {
    if (w === this.w && h === this.h && dpr === this.dpr && this.sprites.size > 0) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.ref = gunReferenceSize(w, h);
    this.sprites.clear();
    if (w <= 0 || h <= 0) return;
    // Bake all three up front so a weapon switch never hitches (bonus weapons: on first use, see sprite()).
    for (const id of WEAPON_IDS) this.sprites.set(id, this.bake(id));
  }

  /** The baked sprite of a weapon; a bonus weapon is baked the first time it is shown. */
  private sprite(id: AnyWeaponId): GunSprite | undefined {
    let sp = this.sprites.get(id);
    if (!sp && isBonusWeaponId(id) && this.w > 0 && this.h > 0) {
      sp = this.bake(id);
      this.sprites.set(id, sp);
    }
    return sp;
  }

  private bake(id: AnyWeaponId): GunSprite {
    const model = buildGunModel(modelOf(id), weaponDef(id).accent);
    const G = this.ref;
    const focal = model.focal * G;
    const b = modelBounds(model, focal);
    const pad = Math.ceil(0.06 * G);
    const w = Math.ceil(b.maxX - b.minX + pad * 2);
    const h = Math.ceil(b.maxY - b.minY + pad * 2);
    const ox = -b.minX + pad;
    const oy = -b.minY + pad;
    const faces = shadeModel(model, focal, ox, oy);
    const dpr = this.dpr;

    const body = this.create(w * dpr, h * dpr);
    const bctx = get2d(body);
    bctx.scale(dpr, dpr);
    drawGunBody(bctx, faces, Math.max(0.75, G / 260));

    // Glow: visible emissive regions, blurred once with shadowBlur (bake time only).
    const emissive = this.create(w * dpr, h * dpr);
    const ectx = get2d(emissive);
    ectx.scale(dpr, dpr);
    drawGunEmissive(ectx, faces);
    const glow = this.create(w * dpr, h * dpr);
    const gctx = get2d(glow);
    gctx.shadowColor = weaponDef(id).accent;
    gctx.shadowBlur = 0.05 * G * dpr;
    gctx.drawImage(emissive, 0, 0);
    gctx.shadowBlur = 0.018 * G * dpr;
    gctx.drawImage(emissive, 0, 0);

    const v = { x: 0, y: 0, z: 0 };
    const p = { x: 0, y: 0 };
    placePoint(model.muzzle, model.placement, v);
    project(v, focal, ox, oy, p);
    const muzzleX = p.x;
    const muzzleY = p.y;
    placePoint(model.grip, model.placement, v);
    project(v, focal, ox, oy, p);
    return { body, glow, w, h, ppX: ox, ppY: oy, gripX: p.x, gripY: p.y, muzzleX, muzzleY };
  }

  /** Local shot: kick the springs and start the muzzle flash. */
  fire(weapon: AnyWeaponId, now: number): void {
    const r = RECOIL[weapon];
    const omega = Math.sqrt(r.stiffness);
    // Velocity impulse that peaks near the profile's kick/rise for this spring.
    this.kick.v += r.kick * this.ref * omega * 1.7;
    this.rise.v += r.rise * omega * 1.7;
    this.recoilWeapon = weapon;
    this.flashT0 = now;
    this.flashWeapon = weapon;
    this.flashRot = this.rng.range(0, Math.PI * 2);
    this.lastFireT = now;
  }

  reload(durationMs: number, now: number): void {
    this.reloadT0 = now;
    this.reloadMs = Math.max(1, durationMs);
  }

  switchWeapon(to: AnyWeaponId, now: number): void {
    if (to === this.shown && now - this.switchT0 > WEAPON_SWITCH_MS) return;
    this.switchFrom = this.shown;
    this.switchTo = to;
    this.switchT0 = now;
    this.reloadT0 = -Infinity;
  }

  clear(): void {
    this.kick.x = this.kick.v = 0;
    this.rise.x = this.rise.v = 0;
    this.flashT0 = -Infinity;
    this.reloadT0 = -Infinity;
    this.switchT0 = -Infinity;
  }

  /** Advances animation state and computes the current transform. */
  update(now: number, dt: number, hud: HudRenderState): void {
    this.mirrored = hud.leftHanded === true;
    const prof = RECOIL[this.recoilWeapon];
    springStep(this.kick, dt, prof.stiffness, prof.damping);
    springStep(this.rise, dt, prof.stiffness, prof.damping);
    springStep(this.drop, dt, 90, 17, hud.dead ? 1 : 0);

    // Track the HUD's weapon; a change without switchWeapon() still animates a raise.
    if (this.lastHudWeapon !== hud.weapon) {
      if (this.lastHudWeapon !== null && hud.weapon !== this.switchTo) {
        this.switchFrom = hud.weapon;
        this.switchTo = hud.weapon;
        this.switchT0 = now - WEAPON_SWITCH_MS * 0.5;
      } else if (this.lastHudWeapon === null) {
        this.shown = hud.weapon;
        this.switchTo = hud.weapon;
      }
      this.lastHudWeapon = hud.weapon;
    }

    // Switch progress: HUD value wins, else our own timer.
    let switchP: number | null = hud.switching;
    if (switchP === null && now - this.switchT0 < WEAPON_SWITCH_MS) switchP = (now - this.switchT0) / WEAPON_SWITCH_MS;
    let switchLower = 0;
    if (switchP !== null) {
      const p = clamp01(switchP);
      switchLower = switchDrop(p);
      this.shown = switchShowsNew(p) ? this.switchTo : this.switchFrom;
    } else {
      this.shown = hud.weapon;
    }

    // Reload progress.
    let reloadP: number | null = hud.reloading;
    if (reloadP === null && now - this.reloadT0 < this.reloadMs) reloadP = (now - this.reloadT0) / this.reloadMs;
    const dip = reloadP !== null ? reloadDip(clamp01(reloadP)) : 0;
    // Small upward jolt as the new cell slots in.
    const jolt = reloadP !== null ? Math.exp(-Math.pow((reloadP - 0.56) / 0.05, 2)) : 0;

    const sprite = this.sprite(this.shown);
    this.visible = !!sprite && hud.showWeapon && hud.zoom <= 1.001 && this.drop.x < 0.98;
    if (!sprite) return;

    const G = this.ref;
    const t = now / 1000;
    const cx = this.w / 2;
    const cy = this.h / 2;
    // Rest pose: projection centre on the screen centre (see header comment).
    const restX = cx - sprite.ppX + sprite.gripX;
    const restY = cy - sprite.ppY + sprite.gripY;
    // "Backwards" (towards the shooter) on screen = away from the vanishing point through the grip.
    let backX = restX - cx;
    let backY = restY - cy;
    const backLen = Math.hypot(backX, backY) || 1;
    backX /= backLen;
    backY /= backLen;

    // Idle breathing sway (stronger while not shooting).
    const calm = clamp01((now - this.lastFireT - 300) / 700);
    const swayX = Math.sin(t * 1.3) * 1.6 * calm;
    const swayY = Math.sin(t * 2.1) * 2.2 * calm;
    const swayRot = Math.sin(t * 0.9) * 0.006 * calm;

    const back = this.kick.x;
    this.px = restX + swayX + backX * back + dip * 0.06 * G;
    this.py = restY + swayY + backY * back + dip * 0.34 * G - jolt * 0.035 * G + switchLower * 0.95 * G + this.drop.x * 1.1 * G;
    this.rot = swayRot + this.rise.x - dip * 0.42 + switchLower * 0.3;

    // Emissive glow: breathes, flashes on fire, drains + recharges during reload, rail recharge.
    let glow = 0.82 + 0.18 * Math.sin(t * 3.2);
    const sinceFire = now - this.lastFireT;
    if (sinceFire >= 0 && sinceFire < 140) glow += 0.6 * (1 - sinceFire / 140);
    if (this.shown === 'rail' && sinceFire >= 0 && sinceFire < WEAPONS.rail.fireIntervalMs) {
      glow *= 0.25 + 0.75 * easeInCubic(sinceFire / WEAPONS.rail.fireIntervalMs);
    }
    if (reloadP !== null) {
      const p = clamp01(reloadP);
      const charge = p < 0.45 ? 0.15 : 0.15 + 0.85 * ((p - 0.45) / 0.55);
      glow *= charge * (0.85 + 0.15 * Math.sin(now * 0.09));
    }
    this.glowAlpha = clamp(glow, 0, 1.4);
  }

  /** Screen position of the current weapon's muzzle (CSS px). */
  muzzle(out: Vec2): Vec2 {
    const sprite = this.sprites.get(this.shown);
    if (!sprite || !this.visible) {
      // Hidden weapon (scoped / dead): shots come from just below the bottom edge.
      out.x = this.w * (this.mirrored ? 0.38 : 0.62);
      out.y = this.h + 10;
      return out;
    }
    const dx = sprite.muzzleX - sprite.gripX;
    const dy = sprite.muzzleY - sprite.gripY;
    const c = Math.cos(this.rot);
    const s = Math.sin(this.rot);
    const x = this.px + dx * c - dy * s;
    out.x = this.mirrored ? this.w - x : x;
    out.y = this.py + dx * s + dy * c;
    return out;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  get currentWeapon(): AnyWeaponId {
    return this.shown;
  }

  /** Draws the weapon (body, glow, muzzle flash). Context transform = CSS px (+ shake). */
  draw(ctx: CanvasRenderingContext2D, now: number, muzzleOut: Vec2): void {
    if (!this.visible) return;
    const sprite = this.sprites.get(this.shown);
    if (!sprite) return;
    ctx.save();
    if (this.mirrored) {
      ctx.translate(this.w, 0);
      ctx.scale(-1, 1);
    }
    ctx.translate(this.px, this.py);
    ctx.rotate(this.rot);
    ctx.translate(-sprite.gripX, -sprite.gripY);
    ctx.drawImage(sprite.body, 0, 0, sprite.w, sprite.h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = Math.min(1, this.glowAlpha);
    ctx.drawImage(sprite.glow, 0, 0, sprite.w, sprite.h);
    if (this.glowAlpha > 1) {
      ctx.globalAlpha = this.glowAlpha - 1;
      ctx.drawImage(sprite.glow, 0, 0, sprite.w, sprite.h);
    }
    ctx.restore();

    // Muzzle flash (screen space at the transformed muzzle point).
    const prof = RECOIL[this.flashWeapon];
    const age = now - this.flashT0;
    if (age >= 0 && age < prof.flashMs && this.flashWeapon === this.shown) {
      this.muzzle(muzzleOut);
      const k = age / prof.flashMs;
      const accent = this.accents[this.flashWeapon];
      const size = prof.flashSize * this.ref * (k < 0.35 ? 0.75 + k : 1.1 - 0.4 * k);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1 - k * k;
      const glowSprite = this.spritesCache.glow(accent);
      const gs = size * 1.5;
      ctx.drawImage(glowSprite, muzzleOut.x - gs / 2, muzzleOut.y - gs / 2, gs, gs);
      ctx.save();
      ctx.translate(muzzleOut.x, muzzleOut.y);
      ctx.rotate(this.flashRot + k * 0.6);
      const flare = this.spritesCache.flare(accent);
      ctx.drawImage(flare, -size / 2, -size / 2, size, size);
      ctx.restore();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
  }
}
