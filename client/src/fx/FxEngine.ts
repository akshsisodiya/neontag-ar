// FxEngine: the canvas overlay renderer drawn over the camera image (SPEC §6).
//
// Frame order: debug skeletons -> practice drones -> per-body effects (hit flash, scorch marks, shields) ->
// nameplates -> particles / tracers / impact flashes / damage numbers -> crosshair ->
// first-person weapon (or scope) -> full-screen effects.
//
// Event methods (fire, confirmHit, ...) only queue commands; they are executed at the start of
// the next render() with that frame's time and bodies, so every effect starts exactly on the frame
// it becomes visible and uses the freshest body. Effects attached to a person store a body anchor
// (u, v) + trackId and are re-projected from that track's latest body every frame; if the track
// disappears the last known body is kept and the effect fades out.

import { BONUS_WEAPONS, WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId, HitZone } from '../../../shared/constants';
import { isAnyWeaponId, isBonusWeaponId, weaponDef } from '../../../shared/rules';
import type {
  BodyAnchor,
  BodyShapes,
  FxEngineApi,
  HudRenderState,
  LocalHitInfo,
  RenderTarget,
  TargetLabel,
  Vec2,
} from '../types';
import {
  anchorToScreen,
  copyBodyInto,
  createBodyShapes,
  defaultAnchor,
  isBodyUsable,
  pickGunHand,
  sampleBodyPoint,
  screenToAnchor,
  torsoCentre,
} from './anchor';
import type { CanvasFactory } from './canvas';
import { defaultCanvasFactory, get2d } from './canvas';
import type { ColorEntry } from './color';
import { ColorTable } from './color';
import { CrosshairRenderer } from './crosshair';
import { BonusRenderer, PEARL } from './bonus';
import { DroneRenderer } from './drone';
import { clamp, clamp01, easeInQuad, easeOutBack, easeOutCubic, lerp } from './easing';
import { GunView } from './gun';
import { declutterPlates, NameplateRenderer, PlateState } from './nameplate';
import type { PlateBox } from './nameplate';
import { drawParticles, MAX_PARTICLES, ParticleSystem, PK_EMBER, PK_PIXEL, PK_SMOKE, PK_SPARK } from './particles';
import { Rng } from './rng';
import { ScreenFx } from './screenFx';
import { SpriteCache } from './sprites';
import type { TextSprite, TextStyle } from './text';
import { makeStyle, TextCache } from './text';

export interface FxEngineOptions {
  /** Offscreen canvas factory (tests inject a mock; default: document.createElement). */
  createCanvas?: CanvasFactory;
  /** Seed for the effect RNG (deterministic screenshots). */
  seed?: number;
}

/** Effect size factor for a body (far people get smaller effects). */
export function fxScale(bodyScale: number): number {
  return clamp((Number.isFinite(bodyScale) ? bodyScale : 90) / 90, 0.45, 1.6);
}

const TRACK_FADE_MS = 350;
const TRACK_KEEP_MS = 5000;
const MAX_PENDING = 128;
const SHIELD_COLOR = '#7DF9FF';
const GOLD = '#FFD23F';
const BLOCK_BLUE = '#4DA6FF';

const TRACER: Record<AnyWeaponId, { life: number; width: number }> = {
  blaster: { life: 125, width: 6 },
  rifle: { life: 90, width: 4.4 },
  rail: { life: 160, width: 13 },
  nova: { life: 170, width: 11 },
};
const IMPACT_POWER: Record<AnyWeaponId, number> = { blaster: 1, rifle: 0.72, rail: 1.8, nova: 1.6 };
/** Bonus shield hex shell: resting alpha and the flare after an absorbed hit (ADR-0034). */
const SHELL_ALPHA = 0.22;
const SHELL_FLARE_ALPHA = 0.6;
const SHELL_FLARE_MS = 250;

/** Upper bound on live scorch marks (oldest dropped first). */
const MAX_SCORCHES = 24;

/** Floating damage number lifetime (rise + fade), per SPEC §6. */
const NUMBER_LIFE_MS = 800;
/** Hits on the same target within this window add into the previous number. */
const MERGE_WINDOW_MS = 260;

/** Resolution of the body-flash glow buffer relative to CSS pixels (upscaling softens edges). */
const FLASH_RES = 1 / 5;

interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Where an effect lives: a body anchor of a track, or a fixed screen point (trackId < 0). */
interface Attach {
  trackId: number;
  u: number;
  v: number;
  x: number;
  y: number;
}

interface TimedFx {
  t0: number;
  life: number;
}

interface TracerFx extends TimedFx {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: ColorEntry;
  /** Weapon accent (rail spiral), so the beam ties in with the weapon's own muzzle flash. */
  accent: ColorEntry;
  width: number;
  rail: boolean;
  phase: number;
}

const FLASH_GLOW = 0;
const FLASH_FLARE = 1;

interface FlashFx extends TimedFx {
  at: Attach;
  color: ColorEntry;
  size: number;
  kind: number;
  rot: number;
}

interface RingFx extends TimedFx {
  at: Attach;
  color: ColorEntry;
  r0: number;
  r1: number;
}

interface ScorchFx extends TimedFx {
  at: Attach;
  color: ColorEntry;
  size: number;
  seed: number;
}

interface BodyFlashFx extends TimedFx {
  trackId: number;
  color: ColorEntry;
  strength: number;
}

interface TextFx extends TimedFx {
  at: Attach;
  sprite: TextSprite;
  caption: TextSprite | null;
  /** Last time the value changed (rapid hits accumulate into one number); drives pop + fade. */
  t1: number;
  /** Damage shown (0 for the kill stamp). */
  value: number;
  zone: HitZone;
  bucket: number;
  /** Horizontal offset from the anchor at spawn; eases to `dx` over the lifetime. */
  dx0: number;
  dx: number;
  rise: number;
  stamp: boolean;
  /** Caption drawn under the number instead of above it (head hits, to clear the nameplate). */
  capBelow: boolean;
}

interface TrackState {
  id: number;
  body: BodyShapes;
  present: boolean;
  lastSeen: number;
  alpha: number;
  label: TargetLabel | null;
  color: ColorEntry | null;
  plate: PlateState;
  shieldHitT0: number;
  /** A practice drone (its kill shows "DESTROYED"; it trails sparks and smoke when damaged). */
  isDrone: boolean;
  /** Last spark / smoke emission of a damaged drone. */
  smokeT: number;
  /** Last hit absorbed by a bonus shield (shell flare). */
  bonusShieldHitT0: number;
}

/** A damaged practice drone emits a spark / smoke puff this often (ms). */
const DRONE_SMOKE_MS = 120;

type Command =
  | { k: 'fire'; weapon: AnyWeaponId; x: number; y: number; hit: LocalHitInfo | null; color: string }
  | { k: 'confirm'; hit: LocalHitInfo | null; damage: number; killed: boolean; shielded: number }
  | { k: 'shieldHit'; trackId: number; anchor: BodyAnchor | null; absorbed: number; broke: boolean }
  | { k: 'shieldTaken'; amount: number }
  | { k: 'bonusClaimed'; x: number; y: number; size: number }
  | { k: 'blocked'; trackId: number | null; anchor: BodyAnchor | null }
  | { k: 'remoteFire'; trackId: number; color: string }
  | { k: 'remoteImpact'; trackId: number; anchor: BodyAnchor | null; zone: HitZone; color: string; killed: boolean }
  | { k: 'damage'; amount: number; color: string }
  | { k: 'death' }
  | { k: 'respawn' }
  | { k: 'reload'; weapon: AnyWeaponId; durationMs: number }
  | { k: 'switch'; weapon: AnyWeaponId };

function copyHit(hit: LocalHitInfo | null): LocalHitInfo | null {
  if (!hit) return null;
  return { trackId: hit.trackId, zone: hit.zone, anchor: { u: hit.anchor.u, v: hit.anchor.v } };
}

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function isWeaponId(w: unknown): w is AnyWeaponId {
  return isAnyWeaponId(w);
}

function safeWeapon(w: AnyWeaponId): AnyWeaponId {
  return isWeaponId(w) ? w : 'blaster';
}

/** Scorch visibility over its life k in [0, 1]: full for the first 45 %, then a linear fade. */
function scorchFade(k: number): number {
  return k < 0.45 ? 1 : clamp01(1 - (k - 0.45) / 0.55);
}

/** Removes expired timed effects in place (no allocation). */
function compact<T extends TimedFx>(list: T[], now: number): void {
  let w = 0;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (now - e.t0 < e.life) list[w++] = e;
  }
  list.length = w;
}

