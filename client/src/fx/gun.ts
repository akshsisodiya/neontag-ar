// First-person weapon view. Each weapon is a stack of pre-rendered layers (gfx.ts, #66: body, slide, energy cell, ...),
// scaled once for the current screen size and animated with cheap 2D transforms: the whole gun (idle sway, recoil
// springs, reload dip, switch lower/raise, death drop) and each layer by the tracks in its manifest (slide kick, cell
// swap). While the sprites of a weapon are loading for longer than a moment, or when they failed, a plain barrel is drawn, and everything that hangs on
// it (muzzle position, recoil, burst, tracer origin) works from the manifest, which is part of the bundle.
//
// The decoded images are given back once a gun is copied into its canvases (about 9 MB for all guns). A change of the
// screen size decodes them again; until then the old copies are drawn at the new size. When decoding fails, they are kept
// (no larger than this screen needs) and the images are asked for again a few times (recover()).
//
// The sprite is placed so that its projection centre lies on the screen centre: the barrel then
// converges on the crosshair by perspective alone, exactly like a gun held in front of the camera.

import { BONUS_WEAPONS, WEAPONS, WEAPON_SWITCH_MS } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import type { HudRenderState, Vec2 } from '../types';
import type { CanvasFactory } from './canvas';
import { freeCanvas, get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import type { Spring } from './easing';
import { clamp, clamp01, easeInCubic, easeInOutCubic, easeOutCubic, springStep } from './easing';
import type { GfxKey, GfxLayer, GfxManifest, GfxPose, GfxStore } from './gfx';
import { bakeGfx, createGfxPose, sampleTrack, trackEnd } from './gfx';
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
  /** Where and when (reload progress) the energy cell leaves and enters the gun (see GfxManifest.cell). */
  cell: { x: number; y: number; out: number; in: number } | null;
  /** Movement of the whole gun at the bottom of a reload. */
  pose: { dipX: number; dipY: number; rot: number };
  /** Copied from the images at this size; false: `layers` is empty, or shows the copies of another size. */
  ready: boolean;
}

/** Reload movement of a gun without its own pose. */
const DEFAULT_POSE = { dipX: 0.06, dipY: 0.34, rot: -0.42 };
/** Muzzle and grip of a gun without a manifest (cannot happen in a build): a hand's width below and right of the centre. */
const DEFAULT_MUZZLE = [0.17, 0.35] as const;
const DEFAULT_GRIP = [0.45, 0.82] as const;

/**
 * How near the guns come to the vertical centre line, read from their pictures at rest: [from this far below the centre on, distance], as
 * fractions of the reference size, top first. A new picture of a gun needs new numbers (at the caption's height, 0.15 to 0.4).
 */
const REACH: Record<AnyWeaponId, ReadonlyArray<readonly [number, number]>> = {
  blaster: [[0.29, 0.185], [0.31, 0.147]],
  rifle: [[0.17, 0.27], [0.27, 0.08]],
  rail: [[0.21, 0.17], [0.25, 0.016]],
  nova: [[0.23, 0.19], [0.29, 0.076], [0.33, 0.041]],
};
/** Idle sway, and a little air. */
const REACH_GAP = 5;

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

const ALL_WEAPONS = Object.keys(RECOIL) as AnyWeaponId[];

const MUZZLE_SHEET = { blaster: 'muzzle-blaster', rifle: 'muzzle-rifle', rail: 'muzzle-rail', nova: 'muzzle-nova' } as const;

/** The flash lights the gun this long (ms) and this far from the muzzle (fraction of the reference size). */
const LIT_MS = 55;
/** Reduced motion: how long a gun that was loaded late takes to fade in (ms). */
const FADE_IN_MS = 150;
const LIT_RADIUS = 0.34;
/** Pauses before the images of a gun are asked for again, each after the store itself has given up (ms). */
const RECOVER_MS: readonly number[] = [5000, 15000, 45000];

/** A gun that is still loading after this time: the plain barrel stands in (ms). */
const STAND_IN_MS = 600;

