// First-person weapon view. Each weapon is a stack of pre-rendered layers (gfx.ts, #66: body, slide, energy cell, ...),
// scaled once for the current screen size and animated with cheap 2D transforms: the whole gun (idle sway, recoil
// springs, reload dip, switch lower/raise, death drop) and each layer by the tracks in its manifest (slide kick, cell
// swap). A weapon whose sprites are missing or still loading is baked from its procedural model (gunModel.ts).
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
import type { GfxKey, GfxLayer, GfxPose, GfxStore } from './gfx';
import { bakeGfx, createGfxPose, gfx, sampleTrack, trackEnd } from './gfx';
import { buildGunModel, drawGunBody, modelBounds, placePoint, project, shadeModel } from './gunModel';
import type { Rng } from './rng';
import type { SpriteCache } from './sprites';
import { drawSheet } from './sprites';

/** One layer, scaled for the screen. All positions in CSS px relative to the projection centre. */
interface GunLayer {
  image: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
  pivotX: number;
  pivotY: number;
  rest: number;
  hideMirrored: boolean;
  /** See GfxLayer.plane. */
  plane: GfxLayer['plane'] | null;
  fire: readonly GfxKey[] | null;
  reload: readonly GfxKey[] | null;
  idle: readonly GfxKey[] | null;
  /** The part near the muzzle as the flash lights it (null: too far away). */
  lit: { image: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null;
}

interface GunSprite {
  /** Draw order, bottom first. */
  layers: GunLayer[];
  /** Grip pivot and muzzle relative to the projection centre = vanishing point of the barrel (CSS px). */
  gripX: number;
  gripY: number;
  muzzleX: number;
  muzzleY: number;
  /** Where and when (reload progress) the energy cell leaves and enters the gun; null without a loose cell layer. */
  cell: { x: number; y: number; out: number; in: number } | null;
  /** Movement of the whole gun at the bottom of a reload. */
  pose: { dipX: number; dipY: number; rot: number };
  /** Baked from the procedural model: replaced as soon as the rendered sprites are there. */
  fallback: boolean;
}

/** Reload movement of a gun without its own pose. */
const DEFAULT_POSE = { dipX: 0.06, dipY: 0.34, rot: -0.42 };

interface RecoilProfile {
  /** Peak backwards kick as a fraction of the gun reference size. */
  kick: number;
  /** Peak muzzle rise (radians). */
  rise: number;
  stiffness: number;
  damping: number;
  /** Muzzle burst: drawn frame width (fraction of reference size) and lifetime (ms). */
  flashSize: number;
  flashMs: number;
}

const RECOIL: Record<AnyWeaponId, RecoilProfile> = {
  blaster: { kick: 0.07, rise: 0.11, stiffness: 340, damping: 24, flashSize: 0.46, flashMs: 75 },
  rifle: { kick: 0.045, rise: 0.05, stiffness: 560, damping: 34, flashSize: 0.4, flashMs: 60 },
  rail: { kick: 0.13, rise: 0.2, stiffness: 150, damping: 15, flashSize: 0.52, flashMs: 120 },
  // Bonus weapon (ADR-0034): a heavy, slow push rather than a snap.
  nova: { kick: 0.11, rise: 0.15, stiffness: 170, damping: 17, flashSize: 0.56, flashMs: 130 },
};

const MUZZLE_SHEET = { blaster: 'muzzle-blaster', rifle: 'muzzle-rifle', rail: 'muzzle-rail', nova: 'muzzle-nova' } as const;

/** The flash lights the gun this long (ms) and this far from the muzzle (fraction of the reference size). */
const LIT_MS = 55;
const LIT_RADIUS = 0.34;

/** Geometry a weapon is built from: the Nova Cannon (ADR-0034) is the lance frame with its sand accent. */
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
  /** Where the shot goes: the burst points there (NaN: at the crosshair). */
  private aimX = NaN;
  private aimY = NaN;
  /** Strength of the flash light on the gun this frame. */
  private litK = 0;
  private lastFireT = -Infinity;
  private reloadT0 = -Infinity;
  private reloadMs = 0;
  /** Reload progress of this frame (null = not reloading). */
  private reloadP: number | null = null;
  private cueP = 0;
  private reducedMotion = false;
  private gfxVersion = -1;
  private readonly pose: GfxPose = createGfxPose();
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
  private readonly accents: Record<AnyWeaponId, ColorEntry>;