export class FxEngine implements FxEngineApi {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly create: CanvasFactory;
  private readonly colors = new ColorTable();
  private readonly sprites: SpriteCache;
  private readonly text: TextCache;
  private readonly rng: Rng;
  private readonly particles = new ParticleSystem(MAX_PARTICLES);
  private readonly gun: GunView;
  private readonly crosshair: CrosshairRenderer;
  private readonly plates: NameplateRenderer;
  private readonly screen: ScreenFx;
  private readonly drones: DroneRenderer;
  private readonly bonus: BonusRenderer;

  private w = 0;
  private h = 0;
  private dpr = 1;
  private lastNow = NaN;
  private hudWeapon: AnyWeaponId = 'blaster';

  private readonly tracks = new Map<number, TrackState>();
  private readonly pending: Command[] = [];
  private readonly tracers: TracerFx[] = [];
  private readonly flashes: FlashFx[] = [];
  private readonly rings: RingFx[] = [];
  private readonly scorches: ScorchFx[] = [];
  private readonly bodyFlashes: BodyFlashFx[] = [];
  private flashCanvas: HTMLCanvasElement | null = null;
  private flashCtx: CanvasRenderingContext2D | null = null;
  private flashW = 0;
  private flashH = 0;
  private readonly bounds: Bounds = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private readonly texts: TextFx[] = [];
  private readonly ripples: RingFx[] = [];
  private readonly plateBoxes: PlateBox[] = [];
  private readonly plateTargets: RenderTarget[] = [];
  private numberSide = 1;
  /** Colour of the local player's latest shot (attacker colour for kills confirmed later). */
  private localColor: ColorEntry;

  // Scratch objects (reused every frame — no per-frame allocation).
  private readonly p0: Vec2 = { x: 0, y: 0 };
  private readonly p1: Vec2 = { x: 0, y: 0 };
  private readonly p2: Vec2 = { x: 0, y: 0 };
  private readonly a0: BodyAnchor = { u: 0, v: 0 };
  private readonly shake: Vec2 = { x: 0, y: 0 };

  private readonly white: ColorEntry;
  private readonly gold: ColorEntry;
  private readonly shieldColor: ColorEntry;
  private readonly blockColor: ColorEntry;
  private readonly pearl: ColorEntry;
  private readonly bonusGold: ColorEntry;
  private readonly skeletonColor: ColorEntry;

  private readonly numberStyle: TextStyle = makeStyle({ size: 22, weight: 900, strokeWidth: 3.5, letterSpacing: 0.5, stroke: 'rgba(12,4,14,0.92)' });
  private readonly captionStyle: TextStyle = makeStyle({ size: 11, weight: 900, strokeWidth: 3, letterSpacing: 1.8, fill: GOLD, stroke: 'rgba(30,14,0,0.92)' });
  private readonly stampStyle: TextStyle = makeStyle({
    size: 17,
    weight: 900,
    strokeWidth: 3,
    letterSpacing: 3,
    fill: '#FFFFFF',
    stroke: 'rgba(40,0,10,0.9)',
    glow: '#FF3B5C',
    glowBlur: 10,
  });