/** Attempts to get the images of a gun that failed. */
interface Recovery {
  tries: number;
  /** Time of the next attempt (NaN: none planned). */
  at: number;
}

/**
 * Gun reference size for a screen (CSS px). Landscape screens get a smaller gun (down to 0.5 x the height from a
 * 2:1 aspect on): the gun hangs at a fixed offset from the crosshair, so on a short, wide view a full-size gun would
 * cover much of the centre-right of the camera image, where opponents are.
 */
export function gunReferenceSize(w: number, h: number): number {
  const landscape = clamp01(w / Math.max(1, h) - 1); // 0 for portrait / square screens, 1 from 2:1 on
  const side = Math.min(w, h);
  // The lowest phones: the buttons beside the gun do not shrink with the screen.
  const low = 1 - 0.13 * landscape * clamp01((360 - side) / 40);
  return clamp((0.64 - 0.14 * landscape) * side * low, 150, 420);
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

/** A layer drawn `k` times as large (same proportions) from the same picture. */
function stretch(l: GunLayer, k: number): GunLayer {
  const lit = l.lit && { image: l.lit.image, x: l.lit.x * k, y: l.lit.y * k, w: l.lit.w * k, h: l.lit.h * k };
  return { ...l, x: l.x * k, y: l.y * k, w: l.w * k, h: l.h * k, pivotX: l.pivotX * k, pivotY: l.pivotY * k, lit };
}

function freeLayer(l: GunLayer): void {
  freeCanvas(l.image);
  freeCanvas(l.lit?.image);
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
  /** Start and current opacity of the fade-in (see FADE_IN_MS). */
  private fadeT0 = -Infinity;
  private fade = 1;
  /** Since when the shown gun has nothing to draw (NaN: it has). */
  private emptySince = NaN;
  private lastFireT = -Infinity;
  private reloadT0 = -Infinity;
  private reloadMs = 0;
  /** Reload progress of this frame (null = not reloading). */
  private reloadP: number | null = null;
  private cueP = 0;
  private reducedMotion = false;
  private gfxVersion = -1;
  /** Some gun is not `ready`: recover() has to look after it. */
  private incomplete = false;
  private readonly recovery: Record<AnyWeaponId, Recovery> = {
    blaster: { tries: 0, at: NaN },
    rifle: { tries: 0, at: NaN },
    rail: { tries: 0, at: NaN },
    nova: { tries: 0, at: NaN },
  };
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
    private readonly store: GfxStore,
  ) {
    this.accents = {
      blaster: colors.get(WEAPONS.blaster.accent),
      rifle: colors.get(WEAPONS.rifle.accent),
      rail: colors.get(WEAPONS.rail.accent),
      nova: colors.get(BONUS_WEAPONS.nova.accent),
    };
  }

  resize(w: number, h: number, dpr: number): void {
    const ref = gunReferenceSize(w, h);
    const same = ref === this.ref && dpr === this.dpr;
    this.w = w;
    this.h = h;
    if (w <= 0 || h <= 0 || (same && this.sprites.size > 0)) return;
    this.dpr = dpr;
    this.ref = ref;
    // All of them up front, so a switch or a bonus weapon never costs a frame. The copies are smaller than the images.
    this.incomplete = false;
    for (const id of ALL_WEAPONS) {
      this.rebake(id);
      // Another chance for a gun that was given up.
      this.recovery[id].tries = 0;
      this.recovery[id].at = NaN;
    }
    this.gfxVersion = this.store.version;
  }

  private rebake(id: AnyWeaponId): void {
    const old = this.sprites.get(id);
    const sp = this.bake(id, old?.layers);
    this.sprites.set(id, sp);
    if (!sp.ready) this.incomplete = true;
    else if (old) for (const l of old.layers) freeLayer(l);
  }

  /**
   * Looks after guns whose images could not be loaded: keeps what there is in good shape, frees the images that did
   * arrive and asks for all of them again, a limited number of times. A gun without copies has a stand-in until then.
   */
  private recover(now: number): void {
    if (!this.incomplete) return;
    let missing = false;
    for (let i = 0; i < ALL_WEAPONS.length; i++) {
      const id = ALL_WEAPONS[i];
      const sp = this.sprites.get(id);
      if (!sp || sp.ready) continue;
      missing = true;
      const r = this.recovery[id];
      if (this.store.failed(id)) {
        this.fit(sp, id);
        this.store.release(id);
        r.at = r.tries < RECOVER_MS.length ? now + RECOVER_MS[r.tries] : NaN;
      } else if (now >= r.at) {
        r.tries++;
        r.at = NaN;
        this.store.request(id);
      }
    }
    this.incomplete = missing;
  }

  /** Copies of a larger screen are scaled down once to this one: sharp, cheap to draw and no larger than needed. */
  private fit(sp: GunSprite, id: AnyWeaponId): void {
    const copies = new Map<HTMLCanvasElement, HTMLCanvasElement>();
    for (let i = 0; i < sp.layers.length; i++) {
      const l = sp.layers[i];
      const w = Math.max(1, Math.round(l.w * this.dpr));
      const h = Math.max(1, Math.round(l.h * this.dpr));
      if (l.image.width <= w || l.image.height <= h) continue;
      let image = copies.get(l.image);
      if (!image) {
        image = this.create(w, h);
        const g = get2d(image);
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(l.image, 0, 0, w, h);
        copies.set(l.image, image);
      }
      freeCanvas(l.lit?.image);
      const lit = l.lit && this.bakeLit(image, l.x, l.y, l.w, l.h, sp.muzzleX, sp.muzzleY, this.accents[id]);
      sp.layers[i] = { ...l, image, lit };
    }
    for (const old of copies.keys()) freeCanvas(old);
  }

  /** Swaps in rendered sprites that finished loading after resize(): one weapon per frame. */
  private refreshSprites(now: number): void {
    if (this.gfxVersion === this.store.version) return;
    for (const [id, sp] of this.sprites) {
      if (sp.ready || !this.store.ready(id)) continue;
      this.rebake(id);
      // A gun that was not there yet is raised into view instead of popping up.
      if (sp.layers.length === 0 && id === this.shown && now - this.switchT0 >= WEAPON_SWITCH_MS) {
        if (this.reducedMotion) this.fadeT0 = now;
        else {
          this.switchFrom = id;
          this.switchTo = id;
          this.switchT0 = now - WEAPON_SWITCH_MS * 0.5;
        }
      }
      return;
    }
    this.gfxVersion = this.store.version;
  }

  /**
   * Places a weapon on this screen and scales its pre-rendered layers. While they are not decoded, `old` (the layers of
   * another screen size) stands in.
   */
  private bake(id: AnyWeaponId, old: readonly GunLayer[] = []): GunSprite {
    const m = this.store.manifest(id);
    const G = this.ref;
    const [gx, gy] = m?.points.grip ?? DEFAULT_GRIP;
    const [mx, my] = m?.points.muzzle ?? DEFAULT_MUZZLE;
    const ready = this.store.ready(id);
    const cell = m?.cell;
    let layers: GunLayer[] = [];
    if (m && ready) {
      layers = this.bakeLayers(id, m, [mx, my]);
      this.store.release(id);
    } else {
      this.store.request(id);
      const k = old.length > 0 && m ? (m.layers[0].w * G) / old[0].w : 1;
      layers = old.map((l) => stretch(l, k));
    }
    return {
      layers,
      gripX: gx * G,
      gripY: gy * G,
      muzzleX: mx * G,
      muzzleY: my * G,
      cell: cell ? { x: cell.at[0] * G, y: cell.at[1] * G, out: cell.out ?? Infinity, in: cell.in } : null,
      pose: m?.pose ?? DEFAULT_POSE,
      ready,
    };
  }

  private bakeLayers(id: AnyWeaponId, m: GfxManifest, muzzle: readonly [number, number]): GunLayer[] {
    const G = this.ref;
    const layers: GunLayer[] = [];
    const copies = new Map<string, HTMLCanvasElement>();
    for (const l of m.layers) {
      const img = this.store.image(l);
      if (!img) continue;
      const w = l.w * G;
      const h = l.h * G;
      // Two layers may show the same picture (a cell in place and the same one flying free).
      const image = copies.get(l.file) ?? bakeGfx(this.create, img, l, w * this.dpr, h * this.dpr);
      copies.set(l.file, image);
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
        lit: l.rest > 0 ? this.bakeLit(image, l.x * G, l.y * G, w, h, muzzle[0] * G, muzzle[1] * G, this.accents[id]) : null,
      });
    }
    return layers;
  }

  /** The part of a layer near the muzzle, brightened by the discharge: its own shading, dodged with the accent colour. */
  private bakeLit(image: HTMLCanvasElement, x: number, y: number, w: number, h: number, mx: number, my: number, accent: ColorEntry): GunLayer['lit'] {
    const r = LIT_RADIUS * this.ref;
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
    // Mostly the other half turn, which mirrors the burst: consecutive shots differ.
    this.flashRot = (this.flashRot + this.rng.range(0.6, 1.4) * Math.PI) % (Math.PI * 2);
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
    this.refreshSprites(now);
    this.recover(now);
    this.fade = this.reducedMotion ? clamp01((now - this.fadeT0) / FADE_IN_MS) : 1;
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

    const sprite = this.sprites.get(this.shown);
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

  private drawImage(ctx: CanvasRenderingContext2D, l: GunLayer, opacity: number): void {
    const alpha = opacity * this.fade;
    ctx.globalAlpha = alpha;
    ctx.drawImage(l.image, l.x, l.y, l.w, l.h);
    if (l.lit && this.litK > 0) {
      ctx.globalAlpha = alpha * this.litK;
      ctx.drawImage(l.lit.image, l.lit.x, l.lit.y, l.lit.w, l.lit.h);
    }
    ctx.globalAlpha = 1;
  }

  /** Free px beside the centre line, above `below` px under the centre: there the gun at rest covers nothing. */
  room(below: number): number {
    let free = Infinity;
    if (!this.visible) return free;
    for (const [top, left] of REACH[this.shown]) if (below + REACH_GAP > top * this.ref) free = left * this.ref - REACH_GAP;
    return free;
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
    if (sprite.layers.length > 0) this.emptySince = NaN;
    else {
      if (Number.isNaN(this.emptySince)) this.emptySince = now;
      if (this.store.missed(this.shown) || now - this.emptySince > STAND_IN_MS) this.drawStandIn(ctx, sprite);
    }
    for (let i = 0; i < sprite.layers.length; i++) this.drawLayer(ctx, sprite.layers[i], now);
    ctx.restore();

    if (!burst) this.drawFallbackBurst(ctx, now, muzzleOut);
  }

  /** A plain barrel for a gun whose pictures cannot be loaded, or not soon: shots must not come out of nothing. */
  private drawStandIn(ctx: CanvasRenderingContext2D, { gripX, gripY, muzzleX, muzzleY }: GunSprite): void {
    const G = this.ref;
    const len = Math.hypot(gripX - muzzleX, gripY - muzzleY) || 1;
    const ux = (gripX - muzzleX) / len;
    const uy = (gripY - muzzleY) / len;
    const endX = gripX + ux * 0.6 * G;
    const endY = gripY + uy * 0.6 * G;
    const edge = (x: number, y: number, r: number): void => ctx.lineTo(x - uy * r, y + ux * r);
    ctx.beginPath();
    ctx.moveTo(muzzleX - uy * 0.035 * G, muzzleY + ux * 0.035 * G);
    edge(endX, endY, 0.2 * G);
    edge(endX, endY, -0.2 * G);
    edge(muzzleX, muzzleY, -0.035 * G);
    ctx.closePath();
    ctx.fillStyle = '#23292D';
    ctx.fill();
    ctx.strokeStyle = this.accents[this.shown].css;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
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
    // Along the shot, like the tracer; each shot varies a little in size and is mostly mirrored against the last one.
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