  constructor(
    private readonly create: CanvasFactory,
    private readonly colors: ColorTable,
    private readonly spritesCache: SpriteCache,
    private readonly rng: Rng,
    private readonly store: GfxStore = gfx,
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
    this.gfxVersion = this.store.version;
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

  /** Swaps in rendered sprites that finished loading after resize(): one weapon per frame. */
  private refreshSprites(): void {
    if (this.gfxVersion === this.store.version) return;
    for (const [id, sp] of this.sprites) {
      if (!sp.fallback || !this.store.ready(id)) continue;
      this.sprites.set(id, this.bake(id));
      return;
    }
    this.gfxVersion = this.store.version;
  }

  private bake(id: AnyWeaponId): GunSprite {
    return this.bakeLayers(id) ?? this.bakeModel(id);
  }

  /** Scales the pre-rendered layers for this screen; null when the weapon has none (yet). */
  private bakeLayers(id: AnyWeaponId): GunSprite | null {
    const m = this.store.manifest(id);
    if (!m || m.kind !== 'gun' || !m.points.grip || !m.points.muzzle || !this.store.ready(id)) return null;
    const G = this.ref;
    const layers: GunLayer[] = [];
    for (const l of m.layers) {
      const img = this.store.image(l);
      if (!img) return null;
      const w = l.w * G;
      const h = l.h * G;
      const image = bakeGfx(this.create, img, l, w * this.dpr, h * this.dpr);
      layers.push({
        image,
        x: l.x * G,
        y: l.y * G,
        w,
        h,
        pivotX: l.pivot[0] * G,
        pivotY: l.pivot[1] * G,
        rest: l.rest,
        hideMirrored: l.hideMirrored === true,
        plane: l.plane ?? null,
        fire: l.fire ?? null,
        reload: l.reload ?? null,
        idle: l.idle ?? null,
        lit: l.rest > 0 ? this.bakeLit(image, l.x * G, l.y * G, w, h, m.points.muzzle, this.accents[id]) : null,
      });
    }
    const loose = m.layers.find((l) => l.rest === 0 && l.reload);
    const seen = loose?.reload?.filter((k) => k[5] > 0) ?? [];
    const cell = loose && seen.length > 1 ? { x: loose.pivot[0] * G, y: loose.pivot[1] * G, out: seen[0][0], in: seen[seen.length - 1][0] } : null;
    const [gx, gy] = m.points.grip;
    const [mx, my] = m.points.muzzle;
    return { layers, gripX: gx * G, gripY: gy * G, muzzleX: mx * G, muzzleY: my * G, cell, pose: m.pose ?? DEFAULT_POSE, fallback: false };
  }

  /** The part of a layer near the muzzle, brightened by the discharge: its own shading, dodged with the accent colour. */
  private bakeLit(image: HTMLCanvasElement, x: number, y: number, w: number, h: number, muzzle: readonly [number, number], accent: ColorEntry): GunLayer['lit'] {
    const r = LIT_RADIUS * this.ref;
    const mx = muzzle[0] * this.ref;
    const my = muzzle[1] * this.ref;
    const x0 = Math.max(x, mx - r);
    const y0 = Math.max(y, my - r);
    const cw = Math.min(x + w, mx + r) - x0;
    const ch = Math.min(y + h, my + r) - y0;
    if (cw < 2 || ch < 2) return null;
    const dpr = this.dpr;
    const canvas = this.create(Math.ceil(cw * dpr), Math.ceil(ch * dpr));
    const g = get2d(canvas);
    const put = (): void => g.drawImage(image, x - x0, y - y0, w, h);
    g.scale(dpr, dpr);
    put();
    for (const [color, reach] of [
      [accent.rgba(0.8), 1],
      ['rgba(250,251,247,0.55)', 0.5],
    ] as const) {
      const light = g.createRadialGradient(mx - x0, my - y0, 0, mx - x0, my - y0, r * reach);
      light.addColorStop(0, color);
      light.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalCompositeOperation = 'color-dodge';
      g.fillStyle = light;
      g.fillRect(0, 0, cw, ch);
    }
    g.globalCompositeOperation = 'destination-in';
    put();
    return { image: canvas, x: x0, y: y0, w: Math.ceil(cw * dpr) / dpr, h: Math.ceil(ch * dpr) / dpr };
  }

  private bakeModel(id: AnyWeaponId): GunSprite {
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

    const image = this.create(w * dpr, h * dpr);
    const bctx = get2d(image);
    bctx.scale(dpr, dpr);
    drawGunBody(bctx, faces, Math.max(0.75, G / 260));

    const v = { x: 0, y: 0, z: 0 };
    const muzzle = project(placePoint(model.muzzle, model.placement, v), focal, 0, 0, { x: 0, y: 0 });
    const grip = project(placePoint(model.grip, model.placement, v), focal, 0, 0, { x: 0, y: 0 });
    return {
      layers: [{ image, x: -ox, y: -oy, w, h, pivotX: grip.x, pivotY: grip.y, rest: 1, hideMirrored: false, plane: null, fire: null, reload: null, idle: null, lit: null }],
      gripX: grip.x,
      gripY: grip.y,
      muzzleX: muzzle.x,
      muzzleY: muzzle.y,
      cell: null,
      pose: DEFAULT_POSE,
      fallback: true,
    };
  }

  /** Local shot towards (aimX, aimY): kick the springs and start the muzzle flash. */
  fire(weapon: AnyWeaponId, now: number, aimX = NaN, aimY = NaN): void {
    this.aimX = aimX;
    this.aimY = aimY;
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
    this.reducedMotion = hud.reducedMotion === true;
    this.refreshSprites();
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
    this.reloadP = reloadP !== null ? clamp01(reloadP) : null;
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
    const restX = cx + sprite.gripX;
    const restY = cy + sprite.gripY;
    // "Backwards" (towards the shooter) on screen = away from the vanishing point through the grip.
    let backX = restX - cx;
    let backY = restY - cy;
    const backLen = Math.hypot(backX, backY) || 1;
    backX /= backLen;
    backY /= backLen;

    // Idle breathing sway (stronger while not shooting; none with reduced motion).
    const calm = this.reducedMotion ? 0 : clamp01((now - this.lastFireT - 300) / 700);
    const swayX = Math.sin(t * 1.3) * 1.6 * calm;
    const swayY = Math.sin(t * 2.1) * 2.2 * calm;
    const swayRot = Math.sin(t * 0.9) * 0.006 * calm;

    const back = this.kick.x;
    this.px = restX + swayX + backX * back + dip * sprite.pose.dipX * G;
    this.py = restY + swayY + backY * back + dip * sprite.pose.dipY * G - jolt * 0.035 * G + switchLower * 0.95 * G + this.drop.x * 1.1 * G;
    this.rot = swayRot + this.rise.x + dip * sprite.pose.rot + switchLower * 0.3;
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
    return this.toScreen(sprite, sprite.muzzleX, sprite.muzzleY, out);
  }

  /**
   * One-off moments of a reload: 1 = the energy cell just left the gun, 2 = the new one just locked in, 0 = nothing.
   * `out` = where on the screen. Call once per frame after update().
   */
  reloadCue(out: Vec2): 0 | 1 | 2 {
    const from = this.cueP;
    const p = this.reloadP ?? 0;
    this.cueP = p;
    const sprite = this.sprites.get(this.shown);
    if (!sprite?.cell || !this.visible || p <= from) return 0;
    const c = sprite.cell;
    const cue = from < c.out && p >= c.out ? 1 : from < c.in && p >= c.in ? 2 : 0;
    if (cue) this.toScreen(sprite, c.x, c.y, out);
    return cue;
  }

  /** A point of the sprite (relative to the projection centre) under the current gun transform. */
  private toScreen(sprite: GunSprite, sx: number, sy: number, out: Vec2): Vec2 {
    const dx = sx - sprite.gripX;
    const dy = sy - sprite.gripY;
    const c = Math.cos(this.rot);
    const s = Math.sin(this.rot);
    const x = this.px + dx * c - dy * s;
    out.x = this.mirrored ? this.w - x : x;
    out.y = this.py + dx * s + dy * c;
    return out;
  }

  /** Draws one layer, moved by its active track (reload before fire before the idle loop). */
  private drawLayer(ctx: CanvasRenderingContext2D, l: GunLayer, now: number): void {
    if (this.mirrored && l.hideMirrored) return;
    const p = this.pose;
    const shotAge = now - this.lastFireT;
    if (this.reducedMotion) {
      // The gun still dips and kicks as a whole; its parts keep still.
      if (l.rest > 0) this.drawImage(ctx, l, l.rest);
      return;
    }
    if (l.reload && this.reloadP !== null) sampleTrack(l.reload, this.reloadP, p);
    else if (l.fire && this.recoilWeapon === this.shown && shotAge >= 0 && shotAge < trackEnd(l.fire)) {
      // A part that also turns in a loop keeps its angle: the shot adds to it.
      const loop = l.idle ? sampleTrack(l.idle, now % trackEnd(l.idle), p).rot : 0;
      sampleTrack(l.fire, shotAge, p);
      p.rot += loop;
    }
    else if (l.idle) sampleTrack(l.idle, now % trackEnd(l.idle), p);
    else {
      if (l.rest > 0) this.drawImage(ctx, l, l.rest);
      return;
    }
    if (p.alpha <= 0.003) return;
    ctx.save();
    ctx.translate(l.pivotX + p.dx * this.ref, l.pivotY + p.dy * this.ref);
    const m = l.plane;
    if (m) {
      ctx.transform(m[0], m[1], m[2], m[3], 0, 0);
      ctx.rotate(p.rot);
      ctx.transform(m[3], -m[1], -m[2], m[0], 0, 0);
    } else ctx.rotate(p.rot);
    ctx.scale(p.scale, p.scale);
    ctx.translate(-l.pivotX, -l.pivotY);
    this.drawImage(ctx, l, p.alpha);
    ctx.restore();
  }

  private drawImage(ctx: CanvasRenderingContext2D, l: GunLayer, alpha: number): void {
    ctx.globalAlpha = alpha;
    ctx.drawImage(l.image, l.x, l.y, l.w, l.h);
    if (l.lit && this.litK > 0) {
      ctx.globalAlpha = alpha * this.litK;
      ctx.drawImage(l.lit.image, l.lit.x, l.lit.y, l.lit.w, l.lit.h);
    }
    ctx.globalAlpha = 1;
  }

  get isVisible(): boolean {
    return this.visible;
  }

  get currentWeapon(): AnyWeaponId {
    return this.shown;
  }

  /** Draws the weapon (body, muzzle burst). Context transform = CSS px (+ shake). */
  draw(ctx: CanvasRenderingContext2D, now: number, muzzleOut: Vec2): void {
    if (!this.visible) return;
    const sprite = this.sprites.get(this.shown);
    if (!sprite) return;
    // The discharge leaves the far end of the barrel, so the gun covers its root.
    const burst = this.drawMuzzle(ctx, now, muzzleOut);
    const lit = (now - this.flashT0) / LIT_MS;
    this.litK = lit >= 0 && lit < 1 && this.flashWeapon === this.shown && !this.reducedMotion ? 1 - lit * lit : 0;
    ctx.save();
    if (this.mirrored) {
      ctx.translate(this.w, 0);
      ctx.scale(-1, 1);
    }
    ctx.translate(this.px, this.py);
    ctx.rotate(this.rot);
    ctx.translate(-sprite.gripX, -sprite.gripY);
    for (let i = 0; i < sprite.layers.length; i++) this.drawLayer(ctx, sprite.layers[i], now);
    ctx.restore();

    if (!burst) this.drawFallbackBurst(ctx, now, muzzleOut);
  }

  /** Rendered muzzle burst along the shot: strike, full, breaking up. False when it is not loaded. */
  private drawMuzzle(ctx: CanvasRenderingContext2D, now: number, at: Vec2): boolean {
    const prof = RECOIL[this.flashWeapon];
    const age = now - this.flashT0;
    if (!(age >= 0 && age < prof.flashMs) || this.flashWeapon !== this.shown) return true;
    const sheet = this.spritesCache.sheet(MUZZLE_SHEET[this.flashWeapon], this.accents[this.flashWeapon]);
    if (!sheet) return false;
    this.muzzle(at);
    const k = age / prof.flashMs;
    // Along the shot, like the tracer; each shot varies a little in size and is mirrored at random.
    const tx = Number.isFinite(this.aimX) ? this.aimX : this.w / 2;
    const ty = Number.isFinite(this.aimY) ? this.aimY : this.h / 2;
    const rot = Math.atan2(ty - at.y, tx - at.x);
    const size = prof.flashSize * this.ref * (1 + 0.08 * Math.cos(this.flashRot * 3)) * (0.97 + 0.08 * k);
    ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) * 2.2;
    drawSheet(ctx, sheet, this.reducedMotion ? 1 : k < 0.38 ? 0 : k < 0.72 ? 1 : 2, at.x, at.y, size, rot, this.flashRot > Math.PI);
    ctx.globalAlpha = 1;
    return true;
  }

  /** Vector star in screen space, while the rendered burst is missing. */
  private drawFallbackBurst(ctx: CanvasRenderingContext2D, now: number, muzzleOut: Vec2): void {
    const prof = RECOIL[this.flashWeapon];
    const k = (now - this.flashT0) / prof.flashMs;
    this.muzzle(muzzleOut);
    const size = prof.flashSize * 0.5 * this.ref * (0.8 + 0.4 * easeOutCubic(Math.min(1, k * 2)));
    ctx.globalAlpha = 1 - k * k;
    ctx.save();
    ctx.translate(muzzleOut.x, muzzleOut.y);
    ctx.rotate(this.flashRot);
    ctx.drawImage(this.spritesCache.burst(this.accents[this.flashWeapon]), -size / 2, -size / 2, size, size);
    ctx.restore();
    ctx.globalAlpha = 1;
  }
}