  constructor(
    private readonly canvas: HTMLCanvasElement,
    opts: FxEngineOptions = {},
  ) {
    this.create = opts.createCanvas ?? defaultCanvasFactory;
    this.ctx = get2d(canvas);
    this.rng = new Rng(opts.seed ?? 0x51f0a7);
    this.sprites = new SpriteCache(this.create);
    this.text = new TextCache(this.create);
    this.gun = new GunView(this.create, this.colors, this.sprites, this.rng);
    this.crosshair = new CrosshairRenderer(this.colors, this.text);
    this.plates = new NameplateRenderer(this.colors, this.text);
    this.screen = new ScreenFx(this.create, this.colors, this.sprites, this.text, this.rng);
    this.drones = new DroneRenderer(this.create, this.colors, this.sprites);
    this.bonus = new BonusRenderer(this.create);
    this.white = this.colors.get('#FFFFFF');
    this.gold = this.colors.get(GOLD);
    this.shieldColor = this.colors.get(SHIELD_COLOR);
    this.blockColor = this.colors.get(BLOCK_BLUE);
    this.pearl = this.colors.get(PEARL);
    this.bonusGold = this.colors.get(BONUS_WEAPONS.nova.accent);
    this.skeletonColor = this.colors.get('#B6FF00');
    this.localColor = this.colors.get(WEAPONS.blaster.accent);
    this.watchFonts();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  resize(cssW: number, cssH: number, dpr: number): void {
    const w = Math.max(0, Math.round(finiteOr(cssW, 0)));
    const h = Math.max(0, Math.round(finiteOr(cssH, 0)));
    const d = clamp(finiteOr(dpr, 1), 1, 2);
    this.w = w;
    this.h = h;
    this.dpr = d;
    this.canvas.width = Math.max(1, Math.round(w * d));
    this.canvas.height = Math.max(1, Math.round(h * d));
    if (this.canvas.style) {
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    this.text.setDpr(d);
    this.gun.resize(w, h, d);
    this.screen.resize(w, h, d);
  }

  render(now: number, targets: RenderTarget[], hud: HudRenderState): void {
    if (!Number.isFinite(now)) return;
    if (this.w === 0 || this.h === 0) {
      this.autoResize();
      if (this.w === 0 || this.h === 0) return;
    }
    // Defensive: an unknown weapon id (e.g. from an unvalidated message) must not break the frame.
    if (!isWeaponId(hud.weapon)) hud = { ...hud, weapon: 'blaster' };
    const dt = Number.isNaN(this.lastNow) ? 0 : clamp((now - this.lastNow) / 1000, 0, 0.05);
    this.lastNow = now;
    this.hudWeapon = hud.weapon;

    this.syncTracks(now, targets);
    this.processCommands(now);
    this.particles.update(dt);
    this.gun.update(now, dt, hud);
    this.crosshair.update(dt);

    const ctx = this.ctx;
    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // World + HUD-ish layers get the screen shake; full-screen effects do not.
    this.screen.shakeOffset(now, this.shake);
    ctx.setTransform(dpr, 0, 0, dpr, this.shake.x * dpr, this.shake.y * dpr);

    if (hud.showSkeleton) this.drawSkeletons(ctx, targets);
    this.drones.draw(ctx, targets, now, dpr, this.shake.x * dpr, this.shake.y * dpr);
    if (hud.bonus && hud.bonus.active) this.bonus.draw(ctx, hud.bonus, now / 1000, dpr, this.shake.x * dpr, this.shake.y * dpr, hud.reducedMotion === true);
    this.emitDroneDamage(targets, now);
    this.drawBodyFlashes(ctx, now);
    this.drawScorches(ctx, now);
    this.drawShields(ctx, targets, now);
    this.drawRipples(ctx, now);
    this.drawNameplates(ctx, targets, now, dt);
    drawParticles(ctx, this.particles, this.colors, this.sprites, now / 1000);
    this.drawRings(ctx, now);
    this.drawFlashes(ctx, now);
    this.drawTracers(ctx, now);
    if (hud.pointers && hud.pointers.length > 0) {
      this.drones.drawPointers(ctx, hud.pointers, now, dpr, this.shake.x * dpr, this.shake.y * dpr);
      for (let i = 0; i < hud.pointers.length; i++) {
        const p = hud.pointers[i];
        if (p.active && p.kind === 'bonus') this.bonus.drawPointer(ctx, p, now / 1000, dpr, this.shake.x * dpr, this.shake.y * dpr, hud.reducedMotion === true);
      }
    }
    this.drawTexts(ctx, now);

    const aimedLabel = this.aimedLabel(targets);
    const accent = this.colors.get(weaponDef(hud.weapon).accent);
    const scoped = hud.zoom > 1.001;
    if (scoped) this.screen.drawScope(ctx, hud.zoom, accent, now);
    else this.screen.drawScope(ctx, 1, accent, now);
    const reloadP = hud.reloading;
    this.crosshair.draw(ctx, this.w / 2, this.h / 2, hud.crosshair, aimedLabel, now, reloadP, accent, hud.dead ? 0.25 : 1);
    if (!scoped && hud.showWeapon) this.gun.draw(ctx, now, this.p0);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.screen.draw(ctx, hud, now);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    this.collectGarbage(now);
  }

  fire(weapon: AnyWeaponId, aimPoint: Vec2, hit: LocalHitInfo | null, color: string): void {
    this.enqueue({ k: 'fire', weapon: safeWeapon(weapon), x: aimPoint.x, y: aimPoint.y, hit: copyHit(hit), color });
  }

  confirmHit(hit: LocalHitInfo | null, damage: number, killed: boolean, shielded = 0): void {
    this.enqueue({ k: 'confirm', hit: copyHit(hit), damage, killed, shielded: finiteOr(shielded, 0) });
  }

  shieldHit(trackId: number, anchor: BodyAnchor | null, absorbed: number, broke: boolean): void {
    this.enqueue({ k: 'shieldHit', trackId, anchor: anchor ? { u: anchor.u, v: anchor.v } : null, absorbed, broke });
  }

  shieldTaken(absorbed: number): void {
    this.enqueue({ k: 'shieldTaken', amount: absorbed });
  }

  bonusClaimed(x: number, y: number, size: number): void {
    this.enqueue({ k: 'bonusClaimed', x, y, size });
  }

  /** Baked bonus sprites (tests: count and memory budget). */
  get bonusSprites(): { created: number; bytes: number } {
    return { created: this.bonus.created, bytes: this.bonus.bytes };
  }

  blocked(trackId: number | null, anchor: BodyAnchor | null): void {
    this.enqueue({ k: 'blocked', trackId, anchor: anchor ? { u: anchor.u, v: anchor.v } : null });
  }

  remoteFire(trackId: number, color: string): void {
    this.enqueue({ k: 'remoteFire', trackId, color });
  }

  remoteImpact(trackId: number, anchor: BodyAnchor | null, zone: HitZone, color: string, killed: boolean): void {
    this.enqueue({ k: 'remoteImpact', trackId, anchor: anchor ? { u: anchor.u, v: anchor.v } : null, zone, color, killed });
  }

  damageTaken(amount: number, attackerColor: string): void {
    this.enqueue({ k: 'damage', amount, color: attackerColor });
  }

  death(): void {
    this.enqueue({ k: 'death' });
  }

  respawn(): void {
    this.enqueue({ k: 'respawn' });
  }

  reload(weapon: AnyWeaponId, durationMs: number): void {
    this.enqueue({ k: 'reload', weapon: safeWeapon(weapon), durationMs });
  }

  switchWeapon(weapon: AnyWeaponId): void {
    this.enqueue({ k: 'switch', weapon: safeWeapon(weapon) });
  }

  clear(): void {
    this.pending.length = 0;
    this.tracers.length = 0;
    this.flashes.length = 0;
    this.rings.length = 0;
    this.scorches.length = 0;
    this.bodyFlashes.length = 0;
    this.texts.length = 0;
    this.ripples.length = 0;
    this.particles.clear();
    this.screen.clear();
    this.gun.clear();
    this.crosshair.clear();
    for (const ts of this.tracks.values()) {
      ts.plate.initialized = false;
      ts.shieldHitT0 = -Infinity;
      ts.bonusShieldHitT0 = -Infinity;
    }
  }

  /** Live particle count (diagnostics / tests). */
  get particleCount(): number {
    return this.particles.count;
  }

  /** Number of live non-particle effects (diagnostics / tests). */
  get effectCount(): number {
    return (
      this.tracers.length +
      this.flashes.length +
      this.rings.length +
      this.scorches.length +
      this.bodyFlashes.length +
      this.texts.length +
      this.ripples.length
    );
  }

  // -------------------------------------------------------------------------
  // Frame bookkeeping
  // -------------------------------------------------------------------------

  private autoResize(): void {
    const c = this.canvas;
    const cw = typeof c.clientWidth === 'number' ? c.clientWidth : 0;
    const ch = typeof c.clientHeight === 'number' ? c.clientHeight : 0;
    if (cw > 0 && ch > 0) {
      const dpr = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 1;
      this.resize(cw, ch, Math.min(2, dpr));
    }
  }

  /** Re-rasterise cached text once web fonts finish loading (sprites were drawn with fallbacks). */
  private watchFonts(): void {
    if (typeof document === 'undefined' || !document.fonts) return;
    const fonts = document.fonts;
    fonts.addEventListener('loadingdone', () => this.text.clear());
  }

  private enqueue(cmd: Command): void {
    if (this.pending.length >= MAX_PENDING) this.pending.shift();
    this.pending.push(cmd);
  }

  private syncTracks(now: number, targets: RenderTarget[]): void {
    for (const ts of this.tracks.values()) ts.present = false;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (!t || !t.body || !isBodyUsable(t.body)) continue;
      let ts = this.tracks.get(t.trackId);
      if (!ts) {
        ts = {
          id: t.trackId,
          body: createBodyShapes(),
          present: true,
          lastSeen: now,
          alpha: 1,
          label: null,
          color: null,
          plate: new PlateState(),
          shieldHitT0: -Infinity,
          isDrone: false,
          smokeT: -Infinity,
          bonusShieldHitT0: -Infinity,
        };
        this.tracks.set(t.trackId, ts);
      }
      copyBodyInto(ts.body, t.body);
      ts.present = true;
      ts.lastSeen = now;
      ts.alpha = clamp01(finiteOr(t.alpha, 1));
      ts.label = t.label;
      ts.isDrone = !!t.drone;
      if (t.label) ts.color = this.colors.get(t.label.color);
    }
  }

  private collectGarbage(now: number): void {
    compact(this.tracers, now);
    compact(this.flashes, now);
    compact(this.rings, now);
    compact(this.scorches, now);
    compact(this.bodyFlashes, now);
    compact(this.texts, now);
    compact(this.ripples, now);
    for (const [id, ts] of this.tracks) {
      if (!ts.present && now - ts.lastSeen > TRACK_KEEP_MS) this.tracks.delete(id);
    }
  }

  /** Opacity multiplier for effects on a track (fades out once the person is no longer tracked). */
  private trackFade(ts: TrackState, now: number): number {
    if (ts.present) return 0.35 + 0.65 * ts.alpha;
    return clamp01(1 - (now - ts.lastSeen) / TRACK_FADE_MS);
  }

  /** Resolves an attachment to a screen position; returns its visibility (0 = skip). */
  private resolve(at: Attach, now: number, out: Vec2): number {
    if (at.trackId < 0) {
      out.x = at.x;
      out.y = at.y;
      return 1;
    }
    const ts = this.tracks.get(at.trackId);
    if (!ts) {
      out.x = at.x;
      out.y = at.y;
      return 0;
    }
    anchorToScreen(ts.body, at.u, at.v, out);
    return this.trackFade(ts, now);
  }

  private attach(trackId: number, u: number, v: number, x: number, y: number): Attach {
    return { trackId, u, v, x, y };
  }

  private aimedLabel(targets: RenderTarget[]): TargetLabel | null {
    for (let i = 0; i < targets.length; i++) if (targets[i].aimed) return targets[i].label;
    return null;
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------

  private processCommands(now: number): void {
    for (let i = 0; i < this.pending.length; i++) {
      const c = this.pending[i];
      switch (c.k) {
        case 'fire':
          this.doFire(c.weapon, finiteOr(c.x, this.w / 2), finiteOr(c.y, this.h / 2), c.hit, c.color, now);
          break;
        case 'confirm':
          this.doConfirm(c.hit, c.damage, c.killed, c.shielded, now);
          break;
        case 'shieldHit':
          this.doShieldHit(c.trackId, c.anchor, c.absorbed, c.broke, now);
          break;
        case 'shieldTaken':
          this.screen.shieldHit(finiteOr(c.amount, 10), now);
          break;
        case 'bonusClaimed':
          this.doBonusClaimed(finiteOr(c.x, this.w / 2), finiteOr(c.y, this.h / 2), finiteOr(c.size, 80), now);
          break;
        case 'blocked':
          this.doBlocked(c.trackId, c.anchor, now);
          break;
        case 'remoteFire':
          this.doRemoteFire(c.trackId, c.color, now);
          break;
        case 'remoteImpact':
          this.doRemoteImpact(c.trackId, c.anchor, c.zone, c.color, c.killed, now);
          break;
        case 'damage':
          this.screen.damage(finiteOr(c.amount, 10), c.color, now);
          break;
        case 'death':
          this.screen.death(now);
          break;
        case 'respawn':
          this.screen.respawn(now);
          break;
        case 'reload':
          this.gun.reload(finiteOr(c.durationMs, weaponDef(c.weapon).reloadMs), now);
          break;
        case 'switch':
          this.gun.switchWeapon(c.weapon, now);
          break;
      }
    }
    this.pending.length = 0;
  }

  private doFire(weapon: AnyWeaponId, x: number, y: number, hit: LocalHitInfo | null, color: string, now: number): void {
    const muzzle = this.gun.muzzle(this.p0);
    const mx = muzzle.x;
    const my = muzzle.y;
    this.gun.fire(weapon, now);
    this.crosshair.fire(weapon);
    // The bonus weapon fires in its own gold (it is told apart from every player colour).
    const col = isBonusWeaponId(weapon) ? this.bonusGold : this.colors.get(color);
    this.localColor = col;
    const tr = TRACER[weapon];

    let ix = x;
    let iy = y;
    const ts = hit ? this.tracks.get(hit.trackId) : undefined;
    if (hit && ts) {
      anchorToScreen(ts.body, hit.anchor.u, hit.anchor.v, this.p1);
      ix = this.p1.x;
      iy = this.p1.y;
    }
    this.tracers.push({
      t0: now,
      life: tr.life,
      x0: mx,
      y0: my,
      x1: ix,
      y1: iy,
      color: col,
      accent: this.colors.get(weaponDef(weapon).accent),
      width: tr.width,
      rail: weapon === 'rail',
      phase: this.rng.range(0, Math.PI * 2),
    });
    if (hit && ts) {
      this.impact(hit.trackId, hit.anchor.u, hit.anchor.v, ix, iy, col, IMPACT_POWER[weapon], hit.zone, now, true);
    } else {
      this.missPuff(ix, iy, col, weapon === 'rail' ? 1.6 : 1, now);
    }
    if (weapon === 'rail') this.screen.shake(3, 150, now);
  }

  private doConfirm(hit: LocalHitInfo | null, damage: number, killed: boolean, shielded: number, now: number): void {
    const head = !!hit && hit.zone === 'head';
    const absorbedAll = shielded > 0 && !(damage > 0);
    this.crosshair.hit(killed, head, now, absorbedAll);
    const ts = hit ? this.tracks.get(hit.trackId) : undefined;
    let s = 1;
    let at: Attach;
    let sideR = 0;
    if (hit && ts && head) {
      // Head hits: the number pops beside the head (attached to the head centre) and drifts
      // outwards, so it never covers the nameplate floating just above the head.
      const hd = ts.body.head;
      s = fxScale(ts.body.scale);
      screenToAnchor(ts.body, hd.c.x, hd.c.y, this.a0);
      at = this.attach(hit.trackId, this.a0.u, this.a0.v, hd.c.x, hd.c.y);
      sideR = Math.max(8, hd.r);
    } else if (hit && ts) {
      s = fxScale(ts.body.scale);
      anchorToScreen(ts.body, hit.anchor.u, hit.anchor.v, this.p1);
      at = this.attach(hit.trackId, hit.anchor.u, hit.anchor.v, this.p1.x, this.p1.y);
    } else {
      at = this.attach(-1, 0, 0, this.w / 2, this.h / 2 - 30);
    }
    const dmg = Math.max(0, Math.round(finiteOr(damage, 0)));
    if (dmg > 0) this.addDamageNumber(at, dmg, hit ? hit.zone : 'torso', s, sideR, now);
    if (killed && hit && ts) this.kill(ts, this.localColor, now);
  }

  private doBlocked(trackId: number | null, anchor: BodyAnchor | null, now: number): void {
    this.crosshair.blocked(now);
    const ts = trackId !== null ? this.tracks.get(trackId) : undefined;
    if (!ts) {
      this.ripples.push({ t0: now, life: 420, at: this.attach(-1, 0, 0, this.w / 2, this.h / 2), color: this.blockColor, r0: 4, r1: 34 });
      return;
    }
    let u: number;
    let v: number;
    if (anchor) {
      u = finiteOr(anchor.u, 0);
      v = finiteOr(anchor.v, 0.4);
    } else {
      torsoCentre(ts.body, this.p1);
      screenToAnchor(ts.body, this.p1.x, this.p1.y, this.a0);
      u = this.a0.u;
      v = this.a0.v;
    }
    anchorToScreen(ts.body, u, v, this.p1);
    const s = fxScale(ts.body.scale);
    ts.shieldHitT0 = now;
    this.ripples.push({ t0: now, life: 480, at: this.attach(ts.id, u, v, this.p1.x, this.p1.y), color: this.shieldColor, r0: 4 * s, r1: 0.9 * ts.body.scale });
    this.flashes.push({ t0: now, life: 140, at: this.attach(ts.id, u, v, this.p1.x, this.p1.y), color: this.blockColor, size: 60 * s, kind: FLASH_GLOW, rot: 0 });
    // Deflected sparks.
    for (let i = 0; i < 10; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const sp = this.rng.range(140, 380) * s;
      this.particles.spawn(PK_SPARK, this.blockColor.id, this.p1.x, this.p1.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 60 * s, this.rng.range(0.15, 0.32), 1, 5, 700 * s, this.rng.next());
    }
  }

  /** A bonus shield on a visible body absorbed a hit: shell flare, pearl ripple and sparks; 8 shards when it broke. */
  private doShieldHit(trackId: number, anchor: BodyAnchor | null, absorbed: number, broke: boolean, now: number): void {
    const ts = this.tracks.get(trackId);
    if (!ts) return;
    ts.bonusShieldHitT0 = now;
    let u: number;
    let v: number;
    if (anchor && Number.isFinite(anchor.u) && Number.isFinite(anchor.v)) {
      u = anchor.u;
      v = anchor.v;
    } else {
      torsoCentre(ts.body, this.p1);
      screenToAnchor(ts.body, this.p1.x, this.p1.y, this.a0);
      u = this.a0.u;
      v = this.a0.v;
    }
    anchorToScreen(ts.body, u, v, this.p1);
    const s = fxScale(ts.body.scale);
    this.ripples.push({ t0: now, life: 420, at: this.attach(ts.id, u, v, this.p1.x, this.p1.y), color: this.pearl, r0: 4 * s, r1: 0.7 * ts.body.scale });
    const n = broke ? 8 : 5 + Math.min(5, Math.round(absorbed / 15));
    for (let i = 0; i < n; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const sp = this.rng.range(broke ? 160 : 100, broke ? 420 : 260) * s;
      this.particles.spawn(broke ? PK_PIXEL : PK_SPARK, this.pearl.id, this.p1.x, this.p1.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 60 * s, this.rng.range(0.2, broke ? 0.55 : 0.3), broke ? 3.2 * s : 1, broke ? 3 : 4, 650 * s, this.rng.next());
    }
  }

  /** The local bonus target was claimed: gold shards burst out of it and one ring wave. */
  private doBonusClaimed(x: number, y: number, size: number, now: number): void {
    const s = clamp(size / 90, 0.6, 1.6);
    const at = this.attach(-1, 0, 0, x, y);
    this.rings.push({ t0: now, life: 450, at, color: this.bonusGold, r0: 0.3 * size, r1: 1.4 * size });
    this.flashes.push({ t0: now, life: 180, at: { ...at }, color: this.bonusGold, size: 1.3 * size, kind: FLASH_GLOW, rot: 0 });
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const sp = this.rng.range(150, 340) * s;
      this.particles.spawn(PK_PIXEL, i % 3 === 0 ? this.white.id : this.bonusGold.id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp - 40 * s, this.rng.range(0.3, 0.45), this.rng.range(2.5, 4.5) * s, 3, 420 * s, this.rng.next());
    }
  }

  private doRemoteFire(trackId: number, color: string, now: number): void {
    const ts = this.tracks.get(trackId);
    if (!ts) return;
    const body = ts.body;
    const col = this.colors.get(color);
    const hand = pickGunHand(body);
    let x: number;
    let y: number;
    if (hand >= 0) {
      x = body.hands[hand].x;
      y = body.hands[hand].y;
    } else {
      anchorToScreen(body, 0, 0.9, this.p1);
      x = this.p1.x;
      y = this.p1.y;
    }
    screenToAnchor(body, x, y, this.a0);
    const s = fxScale(body.scale);
    const at = this.attach(trackId, this.a0.u, this.a0.v, x, y);
    this.flashes.push({ t0: now, life: 95, at, color: col, size: 58 * s, kind: FLASH_FLARE, rot: this.rng.range(0, Math.PI) });
    this.flashes.push({ t0: now, life: 160, at: { ...at }, color: col, size: 95 * s, kind: FLASH_GLOW, rot: 0 });
    this.rings.push({ t0: now, life: 220, at: { ...at }, color: col, r0: 3 * s, r1: 26 * s });
  }

  private doRemoteImpact(trackId: number, anchor: BodyAnchor | null, zone: HitZone, color: string, killed: boolean, now: number): void {
    const ts = this.tracks.get(trackId);
    if (!ts) return;
    const col = this.colors.get(color);
    let u: number;
    let v: number;
    if (anchor && Number.isFinite(anchor.u) && Number.isFinite(anchor.v)) {
      u = anchor.u;
      v = anchor.v;
    } else {
      defaultAnchor(ts.body, zone, this.rng, this.a0);
      u = this.a0.u;
      v = this.a0.v;
    }
    anchorToScreen(ts.body, u, v, this.p1);
    this.impact(trackId, u, v, this.p1.x, this.p1.y, col, 0.85, zone, now, true);
    if (killed) this.kill(ts, col, now);
  }

  // -------------------------------------------------------------------------
  // Effect spawners
  // -------------------------------------------------------------------------

  private impact(trackId: number, u: number, v: number, x: number, y: number, col: ColorEntry, power: number, zone: HitZone | null, now: number, scorch: boolean): void {
    const ts = this.tracks.get(trackId);
    const s = ts ? fxScale(ts.body.scale) : 1;
    const P = power * s;
    const rng = this.rng;
    const at = this.attach(trackId, u, v, x, y);
    this.flashes.push({ t0: now, life: 130, at, color: col, size: 64 * P, kind: FLASH_FLARE, rot: rng.range(0, Math.PI) });
    this.flashes.push({ t0: now, life: 210, at: { ...at }, color: col, size: 120 * P, kind: FLASH_GLOW, rot: 0 });
    this.rings.push({ t0: now, life: 300, at: { ...at }, color: col, r0: 3 * s, r1: 44 * P });
    if (zone === 'head') {
      this.rings.push({ t0: now, life: 380, at: { ...at }, color: this.gold, r0: 2 * s, r1: 64 * P });
    }
    const sparks = Math.round(10 + 9 * power);
    for (let i = 0; i < sparks; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(140, 560) * s * (0.75 + 0.25 * power);
      const id = rng.next() < 0.3 ? this.white.id : col.id;
      this.particles.spawn(PK_SPARK, id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp - 90 * s, rng.range(0.16, 0.42), 1, 4.2, 950 * s, rng.next());
    }
    const embers = 3 + Math.round(3 * power);
    for (let i = 0; i < embers; i++) {
      this.particles.spawn(
        PK_EMBER,
        col.id,
        x + rng.range(-6, 6) * s,
        y + rng.range(-6, 6) * s,
        rng.range(-40, 40) * s,
        -rng.range(25, 90) * s,
        rng.range(0.45, 0.95),
        rng.range(2.4, 4.6) * s,
        2,
        -35 * s,
        rng.next(),
      );
    }
    if (power >= 1.5) {
      for (let i = 0; i < 4; i++) {
        this.particles.spawn(PK_SMOKE, 0, x + rng.range(-8, 8) * s, y + rng.range(-8, 8) * s, rng.range(-20, 20) * s, -rng.range(20, 55) * s, rng.range(0.7, 1.15), rng.range(12, 20) * s, 1.4, -18 * s, rng.next());
      }
    }
    if (scorch && trackId >= 0 && ts) {
      // Bounded: a long rifle burst keeps only the most recent marks.
      if (this.scorches.length >= MAX_SCORCHES) this.scorches.shift();
      this.scorches.push({ t0: now, life: 1500, at: { ...at }, color: col, size: 11 * (0.6 + 0.4 * power) * s, seed: rng.next() * 100 });
    }
    if (trackId >= 0 && ts) {
      // Weaker for rapid-fire weapons so a rifle burst does not strobe the whole body.
      this.bodyFlashes.push({ t0: now, life: 150, trackId, color: col, strength: Math.min(1.25, 0.3 + 0.5 * power) });
    }
  }

  private missPuff(x: number, y: number, col: ColorEntry, power: number, now: number): void {
    const at = this.attach(-1, 0, 0, x, y);
    this.flashes.push({ t0: now, life: 90, at, color: col, size: 30 * power, kind: FLASH_FLARE, rot: this.rng.range(0, Math.PI) });
    this.rings.push({ t0: now, life: 200, at: { ...at }, color: col, r0: 2, r1: 16 * power });
    for (let i = 0; i < 6; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const sp = this.rng.range(50, 190);
      this.particles.spawn(PK_SPARK, col.id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp, this.rng.range(0.12, 0.26), 1, 5, 300, this.rng.next());
    }
  }

  /**
   * Floating damage number. `sideR` > 0 (head hits) places it beside a circle of that radius
   * around the anchor instead of rising from the impact point.
   */
  private addDamageNumber(at: Attach, damage: number, zone: HitZone, s: number, sideR: number, now: number): void {
    const bucket = Math.round(clamp(s, 0.6, 1.35) * 4) / 4;
    const head = zone === 'head';
    // A burst of hits on the same target adds up into one growing number instead of a pile of
    // overlapping ones. Head hits only merge with head hits (gold + HEADSHOT, beside the head);
    // body and limb hits merge with each other.
    if (at.trackId >= 0) {
      for (let i = this.texts.length - 1; i >= 0; i--) {
        const tf = this.texts[i];
        if (tf.stamp || (tf.zone === 'head') !== head || tf.at.trackId !== at.trackId || now - tf.t1 > MERGE_WINDOW_MS) continue;
        tf.value += damage;
        // The bigger (torso) style wins once any torso hit is part of a body total.
        if (zone === 'torso') tf.zone = 'torso';
        tf.sprite = this.numberSprite(tf.value, tf.zone, tf.bucket);
        tf.t1 = now;
        tf.life = now - tf.t0 + NUMBER_LIFE_MS;
        return;
      }
    }
    const sprite = this.numberSprite(damage, zone, bucket);
    let caption: TextSprite | null = null;
    if (head) {
      this.captionStyle.size = 11 * bucket;
      caption = this.text.get(`c|HEADSHOT|${bucket}`, 'HEADSHOT', this.captionStyle);
    }
    // Alternate sides so rapid hits do not stack on top of each other.
    this.numberSide = -this.numberSide;
    const side = this.numberSide;
    const base = { t0: now, t1: now, life: NUMBER_LIFE_MS, at, sprite, caption, value: damage, zone, bucket, stamp: false };
    if (sideR > 0) {
      const half = Math.max(sprite.w, caption ? caption.w : 0) / 2;
      const dx = side * (sideR * 1.2 + half + 6 * bucket);
      this.texts.push({ ...base, dx0: dx * 0.55, dx, rise: 6 * bucket, capBelow: true });
      return;
    }
    const dx = side * this.rng.range(6, 16) * bucket;
    this.texts.push({ ...base, dx0: dx, dx, rise: 46 * bucket, capBelow: false });
  }

  private numberSprite(value: number, zone: HitZone, bucket: number): TextSprite {
    const head = zone === 'head';
    const st = this.numberStyle;
    st.size = (head ? 30 : zone === 'limb' ? 19 : 23) * bucket;
    st.fill = head ? GOLD : zone === 'limb' ? '#D6E0EC' : '#FFFFFF';
    st.glow = head ? '#FF9F1C' : null;
    st.glowBlur = head ? 10 : 0;
    st.stroke = head ? 'rgba(40,16,0,0.92)' : 'rgba(12,4,14,0.92)';
    const textStr = String(value);
    return this.text.get(`d|${textStr}|${zone}|${bucket}`, textStr, st);
  }

  private kill(ts: TrackState, attacker: ColorEntry, now: number): void {
    const body = ts.body;
    const s = fxScale(body.scale);
    const victim = ts.color ?? attacker;
    const rng = this.rng;
    torsoCentre(body, this.p2);
    const cx = this.p2.x;
    const cy = this.p2.y;
    // De-rez: the silhouette dissolves into glowing voxels drifting upwards.
    const count = 170;
    for (let i = 0; i < count; i++) {
      sampleBodyPoint(body, rng, this.p1);
      const dx = this.p1.x - cx;
      const dy = this.p1.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      const out = rng.range(12, 85) * s;
      const r = rng.next();
      const id = r < 0.66 ? victim.id : r < 0.84 ? this.white.id : attacker.id;
      this.particles.spawn(
        PK_PIXEL,
        id,
        this.p1.x,
        this.p1.y,
        (dx / d) * out + rng.range(-25, 25) * s,
        (dy / d) * out * 0.4 - rng.range(30, 150) * s,
        rng.range(0.55, 1.35),
        rng.range(2.6, 5.6) * s,
        1.3,
        -70 * s,
        rng.next(),
      );
    }
    for (let i = 0; i < 26; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(220, 700) * s;
      this.particles.spawn(PK_SPARK, rng.next() < 0.5 ? attacker.id : this.white.id, cx, cy, Math.cos(ang) * sp, Math.sin(ang) * sp - 100 * s, rng.range(0.25, 0.55), 1, 3.5, 800 * s, rng.next());
    }
    screenToAnchor(body, cx, cy, this.a0);
    const at = this.attach(ts.id, this.a0.u, this.a0.v, cx, cy);
    this.bodyFlashes.push({ t0: now, life: 340, trackId: ts.id, color: victim, strength: 1.8 });
    this.bodyFlashes.push({ t0: now, life: 200, trackId: ts.id, color: this.white, strength: 1.1 });
    this.rings.push({ t0: now, life: 480, at, color: victim, r0: 8 * s, r1: 2.8 * body.scale });
    this.rings.push({ t0: now + 60, life: 420, at: { ...at }, color: this.white, r0: 4 * s, r1: 1.9 * body.scale });
    this.flashes.push({ t0: now, life: 260, at: { ...at }, color: victim, size: 3.2 * body.scale, kind: FLASH_GLOW, rot: 0 });
    const bucket = Math.round(clamp(s, 0.6, 1.35) * 4) / 4;
    this.stampStyle.size = 17 * bucket;
    const word = ts.isDrone ? 'DESTROYED' : 'ELIMINATED';
    if (ts.isDrone) this.rings.push({ t0: now + 120, life: 520, at: { ...at }, color: this.white, r0: 6 * s, r1: 3.4 * body.scale });
    const stamp = this.text.get(`k|${word}|${bucket}`, word, this.stampStyle);
    this.texts.push({
      t0: now,
      t1: now,
      life: 1400,
      at: { ...at },
      sprite: stamp,
      caption: null,
      value: 0,
      zone: 'torso',
      bucket,
      dx0: 0,
      dx: 0,
      rise: 16 * bucket,
      stamp: true,
      capBelow: false,
    });
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  /** Damaged practice drones trail sparks and smoke (through the shared particle system). */
  private emitDroneDamage(targets: RenderTarget[], now: number): void {
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const dv = tg.drone;
      if (!dv || dv.damage <= 0.5 || dv.warp < 1) continue;
      const ts = this.tracks.get(tg.trackId);
      if (!ts || now - ts.smokeT < DRONE_SMOKE_MS) continue;
      ts.smokeT = now;
      const b = tg.body;
      const s = fxScale(b.scale);
      const rng = this.rng;
      const x = b.origin.x + rng.range(-0.3, 0.3) * b.scale;
      const y = b.origin.y + rng.range(-0.1, 0.2) * b.scale;
      if (rng.next() < 0.55) {
        const col = ts.color ?? this.white;
        this.particles.spawn(PK_SPARK, rng.next() < 0.5 ? col.id : this.white.id, x, y, rng.range(-90, 90) * s, rng.range(20, 160) * s, rng.range(0.2, 0.4), 1, 3, 600 * s, rng.next());
      } else {
        this.particles.spawn(PK_SMOKE, 0, x, y, rng.range(-15, 15) * s, -rng.range(25, 50) * s, rng.range(0.6, 1), rng.range(8, 14) * s, 1.4, -18 * s, rng.next());
      }
    }
  }

  private drawSkeletons(ctx: CanvasRenderingContext2D, targets: RenderTarget[]): void {
    const col = this.skeletonColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < targets.length; i++) {
      const b = targets[i].body;
      if (!b || !isBodyUsable(b)) continue;
      ctx.globalAlpha = clamp01(targets[i].alpha);
      // Capsule outlines (faint) + bones.
      ctx.strokeStyle = col.rgba(0.25);
      for (let k = 0; k < b.limbs.length; k++) {
        const c = b.limbs[k];
        ctx.lineWidth = c.r * 2;
        ctx.beginPath();
        ctx.moveTo(c.a.x, c.a.y);
        ctx.lineTo(c.b.x, c.b.y);
        ctx.stroke();
      }
      ctx.strokeStyle = col.rgba(0.95);
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let k = 0; k < b.limbs.length; k++) {
        const c = b.limbs[k];
        ctx.moveTo(c.a.x, c.a.y);
        ctx.lineTo(c.b.x, c.b.y);
      }
      if (b.torso.length > 2) {
        ctx.moveTo(b.torso[0].x, b.torso[0].y);
        for (let k = 1; k < b.torso.length; k++) ctx.lineTo(b.torso[k].x, b.torso[k].y);
        ctx.closePath();
      }
      ctx.moveTo(b.head.c.x + b.head.r, b.head.c.y);
      ctx.arc(b.head.c.x, b.head.c.y, b.head.r, 0, Math.PI * 2);
      ctx.stroke();
      // Body frame axes + hands.
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,80,80,0.9)';
      ctx.beginPath();
      ctx.moveTo(b.origin.x, b.origin.y);
      ctx.lineTo(b.origin.x + b.right.x * b.scale * 0.5, b.origin.y + b.right.y * b.scale * 0.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(80,160,255,0.9)';
      ctx.beginPath();
      ctx.moveTo(b.origin.x, b.origin.y);
      ctx.lineTo(b.origin.x + b.down.x * b.scale * 0.5, b.origin.y + b.down.y * b.scale * 0.5);
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      for (let k = 0; k < b.hands.length; k++) {
        ctx.beginPath();
        ctx.arc(b.hands[k].x, b.hands[k].y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Body hit flash: thick glowing capsules along limbs/torso plus the head, in the attacker's colour.
   * The silhouette is painted opaque into a small low-resolution buffer and blitted additively with
   * the flash intensity as alpha: bilinear upscaling turns the hard capsule edges into a soft glow
   * for free (no blur filter), and painting opaque shapes with source-over in the buffer means
   * overlapping capsules (elbows, knees, neck) do not double up into bright blobs.
   */
  private drawBodyFlashes(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.bodyFlashes.length === 0) return;
    let g: CanvasRenderingContext2D | null = null;
    for (let i = 0; i < this.bodyFlashes.length; i++) {
      const f = this.bodyFlashes[i];
      const age = now - f.t0;
      if (age < 0 || age >= f.life) continue;
      const ts = this.tracks.get(f.trackId);
      if (!ts) continue;
      const k = age / f.life;
      const a = f.strength * Math.pow(1 - k, 1.8) * this.trackFade(ts, now);
      if (a <= 0.01) continue;
      if (!g) g = this.flashBuffer();
      const b = ts.body;
      const bb = this.bodyBounds(b, b.scale * 0.22, this.bounds);
      // Buffer-space rectangle covering this body (+1 px for the bilinear footprint).
      const sx = Math.max(0, Math.floor(bb.x0 * FLASH_RES) - 1);
      const sy = Math.max(0, Math.floor(bb.y0 * FLASH_RES) - 1);
      const ex = Math.min(this.flashW, Math.ceil(bb.x1 * FLASH_RES) + 1);
      const ey = Math.min(this.flashH, Math.ceil(bb.y1 * FLASH_RES) + 1);
      if (ex <= sx || ey <= sy) continue;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.clearRect(sx, sy, ex - sx, ey - sy);
      g.setTransform(FLASH_RES, 0, 0, FLASH_RES, 0, 0);
      this.paintSilhouette(g, b, f.color);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp01(a * 0.22);
      ctx.imageSmoothingEnabled = true;
      const inv = 1 / FLASH_RES;
      ctx.drawImage(this.flashCanvas as HTMLCanvasElement, sx, sy, ex - sx, ey - sy, sx * inv, sy * inv, (ex - sx) * inv, (ey - sy) * inv);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Low-resolution scratch buffer for body flashes, (re)allocated when the screen size changes. */
  private flashBuffer(): CanvasRenderingContext2D {
    const bw = Math.max(1, Math.ceil(this.w * FLASH_RES));
    const bh = Math.max(1, Math.ceil(this.h * FLASH_RES));
    if (!this.flashCanvas || !this.flashCtx || this.flashW !== bw || this.flashH !== bh) {
      this.flashCanvas = this.create(bw, bh);
      this.flashCtx = get2d(this.flashCanvas);
      this.flashW = bw;
      this.flashH = bh;
    }
    return this.flashCtx;
  }

  /** Opaque silhouette: a translucent halo band around the body, then solid capsules/torso/head. */
  private paintSilhouette(g: CanvasRenderingContext2D, b: BodyShapes, col: ColorEntry): void {
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Halo: one path holding every shape, stroked once (a single stroke paints the union, so
    // overlaps are not blended twice).
    g.beginPath();
    for (let k = 0; k < b.limbs.length; k++) {
      const c = b.limbs[k];
      g.moveTo(c.a.x, c.a.y);
      g.lineTo(c.b.x, c.b.y);
    }
    if (b.torso.length > 2) {
      g.moveTo(b.torso[0].x, b.torso[0].y);
      for (let k = 1; k < b.torso.length; k++) g.lineTo(b.torso[k].x, b.torso[k].y);
      g.closePath();
    }
    g.moveTo(b.head.c.x + b.head.r, b.head.c.y);
    g.arc(b.head.c.x, b.head.c.y, b.head.r, 0, Math.PI * 2);
    g.strokeStyle = col.rgba(0.42);
    g.lineWidth = b.scale * 0.44;
    g.stroke();
    // Core shapes, opaque.
    g.strokeStyle = col.css;
    g.fillStyle = col.css;
    for (let k = 0; k < b.limbs.length; k++) {
      const c = b.limbs[k];
      g.lineWidth = c.r * 2;
      g.beginPath();
      g.moveTo(c.a.x, c.a.y);
      g.lineTo(c.b.x, c.b.y);
      g.stroke();
    }
    if (b.torso.length > 2) {
      g.beginPath();
      g.moveTo(b.torso[0].x, b.torso[0].y);
      for (let k = 1; k < b.torso.length; k++) g.lineTo(b.torso[k].x, b.torso[k].y);
      g.closePath();
      g.fill();
    }
    g.beginPath();
    g.arc(b.head.c.x, b.head.c.y, b.head.r, 0, Math.PI * 2);
    g.fill();
  }

  /** Screen-space bounding box of a body's shapes, grown by `pad` px. */
  private bodyBounds(b: BodyShapes, pad: number, out: Bounds): Bounds {
    let x0 = b.head.c.x - b.head.r;
    let y0 = b.head.c.y - b.head.r;
    let x1 = b.head.c.x + b.head.r;
    let y1 = b.head.c.y + b.head.r;
    for (let k = 0; k < b.limbs.length; k++) {
      const c = b.limbs[k];
      x0 = Math.min(x0, c.a.x - c.r, c.b.x - c.r);
      y0 = Math.min(y0, c.a.y - c.r, c.b.y - c.r);
      x1 = Math.max(x1, c.a.x + c.r, c.b.x + c.r);
      y1 = Math.max(y1, c.a.y + c.r, c.b.y + c.r);
    }
    for (let k = 0; k < b.torso.length; k++) {
      const p = b.torso[k];
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    out.x0 = Math.max(0, x0 - pad);
    out.y0 = Math.max(0, y0 - pad);
    out.x1 = Math.min(this.w, x1 + pad);
    out.y1 = Math.min(this.h, y1 + pad);
    return out;
  }

  private drawScorches(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.scorches.length === 0) return;
    const p = this.p1;
    const t = now / 1000;
    // Pass 1: dark burn marks (normal blending) - reads on light clothing.
    for (let i = 0; i < this.scorches.length; i++) {
      const sc = this.scorches[i];
      const age = now - sc.t0;
      if (age < 0 || age >= sc.life) continue;
      const vis = this.resolve(sc.at, now, p);
      if (vis <= 0) continue;
      const a = vis * scorchFade(age / sc.life) * 0.75;
      const s = sc.size * 1.6;
      ctx.globalAlpha = a;
      ctx.drawImage(this.sprites.scorch(), p.x - s, p.y - s, s * 2, s * 2);
    }
    // Pass 2 (additive): glow + burn ring that cool from white-hot to the shooter's colour,
    // flickering, with a few orbiting ember specks - reads on dark clothing.
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.scorches.length; i++) {
      const sc = this.scorches[i];
      const age = now - sc.t0;
      if (age < 0 || age >= sc.life) continue;
      const vis = this.resolve(sc.at, now, p);
      if (vis <= 0) continue;
      const k = age / sc.life;
      const fade = vis * scorchFade(k);
      const heat = 1 - k;
      const flick = 0.78 + 0.22 * Math.sin(t * 31 + sc.seed) * Math.sin(t * 17 + sc.seed * 2);
      const size = sc.size;
      const gs = size * (1.5 + 0.4 * heat);
      ctx.globalAlpha = clamp01(fade * flick * 0.85);
      ctx.drawImage(this.sprites.glow(sc.color), p.x - gs, p.y - gs, gs * 2, gs * 2);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = sc.color.hotRgba(clamp01(fade * flick * 0.9));
      ctx.lineWidth = Math.max(1, size * 0.16);
      ctx.beginPath();
      ctx.arc(p.x, p.y, size * (0.55 + 0.12 * heat), 0, Math.PI * 2);
      ctx.stroke();
      // White-hot core while fresh.
      if (k < 0.35) {
        const cs = size * 0.6;
        ctx.globalAlpha = vis * (1 - k / 0.35);
        ctx.drawImage(this.sprites.glow(this.white), p.x - cs, p.y - cs, cs * 2, cs * 2);
      }
      // Ember specks drifting around the burn.
      const es = size * 0.34;
      for (let j = 0; j < 3; j++) {
        const ang = sc.seed * (j + 1) + t * (j === 1 ? -0.9 : 0.7);
        const r = size * (0.75 + 0.25 * Math.sin(sc.seed * 3.1 + j * 2.3 + t * 2));
        ctx.globalAlpha = clamp01(fade * (0.55 + 0.45 * Math.sin(t * (9 + j * 4) + sc.seed + j)));
        ctx.drawImage(this.sprites.glow(j === 0 ? this.white : sc.color), p.x + Math.cos(ang) * r - es, p.y + Math.sin(ang) * r - es, es * 2, es * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawShields(ctx: CanvasRenderingContext2D, targets: RenderTarget[], now: number): void {
    const t = now / 1000;
    this.drawBonusShells(ctx, targets, now);
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const label = tg.label;
      if (!label || !label.protected || !label.alive) continue;
      const ts = this.tracks.get(tg.trackId);
      if (!ts) continue;
      const b = ts.body;
      // Ellipse covering head + torso, aligned with the body axis.
      screenToAnchor(b, b.headTop.x, b.headTop.y, this.a0);
      const top = this.a0.v - 0.3;
      const bottom = 1.65;
      const cv = (top + bottom) / 2;
      anchorToScreen(b, 0, cv, this.p1);
      const ry = ((bottom - top) / 2) * b.scale;
      const rx = 1.15 * b.scale;
      const rot = Math.atan2(-b.down.x, b.down.y);
      const sinceHit = now - ts.shieldHitT0;
      const boost = sinceHit >= 0 && sinceHit < 400 ? 0.6 * (1 - sinceHit / 400) : 0;
      const a = (0.62 + 0.14 * Math.sin(t * 4 + tg.trackId) + boost) * clamp01(tg.alpha);
      ctx.save();
      ctx.translate(this.p1.x, this.p1.y);
      ctx.rotate(rot);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp01(a);
      // Slow "breathing" scale.
      const pulse = 1 + 0.015 * Math.sin(t * 3 + tg.trackId);
      ctx.drawImage(this.sprites.shield(this.shieldColor), -rx * pulse, -ry * pulse, rx * 2 * pulse, ry * 2 * pulse);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Bonus shields (ADR-0034): a pearl hex shell over head + torso at 22 %, flaring to 60 % after an absorbed hit. */
  private drawBonusShells(ctx: CanvasRenderingContext2D, targets: RenderTarget[], now: number): void {
    const t = now / 1000;
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const label = tg.label;
      if (!label || !label.shield || !label.alive || tg.drone) continue;
      const ts = this.tracks.get(tg.trackId);
      if (!ts) continue;
      const b = ts.body;
      screenToAnchor(b, b.headTop.x, b.headTop.y, this.a0);
      const top = this.a0.v - 0.25;
      const bottom = 1.7;
      anchorToScreen(b, 0, (top + bottom) / 2, this.p1);
      const ry = ((bottom - top) / 2) * b.scale;
      const rx = 1.2 * b.scale;
      const rot = Math.atan2(-b.down.x, b.down.y);
      const since = now - ts.bonusShieldHitT0;
      const flare = since >= 0 && since < SHELL_FLARE_MS ? (SHELL_FLARE_ALPHA - SHELL_ALPHA) * (1 - since / SHELL_FLARE_MS) : 0;
      const breathe = 1 + 0.012 * Math.sin(t * 2.2 + tg.trackId);
      ctx.save();
      ctx.translate(this.p1.x, this.p1.y);
      ctx.rotate(rot);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = clamp01((SHELL_ALPHA * (0.6 + 0.4 * clamp01(label.shield.frac)) + flare) * clamp01(tg.alpha));
      ctx.drawImage(this.bonus.hexShell(this.dpr), -rx * breathe, -ry * breathe, rx * 2 * breathe, ry * 2 * breathe);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawRipples(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.ripples.length === 0) return;
    const p = this.p1;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i];
      const age = now - r.t0;
      if (age < 0 || age >= r.life) continue;
      const vis = this.resolve(r.at, now, p);
      if (vis <= 0) continue;
      const k = age / r.life;
      // Two concentric waves.
      for (let w = 0; w < 2; w++) {
        const kw = clamp01(k * 1.25 - w * 0.25);
        if (kw <= 0 || kw >= 1) continue;
        const rad = lerp(r.r0, r.r1, easeOutCubic(kw));
        ctx.globalAlpha = vis * (1 - kw) * 0.95;
        ctx.drawImage(this.sprites.ring(r.color), p.x - rad, p.y - rad, rad * 2, rad * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawNameplates(ctx: CanvasRenderingContext2D, targets: RenderTarget[], now: number, dt: number): void {
    const boxes = this.plateBoxes;
    const list = this.plateTargets;
    boxes.length = 0;
    list.length = 0;
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const ts = this.tracks.get(tg.trackId);
      if (!ts || !ts.present) continue;
      this.plates.layout(ts.plate, tg, now, dt, this.w, this.h);
      boxes.push(ts.plate.box);
      list.push(tg);
    }
    if (list.length === 0) return;
    if (list.length > 1) declutterPlates(boxes, 4);
    for (let i = 0; i < list.length; i++) {
      const ts = this.tracks.get(list[i].trackId);
      if (ts) this.plates.draw(ctx, ts.plate, list[i], now);
    }
    list.length = 0;
  }

  private drawRings(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.rings.length === 0) return;
    const p = this.p1;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      const age = now - r.t0;
      if (age < 0 || age >= r.life) continue;
      const vis = this.resolve(r.at, now, p);
      if (vis <= 0) continue;
      const k = age / r.life;
      const rad = lerp(r.r0, r.r1, easeOutCubic(k));
      ctx.globalAlpha = vis * (1 - k) * (1 - k);
      ctx.drawImage(this.sprites.ring(r.color), p.x - rad, p.y - rad, rad * 2, rad * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawFlashes(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.flashes.length === 0) return;
    const p = this.p1;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.flashes.length; i++) {
      const f = this.flashes[i];
      const age = now - f.t0;
      if (age < 0 || age >= f.life) continue;
      const vis = this.resolve(f.at, now, p);
      if (vis <= 0) continue;
      const k = age / f.life;
      if (f.kind === FLASH_FLARE) {
        const size = f.size * (0.7 + 0.5 * easeOutCubic(Math.min(1, k * 3))) * (1 - 0.35 * k);
        ctx.globalAlpha = vis * (1 - k * k);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(f.rot + k * 0.5);
        ctx.drawImage(this.sprites.flare(f.color), -size / 2, -size / 2, size, size);
        ctx.restore();
      } else {
        const size = f.size * (0.6 + 0.4 * k);
        ctx.globalAlpha = vis * (1 - k) * 0.9;
        ctx.drawImage(this.sprites.glow(f.color), p.x - size / 2, p.y - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawTracers(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.tracers.length === 0) return;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.tracers.length; i++) {
      const tr = this.tracers[i];
      const age = now - tr.t0;
      // Rail beams leave a lingering spiral after the core fades.
      const total = tr.rail ? tr.life * 2 : tr.life;
      if (age < 0 || age >= total) continue;
      const k = clamp01(age / tr.life);
      const dx = tr.x1 - tr.x0;
      const dy = tr.y1 - tr.y0;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;
      // The front starts ~40 % of the way out on the first frame and reaches the target by the
      // next one (~16 ms later); then the tail retracts towards the target.
      const head = clamp01((age + 12) / 28);
      const tail = k > 0.3 ? easeInQuad((k - 0.3) / 0.7) : 0;
      const sx = tr.x0 + dx * tail;
      const sy = tr.y0 + dy * tail;
      const segLen = len * (head - tail);
      const ang = Math.atan2(dy, dx);
      if (k < 1 && segLen > 0.5) {
        const a = 1 - k;
        const wGlow = tr.width * 3.6 * (1 - 0.4 * k);
        const beam = this.sprites.beam(tr.color);
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(ang);
        // Additive glow in three slices that narrow towards the target (perspective taper).
        ctx.globalCompositeOperation = 'lighter';
        for (let s = 0; s < 3; s++) {
          const taper = 1 - s * 0.22;
          ctx.globalAlpha = a * (0.95 - s * 0.12);
          ctx.drawImage(beam, (segLen * s) / 3, (-wGlow * taper) / 2, segLen / 3 + 0.5, wGlow * taper);
        }
        // Solid coloured beam (normal blending) so the laser stays visible over bright walls,
        // where additive light saturates to white.
        const c0 = Math.max(1.6, tr.width * 0.62 * (1 - 0.45 * k));
        const c1 = Math.max(1.1, c0 * 0.55);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = a * 0.9;
        ctx.fillStyle = tr.color.css;
        this.taperedQuad(ctx, segLen, c0, c1);
        // White-hot core.
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = a;
        ctx.fillStyle = '#FFFFFF';
        this.taperedQuad(ctx, segLen, c0 * 0.45, c1 * 0.45);
        ctx.restore();
      }
      if (tr.rail) this.drawRailSpiral(ctx, tr, age, len, ang);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Beam-shaped quad along +x from 0 to len, half-widths w0 (start) and w1 (end). */
  private taperedQuad(ctx: CanvasRenderingContext2D, len: number, w0: number, w1: number): void {
    ctx.beginPath();
    ctx.moveTo(0, -w0);
    ctx.lineTo(len, -w1);
    ctx.lineTo(len, w1);
    ctx.lineTo(0, w0);
    ctx.closePath();
    ctx.fill();
  }

  private drawRailSpiral(ctx: CanvasRenderingContext2D, tr: TracerFx, age: number, len: number, ang: number): void {
    const k = clamp01(age / (tr.life * 2));
    const a = (1 - k) * (1 - k);
    if (a <= 0.02) return;
    const head = clamp01(age / 40);
    const segLen = len * head;
    const amp = tr.width * (0.9 + 1.4 * easeOutCubic(k));
    const steps = 48;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(tr.x0, tr.y0);
    ctx.rotate(ang);
    ctx.lineCap = 'round';
    for (let strand = 0; strand < 2; strand++) {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const d = (segLen * i) / steps;
        // Helix tightens with distance (perspective) and spins over time.
        const taper = 1 - 0.65 * (i / steps);
        const y = Math.sin(tr.phase + strand * Math.PI + d * 0.09 + age * 0.02) * amp * taper;
        if (i === 0) ctx.moveTo(d, y);
        else ctx.lineTo(d, y);
      }
      ctx.strokeStyle = tr.accent.rgba(a * 0.55);
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = tr.accent.hotRgba(a * 0.9);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawTexts(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.texts.length === 0) return;
    const p = this.p1;
    for (let i = 0; i < this.texts.length; i++) {
      const tf = this.texts[i];
      const age = now - tf.t0;
      if (age < 0 || age >= tf.life) continue;
      const vis = this.resolve(tf.at, now, p);
      if (vis <= 0) continue;
      let k: number;
      let scale: number;
      let alpha: number;
      if (tf.stamp) {
        // Slams in big, settles, fades at the end.
        k = age / tf.life;
        scale = 1 + 0.9 * (1 - easeOutBack(clamp01(age / 220), 2.2));
        alpha = (age < 60 ? age / 60 : 1) * (k > 0.75 ? 1 - (k - 0.75) / 0.25 : 1);
      } else {
        // Rise over the nominal lifetime since spawn; pop and fade restart whenever the value
        // grows (accumulating bursts).
        k = clamp01(age / NUMBER_LIFE_MS);
        const since = now - tf.t1;
        const fresh = tf.t1 === tf.t0;
        scale = 1 + (fresh ? 0.55 : 0.3) * (1 - easeOutBack(clamp01(since / 150), 2));
        const fk = since / NUMBER_LIFE_MS;
        alpha = fk > 0.65 ? 1 - (fk - 0.65) / 0.35 : 1;
      }
      const ek = easeOutCubic(k);
      const rise = tf.rise * ek;
      const sp = tf.sprite;
      const w = sp.w * scale;
      const h = sp.h * scale;
      // Keep the whole number on screen (targets near the edges).
      const half = tf.caption ? Math.max(w, tf.caption.w * scale) / 2 : w / 2;
      const x = clamp(p.x + lerp(tf.dx0, tf.dx, ek), half + 2, Math.max(half + 2, this.w - half - 2));
      const y = p.y - rise - (tf.stamp || tf.capBelow ? 0 : 18);
      ctx.globalAlpha = clamp01(alpha * vis);
      if (tf.stamp) {
        // Slanted dark backplate behind the kill stamp.
        const bw = w + 18;
        const bh = h * 0.74;
        ctx.fillStyle = 'rgba(30,2,10,0.72)';
        ctx.beginPath();
        ctx.moveTo(x - bw / 2 + 8, y - bh / 2);
        ctx.lineTo(x + bw / 2, y - bh / 2);
        ctx.lineTo(x + bw / 2 - 8, y + bh / 2);
        ctx.lineTo(x - bw / 2, y + bh / 2);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,59,92,0.95)';
        ctx.fillRect(x - bw / 2 + 2, y + bh / 2 - 2, bw - 10, 2);
      }
      ctx.drawImage(sp.canvas, x - w / 2, y - h / 2, w, h);
      if (tf.caption) {
        const c = tf.caption;
        const cy = tf.capBelow ? y + h / 2 - c.h * scale * 0.38 : y - h / 2 - c.h * scale * 0.62;
        ctx.drawImage(c.canvas, x - (c.w * scale) / 2, cy, c.w * scale, c.h * scale);
      }
    }
    ctx.globalAlpha = 1;
  }
}
