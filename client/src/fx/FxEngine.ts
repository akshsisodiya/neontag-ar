// FxEngine: the canvas overlay renderer drawn over the camera image (SPEC §6), in the Graphite look (#57): thin,
// short, matte effects in muted player colours, crisp line marks, no additive glow.
//
// Frame order: debug skeletons -> practice drones -> per-body effects (hit tint, hit marks, shields) -> particles /
// impact flashes -> nameplates -> damage numbers -> crosshair -> tracers ->
// first-person weapon (or scope) -> full-screen effects.
//
// Event methods (fire, confirmHit, ...) only queue commands; they are executed at the start of
// the next render() with that frame's time and bodies, so every effect starts exactly on the frame
// it becomes visible and uses the freshest body. Effects attached to a person store a body anchor
// (u, v) + trackId and are re-projected from that track's latest body every frame; if the track
// disappears the last known body is kept and the effect fades out.

import { BONUS_WEAPONS, WEAPON_IDS, WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId, HitZone } from '../../../shared/constants';
import { isAnyWeaponId, isBonusWeaponId, weaponDef } from '../../../shared/rules';
import type {
  BodyAnchor,
  BodyShapes,
  FxEngineApi,
  HudRenderState,
  LocalHitInfo,
  PanelRect,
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
import { get2d } from './canvas';
import type { ColorEntry } from './color';
import { ColorTable } from './color';
import { CAPTION_BOTTOM, CrosshairRenderer } from './crosshair';
import { BonusRenderer, PEARL } from './bonus';
import { ACCENT, DANGER, PANEL_BG, PANEL_LINE, TEXT, TEXT_2, UNDERLAY, WARN } from './palette';
import { DroneRenderer } from './drone';
import { clamp, clamp01, easeInQuad, easeOutBack, easeOutCubic, easeOutQuad, lerp, smoothstep } from './easing';
import type { GfxStore } from './gfx';
import { GunView } from './gun';
import { clearPointer, declutterPlates, NameplateRenderer, PlateState } from './nameplate';
import type { PlateBox } from './nameplate';
import { drawParticles, MAX_PARTICLES, ParticleSystem, PK_EMBER, PK_PIXEL, PK_SMOKE, PK_SPARK } from './particles';
import { createShellFit, fitShell, SHELL_HIT_MS, ShieldShell, type ShellFit } from './shield';
import { roundRectPath } from './canvas';
import { Rng } from './rng';
import { ScreenFx } from './screenFx';
import { DEREZ_WIDTH, drawSheet, drawStrip, HATCH_LINE, HATCH_STEP, SpriteCache } from './sprites';
import type { FxSheetName, ImpactSheetName } from './sprites';
import type { TextSprite, TextStyle } from './text';
import { makeStyle, TextCache } from './text';

export interface FxEngineOptions {
  /** Offscreen canvas factory: browserCanvas on the web, Skia surfaces in the native app, a mock in tests. */
  createCanvas: CanvasFactory;
  /** Seed for the effect RNG (deterministic screenshots). */
  seed?: number;
  /** Pre-rendered sprites (web: gfxFiles.ts). */
  gfx: GfxStore;
}

/** Effect size factor for a body (far people get smaller effects). */
export function fxScale(bodyScale: number): number {
  return clamp((Number.isFinite(bodyScale) ? bodyScale : 90) / 90, 0.45, 1.6);
}

const TRACK_FADE_MS = 350;
const TRACK_KEEP_MS = 5000;
const MAX_PENDING = 128;
const SHIELD_COLOR = ACCENT;
const GOLD = WARN;

/**
 * Tracers: life in ms, full width in CSS px half way to the target (vector fallback), length as a fraction of the shot,
 * drawn height of the picture, and its frame in the bolt sheet (the Rail Lance has its own beam).
 */
const TRACER: Record<AnyWeaponId, { life: number; width: number; streak: number; height: number; frame: number }> = {
  blaster: { life: 150, width: 6, streak: 0.75, height: 18, frame: 0 },
  rifle: { life: 120, width: 5, streak: 0.65, height: 15.5, frame: 1 },
  rail: { life: 260, width: 4.6, streak: 1, height: 23, frame: 0 },
  nova: { life: 170, width: 8, streak: 0.55, height: 18, frame: 2 },
};
/** The frame of the shot already shows the bolt this far out, clear of the muzzle flash: a phone at 30 fps draws a bolt only three or four times. */
const BOLT_START = 0.55;
/** Share of its life after which a bolt has arrived and burns out from its tail. */
const BOLT_TRAVEL = 0.6;
const HOT = '#FAFBF7';
/** Most a muzzle burst leans away from the line of the shot (its tangent). The Rail Lance arcs follow their beam; the
 *  Pulse Rifle repeats fastest, so it swings widest. */
const BURST_LEAN: Record<AnyWeaponId, number> = { blaster: 0.2, rifle: 0.6, rail: 0, nova: 0.2 };
/** Vapour off the muzzle after a shot: puffs (below 1: the chance of one). */
const WISPS: Record<AnyWeaponId, number> = { blaster: 1, rifle: 0.3, rail: 3, nova: 3 };
/** The lit part of a hit mark cools down in this share of its life; the scorch stays. */
const MARK_LIT = 0.4;
/** Kill: the time the dissolve needs from the feet to the head. */
const DEREZ_MS = 460;
/** Impacts: `power` scales sparks and marks; drawn width of the burst (CSS px) and its life (ms). */
const IMPACT: Record<AnyWeaponId, { sheet: ImpactSheetName; power: number; size: number; life: number }> = {
  blaster: { sheet: 'impact-blaster', power: 1, size: 68, life: 200 },
  rifle: { sheet: 'impact-rifle', power: 0.72, size: 46, life: 140 },
  rail: { sheet: 'impact-rail', power: 1.8, size: 128, life: 300 },
  nova: { sheet: 'impact-nova', power: 1.6, size: 102, life: 270 },
};
/** Share of its life at which each burst frame ends: contact is a blink, the spray is seen longest. */
const BURST_ENDS = [0.13, 0.42, 0.72, 1] as const;
/** Resting opacity of a shield shell (its middle is clear by itself). */
const SHELL_ALPHA = 0.7;

/** Upper bound on live hit marks (oldest dropped first). */
const MAX_SCORCHES = 24;

/** Effect pictures by the colour they appear in: tinted ahead of their first use, one per frame. */
const LOCAL_SHEETS: readonly FxSheetName[] = ['bolt', 'impact-blaster', 'mark', 'beam', 'impact-rifle', 'impact-rail'];
const REMOTE_SHEETS: readonly FxSheetName[] = ['derez', 'shard', 'impact-blaster', 'impact-rifle', 'mark'];
const NOVA_SHEETS: readonly FxSheetName[] = ['bolt', 'impact-nova', 'mark', 'ring'];

/** Floating damage number lifetime (rise + fade), per SPEC §6. */
const NUMBER_LIFE_MS = 800;
/** Hits on the same target within this window add into the previous number. */
const MERGE_WINDOW_MS = 260;

/** Resolution of the body-tint buffer relative to CSS pixels (upscaling softens edges). */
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
  width: number;
  /** Streak length as a fraction of the shot (1 = a full-length beam). */
  streak: number;
  /** Drawn height of the picture (CSS px) half way to the target, and its frame. */
  height: number;
  frame: number;
  weapon: AnyWeaponId;
}

/** A short frame sequence at a point: an energy burst, or a patch of shield cells. `size` = drawn width. */
interface FlashFx extends TimedFx {
  at: Attach;
  color: ColorEntry;
  size: number;
  sheet: ImpactSheetName | 'shield';
  rot: number;
  flip: boolean;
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
  /** Half the drawn width of the vector mark; the burn itself is about as wide. */
  size: number;
  rot: number;
}

interface BodyFlashFx extends TimedFx {
  trackId: number;
  color: ColorEntry;
  strength: number;
  /** Kill: the tint is eaten away from the feet up, with a bright edge. */
  derez: boolean;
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
  /** Body hits: start this far above the impact, clear of its sparks. */
  lift: number;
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
  /** Where that hit was (body anchor), and the placement of the shell. */
  shieldHitU: number;
  shieldHitV: number;
  shell: ShellFit;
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

/** Vector stand-in for the bolt sheet. Fills a bolt between two fractions of a shot: a long thin tail, widest near the head, scaled by perspective. */
function boltPath(ctx: CanvasRenderingContext2D, tr: TracerFx, tail: number, head: number, width: number): void {
  const dx = tr.x1 - tr.x0;
  const dy = tr.y1 - tr.y0;
  const len = Math.hypot(dx, dy);
  const nx = (-dy / len) * width * 0.5;
  const ny = (dx / len) * width * 0.5;
  const beam = tr.streak >= 1;
  const t1 = lerp(tail, head, beam ? 0.12 : 0.72);
  const t2 = lerp(tail, head, beam ? 0.99 : 0.9);
  // 1.5x at the muzzle, 0.5x at the target: the shot flies away from the player.
  const w1 = 1.5 - t1;
  const w2 = (1.5 - t2) * 0.9;
  const x1 = tr.x0 + dx * t1;
  const y1 = tr.y0 + dy * t1;
  const x2 = tr.x0 + dx * t2;
  const y2 = tr.y0 + dy * t2;
  ctx.beginPath();
  ctx.moveTo(tr.x0 + dx * tail, tr.y0 + dy * tail);
  ctx.lineTo(x1 + nx * w1, y1 + ny * w1);
  ctx.lineTo(x2 + nx * w2, y2 + ny * w2);
  ctx.lineTo(tr.x0 + dx * head, tr.y0 + dy * head);
  ctx.lineTo(x2 - nx * w2, y2 - ny * w2);
  ctx.lineTo(x1 - nx * w1, y1 - ny * w1);
  ctx.closePath();
  ctx.fill();
}

/** Adds a capsule to the current path, clockwise on the screen. */
function traceCapsule(ctx: CanvasRenderingContext2D, a: Vec2, b: Vec2, r: number): void {
  const t = Math.atan2(b.y - a.y, b.x - a.x);
  ctx.moveTo(a.x - Math.sin(t) * r, a.y + Math.cos(t) * r);
  ctx.arc(a.x, a.y, r, t + Math.PI / 2, t + Math.PI * 1.5);
  ctx.arc(b.x, b.y, r, t - Math.PI / 2, t + Math.PI / 2);
  ctx.closePath();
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

/** A picture that is made ahead of its first use, once the images of `asset` are decoded. */
interface BakeJob {
  asset: string;
  run: () => void;
}

export class FxEngine implements FxEngineApi {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly create: CanvasFactory;
  private readonly gfx: GfxStore;
  private readonly colors = new ColorTable();
  private readonly sprites: SpriteCache;
  private readonly text: TextCache;
  private readonly rng: Rng;
  private readonly particles = new ParticleSystem(MAX_PARTICLES);
  /** Reload vapour and sparks: drawn over the gun, whose rear they come from. */
  private readonly near = new ParticleSystem(48);
  /** Where the last muzzle burst leaned (0..1 of its range). */
  private burstTurn = 0.5;
  /** Muzzle vapour, positions relative to the muzzle: it stays on the gun through the recoil. */
  private readonly vapour = new ParticleSystem(24);
  private vapourWeapon: AnyWeaponId = 'blaster';
  private readonly gun: GunView;
  private readonly crosshair: CrosshairRenderer;
  private readonly plates: NameplateRenderer;
  private readonly screen: ScreenFx;
  private readonly drones: DroneRenderer;
  private readonly bonus: BonusRenderer;
  private readonly shell: ShieldShell;

  private w = 0;
  private h = 0;
  private dpr = 1;
  private lastNow = NaN;
  private hudWeapon: AnyWeaponId = 'blaster';
  private panels: readonly PanelRect[] = [];
  private reducedMotion = false;
  /** Fewer particles, no smoke and no tint on hit bodies: for phones that are too slow for all of it. */
  plain = false;

  private readonly tracks = new Map<number, TrackState>();
  private readonly pending: Command[] = [];
  /** Pictures still to be made, and the colours that were queued (ids, per list; drones: one colour). */
  private readonly toBake: BakeJob[] = [];
  private readonly queued = new Map<readonly FxSheetName[], Set<number>>();
  private queuedDrone = -1;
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
  private readonly danger: ColorEntry;

  private readonly numberStyle: TextStyle = makeStyle({ size: 20, weight: 600, family: 'display', strokeWidth: 2, stroke: 'rgba(12,14,16,0.7)' });
  private readonly captionStyle: TextStyle = makeStyle({ size: 9.5, weight: 600, strokeWidth: 3, letterSpacing: 1.2, fill: GOLD, stroke: 'rgba(12,14,16,0.85)' });
  private readonly stampStyle: TextStyle = makeStyle({ size: 13, weight: 600, family: 'display', letterSpacing: 2.6, fill: TEXT, stroke: null, strokeWidth: 0 });

  constructor(
    private readonly canvas: HTMLCanvasElement,
    opts: FxEngineOptions,
  ) {
    this.create = opts.createCanvas;
    this.gfx = opts.gfx;
    this.ctx = get2d(canvas);
    this.rng = new Rng(opts.seed ?? 0x51f0a7);
    this.sprites = new SpriteCache(this.create, this.gfx);
    this.text = new TextCache(this.create);
    this.gun = new GunView(this.create, this.colors, this.sprites, this.rng, this.gfx);
    this.crosshair = new CrosshairRenderer(this.colors, this.text);
    this.plates = new NameplateRenderer(this.colors, this.text);
    this.screen = new ScreenFx(this.create, this.colors, this.sprites, this.text);
    this.drones = new DroneRenderer(this.create, this.colors, this.gfx);
    this.bonus = new BonusRenderer(this.create, this.gfx);
    this.shell = new ShieldShell(this.create);
    this.white = this.colors.get('#FFFFFF');
    this.gold = this.colors.get(GOLD);
    this.shieldColor = this.colors.get(SHIELD_COLOR);
    this.blockColor = this.shieldColor;
    this.pearl = this.colors.get(PEARL);
    this.bonusGold = this.colors.get(BONUS_WEAPONS.nova.accent);
    this.skeletonColor = this.colors.get(ACCENT);
    this.danger = this.colors.get(DANGER);
    this.localColor = this.colors.get(WEAPONS.blaster.accent);
    this.queueBasics();
    this.watchFonts();
  }

  /** What every match needs, whoever plays. */
  private queueBasics(): void {
    this.queueSheet('smoke', null);
    for (const w of WEAPON_IDS) this.queueSheet(`muzzle-${w}`, this.colors.get(WEAPONS[w].accent));
    this.queueSheet('muzzle-nova', this.bonusGold);
    this.queueSheet('shield', this.shieldColor);
    this.queueSheets(NOVA_SHEETS, this.bonusGold);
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
    // Normally loaded already (main.ts); this retries files that failed before.
    if (typeof document !== 'undefined') void this.gfx.load();
    this.gun.resize(w, h, d);
    this.screen.resize(w, h, d);
    if (w > 0 && h > 0) this.flashBuffer();
    this.shell.sprite(d); // painted before the match: about 30 ms on a laptop, too long for a frame
  }

  setPanels(panels: readonly PanelRect[]): void {
    this.panels = panels;
  }

  prepare(color: string, droneColor: string | null = null): void {
    this.queueSheets(LOCAL_SHEETS, this.colors.get(color));
    if (!droneColor) {
      this.dropDrones();
      return;
    }
    this.gfx.request('drone');
    const c = this.colors.get(droneColor);
    if (c.id === this.queuedDrone) return;
    this.queuedDrone = c.id;
    for (const run of this.drones.jobs(c)) this.toBake.push({ asset: 'drone', run });
  }

  releaseSprites(): void {
    this.clear();
    this.sprites.clear();
    this.dropDrones();
    this.bonus.clear();
    this.text.clear();
    this.toBake.length = 0;
    this.queued.clear();
    this.queueBasics();
  }

  /** Only practice has drones: their copies and decoded images go. */
  private dropDrones(): void {
    this.drones.clear();
    this.queuedDrone = -1;
    this.gfx.release('drone');
  }

  private queueSheet(sheet: FxSheetName, color: ColorEntry | null): void {
    this.toBake.push({ asset: 'fx', run: () => this.sprites.sheet(sheet, color) });
  }

  /** Tints a list of pictures in a colour over the next frames, unless that was asked for before. */
  private queueSheets(sheets: readonly FxSheetName[], color: ColorEntry): void {
    let seen = this.queued.get(sheets);
    if (!seen) this.queued.set(sheets, (seen = new Set()));
    if (seen.has(color.id)) return;
    seen.add(color.id);
    for (const sheet of sheets) this.queueSheet(sheet, color);
  }

  /** One picture per frame, once its asset is decoded; whatever is needed sooner is made on the spot. */
  private bakeNext(): void {
    for (let i = 0; i < this.toBake.length; i++) {
      const job = this.toBake[i];
      if (!this.gfx.ready(job.asset)) continue;
      this.toBake.splice(i, 1);
      job.run();
      return;
    }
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
    this.reducedMotion = hud.reducedMotion === true;

    this.syncTracks(now, targets);
    this.processCommands(now);
    this.particles.update(dt);
    this.near.update(dt);
    this.vapour.update(dt);
    this.gun.update(now, dt, hud);
    this.emitReload();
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
    this.drones.draw(ctx, targets, now, dpr, this.shake.x * dpr, this.shake.y * dpr, hud.reducedMotion === true);
    if (hud.bonus && hud.bonus.active) this.bonus.draw(ctx, hud.bonus, now / 1000, dpr, this.shake.x * dpr, this.shake.y * dpr, hud.reducedMotion === true);
    this.emitDroneDamage(targets, now);
    this.drawBodyFlashes(ctx, now);
    this.drawScorches(ctx, now);
    this.drawShields(ctx, targets, now);
    this.drawRipples(ctx, now);
    drawParticles(ctx, this.particles, this.colors, this.sprites);
    this.drawRings(ctx, now);
    this.drawFlashes(ctx, now);
    // Through the scope a shot comes from below the picture: under the scope's frame.
    const scoped = hud.zoom > 1.001;
    if (scoped) this.drawTracers(ctx, now);
    this.drawNameplates(ctx, targets, now, dt); // over the effects: names must stay readable
    if (hud.pointers && hud.pointers.length > 0) {
      for (let i = 0; i < hud.pointers.length; i++) if (hud.pointers[i].active) clearPointer(hud.pointers[i], 18, this.panels, this.w);
      this.drones.drawPointers(ctx, hud.pointers, now, dpr, this.shake.x * dpr, this.shake.y * dpr);
      for (let i = 0; i < hud.pointers.length; i++) {
        const p = hud.pointers[i];
        if (p.active && p.kind === 'bonus') this.bonus.drawPointer(ctx, p, now / 1000, dpr, this.shake.x * dpr, this.shake.y * dpr, hud.reducedMotion === true);
      }
    }
    this.drawTexts(ctx, now);

    const aimedLabel = this.aimedLabel(targets);
    const accent = this.colors.get(weaponDef(hud.weapon).accent);
    if (scoped) this.screen.drawScope(ctx, hud.zoom, accent, now);
    else this.screen.drawScope(ctx, 1, accent, now);
    if (hud.bonus) this.bonus.drawTag(ctx, hud.bonus, dpr, this.shake.x * dpr, this.shake.y * dpr, scoped);
    const reloadP = hud.reloading;
    this.crosshair.draw(ctx, this.w / 2, this.h / 2, hud.crosshair, aimedLabel, now, reloadP, accent, hud.dead ? 0.25 : 1, this.gun.room(CAPTION_BOTTOM), hud.leftHanded === true);
    // Over the caption under the crosshair, which lies between the muzzle and the target.
    if (!scoped) this.drawTracers(ctx, now);
    if (!scoped && hud.showWeapon) {
      this.drawVapour(ctx);
      this.gun.draw(ctx, now, this.p0);
      drawParticles(ctx, this.near, this.colors, this.sprites);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.screen.draw(ctx, hud, now);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    this.collectGarbage(now);
    this.bakeNext();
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
    this.near.clear();
    this.vapour.clear();
    this.screen.clear();
    this.gun.clear();
    this.crosshair.clear();
    for (const ts of this.tracks.values()) {
      ts.plate.initialized = false;
      ts.shieldHitT0 = -Infinity;
    }
  }

  /** Live particle count (diagnostics / tests). */
  get particleCount(): number {
    return this.particles.count + this.near.count + this.vapour.count;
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

  /** Smoke and most of the shards are left out. */
  private get sparse(): boolean {
    return this.reducedMotion || this.plain;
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

  /** Drops cached text sprites so they are redrawn with the web fonts (call once `fontsReady()` resolved). */
  fontsLoaded(): void {
    this.text.clear();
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
          shieldHitU: 0,
          shieldHitV: 0.4,
          shell: createShellFit(),
        };
        this.tracks.set(t.trackId, ts);
      }
      copyBodyInto(ts.body, t.body);
      ts.present = true;
      ts.lastSeen = now;
      ts.alpha = clamp01(finiteOr(t.alpha, 1));
      ts.label = t.label;
      ts.isDrone = !!t.drone;
      if (t.label) {
        ts.color = this.colors.get(t.label.color);
        this.queueSheets(REMOTE_SHEETS, ts.color);
      }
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
    this.crosshair.fire(weapon);
    // The bonus weapon fires in its own sand (it is told apart from every player colour).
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
    // The burst leans to either side of the shot, each time at least a quarter of the range away from the last one.
    this.burstTurn = (this.burstTurn + this.rng.range(0.25, 0.75)) % 1;
    const lean = (this.burstTurn * 2 - 1) * BURST_LEAN[weapon];
    this.gun.fire(weapon, now, ix - (iy - my) * lean, iy + (ix - mx) * lean);
    this.tracers.push({ t0: now, life: tr.life, x0: mx, y0: my, x1: ix, y1: iy, color: col, width: tr.width, streak: tr.streak, height: tr.height, frame: tr.frame, weapon });
    this.muzzleWisp(weapon);
    if (hit && ts) {
      this.impact(hit.trackId, hit.anchor.u, hit.anchor.v, ix, iy, col, weapon, hit.zone, now, Math.atan2(my - iy, mx - ix));
    } else {
      this.missPuff(ix, iy, col, weapon, now, Math.atan2(my - iy, mx - ix));
    }
    if (weapon === 'rail') this.screen.shake(2, 130, now);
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
      this.ripples.push({ t0: now, life: 420, at: this.attach(-1, 0, 0, this.w / 2, this.h / 2), color: this.blockColor, r0: 4, r1: 30 });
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
    if (!this.hasShell(ts) && !this.sprites.sheet('shield', this.blockColor)) this.ripples.push({ t0: now, life: 480, at: this.attach(ts.id, u, v, this.p1.x, this.p1.y), color: this.shieldColor, r0: 4 * s, r1: 0.9 * ts.body.scale });
    ts.shieldHitU = u;
    ts.shieldHitV = v;
    // The shell lights up its own plates; a loose patch of cells only stands in when there is no shell.
    if (!this.hasShell(ts)) this.flash('shield', this.attach(ts.id, u, v, this.p1.x, this.p1.y), this.blockColor, 90 * s, 320, now, 0);
    // A few deflected sparks.
    for (let i = 0; i < 6; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const sp = this.rng.range(120, 300) * s;
      this.particles.spawn(PK_SPARK, this.blockColor.id, this.p1.x, this.p1.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 60 * s, this.rng.range(0.15, 0.28), 1, 5, 700 * s, this.rng.next());
    }
  }

  private hasShell(ts: TrackState): boolean {
    return !!ts.label && ts.label.alive && !ts.isDrone && (ts.label.protected || !!ts.label.shield);
  }

  /** A bonus shield on a visible body absorbed a hit: shell flare, a ripple and sparks; 8 shards when it broke. */
  private doShieldHit(trackId: number, anchor: BodyAnchor | null, absorbed: number, broke: boolean, now: number): void {
    const ts = this.tracks.get(trackId);
    if (!ts) return;
    ts.shieldHitT0 = now;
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
    if (!this.hasShell(ts) && !this.sprites.sheet('shield', this.pearl)) this.ripples.push({ t0: now, life: 420, at: this.attach(ts.id, u, v, this.p1.x, this.p1.y), color: this.pearl, r0: 4 * s, r1: 0.7 * ts.body.scale });
    ts.shieldHitU = u;
    ts.shieldHitV = v;
    if (broke || !this.hasShell(ts)) this.flash('shield', this.attach(ts.id, u, v, this.p1.x, this.p1.y), this.pearl, (broke ? 124 : 90) * s, broke ? 380 : 320, now, 0);
    const n = broke ? 8 : 5 + Math.min(5, Math.round(absorbed / 15));
    for (let i = 0; i < n; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const sp = this.rng.range(broke ? 160 : 100, broke ? 420 : 260) * s;
      this.particles.spawn(broke ? PK_PIXEL : PK_SPARK, this.pearl.id, this.p1.x, this.p1.y, Math.cos(ang) * sp, Math.sin(ang) * sp - 60 * s, this.rng.range(0.2, broke ? 0.55 : 0.3), broke ? 4 * s : 1, broke ? 3 : 4, 650 * s, this.rng.next());
    }
  }

  /** The local bonus target was claimed: sand shards burst out of it and one thin ring opens out. */
  private doBonusClaimed(x: number, y: number, size: number, now: number): void {
    const s = clamp(size / 90, 0.6, 1.6);
    const at = this.attach(-1, 0, 0, x, y);
    this.rings.push({ t0: now, life: 450, at, color: this.bonusGold, r0: 0.3 * size, r1: 1.2 * size });
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + this.rng.range(-0.2, 0.2);
      const sp = this.rng.range(130, 300) * s;
      this.particles.spawn(PK_PIXEL, i % 3 === 0 ? this.white.id : this.bonusGold.id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp - 40 * s, this.rng.range(0.3, 0.45), this.rng.range(2, 3.5) * s, 3, 420 * s, this.rng.next());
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
    this.flash('impact-rifle', at, col, 48 * s, 130, now, null);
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
    this.impact(trackId, u, v, this.p1.x, this.p1.y, col, 'blaster', zone, now, null);
    if (killed) this.kill(ts, col, now);
  }

  // -------------------------------------------------------------------------
  // Effect spawners
  // -------------------------------------------------------------------------

  /** `dir`: screen angle back to the shooter, where the spray leaves (null: unknown). */
  private impact(trackId: number, u: number, v: number, x: number, y: number, col: ColorEntry, weapon: AnyWeaponId, zone: HitZone | null, now: number, dir: number | null): void {
    const ts = this.tracks.get(trackId);
    const s = ts ? fxScale(ts.body.scale) : 1;
    const { sheet, power, size, life } = IMPACT[weapon];
    const rng = this.rng;
    const at = this.attach(trackId, u, v, x, y);
    // Energy burst with its own shock front (plus a sand ring for head hits); a few tapered sparks, thrown back too.
    this.flash(sheet, at, col, size * s, life, now, dir);
    if (zone === 'head') {
      this.rings.push({ t0: now, life: 340, at: { ...at }, color: this.gold, r0: 6 * s, r1: 30 * s * Math.sqrt(power) });
    }
    const sparks = Math.round(5 + 4 * power);
    for (let i = 0; i < sparks; i++) {
      const ang = dir === null || i % 4 === 0 ? rng.range(0, Math.PI * 2) : dir + rng.range(-0.8, 0.8);
      const sp = rng.range(110, 380) * s * (0.75 + 0.25 * power);
      const id = rng.next() < 0.25 ? this.white.id : col.id;
      this.particles.spawn(PK_SPARK, id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp - 70 * s, rng.range(0.12, 0.3), 1, 4.5, 900 * s, rng.next());
    }
    const embers = 1 + Math.round(power);
    for (let i = 0; i < embers; i++) {
      this.particles.spawn(PK_EMBER, col.id, x + rng.range(-5, 5) * s, y + rng.range(-5, 5) * s, rng.range(-30, 30) * s, -rng.range(20, 60) * s, rng.range(0.35, 0.7), rng.range(2.4, 3.6) * s, 2, -30 * s, rng.next());
    }
    if (power >= 1.5 && !this.sparse) {
      for (let i = 0; i < 2; i++) {
        this.particles.spawn(PK_SMOKE, 0, x + rng.range(-8, 8) * s, y + rng.range(-8, 8) * s, rng.range(-20, 20) * s, -rng.range(20, 55) * s, rng.range(0.7, 1.1), rng.range(10, 16) * s, 1.4, -18 * s, rng.next());
      }
    }
    if (trackId >= 0 && ts) {
      // Hit mark on the body. Bounded: a long rifle burst keeps only the most recent marks.
      if (this.scorches.length >= MAX_SCORCHES) this.scorches.shift();
      this.scorches.push({ t0: now, life: 1500, at: { ...at }, color: col, size: 8 * (0.7 + 0.3 * power) * s, rot: rng.range(0, Math.PI * 2) });
    }
    if (trackId >= 0 && ts && !this.plain) {
      // Weaker for rapid-fire weapons so a rifle burst does not strobe the whole body.
      this.bodyFlashes.push({ t0: now, life: 150, trackId, color: col, strength: Math.min(1, 0.3 + 0.45 * power), derez: false });
    }
  }

  /** Starts a frame sequence, turned along `dir` (null: at random); without the sheets a thin ring stands in for the front. */
  private flash(sheet: FlashFx['sheet'], at: Attach, color: ColorEntry, size: number, life: number, now: number, dir: number | null): void {
    // Shield cells keep their upright grid; bursts vary by a few degrees and are mirrored at random.
    const burst = sheet !== 'shield';
    const rot = dir === null ? this.rng.range(0, Math.PI * 2) : burst ? dir + this.rng.range(-0.12, 0.12) : dir;
    this.flashes.push({ t0: now, life, at, color, size, sheet, rot, flip: burst && this.rng.next() < 0.5 });
    if (burst && !this.sprites.sheet(sheet, color)) this.rings.push({ t0: now, life: 240, at: { ...at }, color, r0: 3, r1: size * 0.36 });
  }

  /** The shot hit a wall or nothing at all: a smaller burst, sparks falling off it and a little dust. No
   *  burn mark: the engine does not know where the wall is, so a mark would slide over it while the phone turns. */
  private missPuff(x: number, y: number, col: ColorEntry, weapon: AnyWeaponId, now: number, dir: number): void {
    const rng = this.rng;
    const { sheet, power, size, life } = IMPACT[weapon];
    const k = Math.sqrt(power);
    this.flash(sheet, this.attach(-1, 0, 0, x, y), col, size * 0.75, life, now, dir);
    for (let i = 0; i < 5; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(60, 210) * k;
      this.particles.spawn(PK_SPARK, col.id, x, y, Math.cos(ang) * sp, Math.sin(ang) * sp - 40, rng.range(0.14, 0.3), 0.8, 4, 700, rng.next());
    }
    if (!this.sparse) this.particles.spawn(PK_SMOKE, 0, x, y, rng.range(-10, 10), -rng.range(12, 26), rng.range(0.4, 0.6), 8 * k, 1.5, -10, rng.next());
  }

  /** Thin vapour leaving the muzzle just after the discharge. */
  private muzzleWisp(weapon: AnyWeaponId): void {
    if (this.sparse || !this.gun.isVisible) return;
    const rng = this.rng;
    const n = WISPS[weapon];
    this.vapourWeapon = weapon;
    for (let i = 0; i < n; i++) {
      if (n < 1 && rng.next() > n) return;
      const life = rng.range(0.4, 0.6) + 0.06 * n;
      this.vapour.spawn(PK_SMOKE, 0, rng.range(-1, 3), rng.range(-1, 3), rng.range(-8, 4), -rng.range(16, 32), life, rng.range(5, 7) + n, 1.6, -14, rng.next(), 0.03 + i * 0.07);
    }
  }

  /** The vapour hangs on the muzzle, behind the gun; it goes with the weapon. */
  private drawVapour(ctx: CanvasRenderingContext2D): void {
    if (this.vapour.count === 0) return;
    if (!this.gun.isVisible || this.gun.currentWeapon !== this.vapourWeapon) {
      this.vapour.clear();
      return;
    }
    this.gun.muzzle(this.p2);
    ctx.save();
    ctx.translate(this.p2.x, this.p2.y);
    drawParticles(ctx, this.vapour, this.colors, this.sprites);
    ctx.restore();
  }

  /** Reload details at the energy cell: a breath of vapour off its edge as it leaves, sparks as the new one locks. */
  private emitReload(): void {
    const cue = this.gun.reloadCue(this.p2);
    if (cue === 0 || this.sparse) return;
    const rng = this.rng;
    const { x, y } = this.p2;
    const col = this.colors.get(weaponDef(this.gun.currentWeapon).accent);
    if (cue === 1) {
      // From the upper edge and upwards: the opening and its dial stay clear.
      for (let i = 0; i < 2; i++) this.near.spawn(PK_SMOKE, 0, x + rng.range(-8, 8), y - 14, rng.range(-10, 10), -rng.range(26, 40), rng.range(0.4, 0.55), rng.range(6, 8), 1.6, -16, rng.next(), i * 0.06);
      return;
    }
    for (let i = 0; i < 6; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(70, 190);
      this.near.spawn(PK_SPARK, i % 3 === 0 ? this.white.id : col.id, x + Math.cos(ang) * 17, y + Math.sin(ang) * 17, Math.cos(ang) * sp, Math.sin(ang) * sp - 40, rng.range(0.12, 0.26), 0.8, 4, 800, rng.next());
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
    // overlapping ones. Head hits only merge with head hits (sand + HEADSHOT, beside the head);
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
    const base = { t0: now, t1: now, life: NUMBER_LIFE_MS, at, sprite, caption, value: damage, zone, bucket, stamp: false, lift: 10 + IMPACT[this.hudWeapon].size * 0.34 * s };
    if (sideR > 0) {
      const half = Math.max(sprite.w, caption ? caption.w : 0) / 2;
      const dx = side * (sideR * 1.2 + half + 6 * bucket);
      this.texts.push({ ...base, dx0: dx * 0.85, dx, rise: 6 * bucket, capBelow: true });
      return;
    }
    // Clear of the crosshair's upper line, which stands where the shot hit.
    const dx = side * (sprite.w / 2 + this.rng.range(5, 10) * bucket);
    this.texts.push({ ...base, dx0: dx, dx, rise: 46 * bucket, capBelow: false });
  }

  private numberSprite(value: number, zone: HitZone, bucket: number): TextSprite {
    const head = zone === 'head';
    const st = this.numberStyle;
    st.size = (head ? 24 : zone === 'limb' ? 16 : 19) * bucket;
    st.fill = head ? GOLD : zone === 'limb' ? TEXT_2 : TEXT;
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
    let feet = -Infinity;
    for (let k = 0; k < body.limbs.length; k++) feet = Math.max(feet, body.limbs[k].a.y, body.limbs[k].b.y);
    const top = Math.min(body.headTop.y, feet - 1);
    if (ts.isDrone) this.killDrone(ts, cx, cy, s, victim, attacker, now);
    else {
      // De-rez: a torn line runs from the feet to the head. The outline breaks into graphite shards where it passes,
      // so they leave the line, drift up and outwards, and the part below it is soon empty.
      const count = this.reducedMotion ? 40 : this.plain ? 80 : 180;
      for (let i = 0; i < count; i++) {
        if (i % 4 === 0) sampleBodyPoint(body, rng, this.p1);
        else this.outlinePoint(body, this.p1);
        const side = this.p1.x < cx ? -1 : 1;
        const r = rng.next();
        const at = clamp01((feet - this.p1.y) / (feet - top));
        // From the head they leave sideways and soon, instead of rising into the nameplate.
        const lift = 1 - 0.8 * smoothstep(0.55, 0.9, at);
        // Few large, many small; only small ones cross the face.
        const size = at < 0.82 && r < 0.08 ? rng.range(15, 21) : r < 0.34 ? rng.range(8, 12) * (at < 0.82 ? 1 : 0.6) : rng.range(3.4, 6);
        this.particles.spawn(
          PK_PIXEL,
          rng.next() < 0.86 ? victim.id : attacker.id,
          this.p1.x,
          this.p1.y,
          side * rng.range(4, 74) * (2 - lift) * s + rng.range(-14, 14) * s,
          -rng.range(110, 340) * lift * s,
          (rng.range(0.16, 0.3) + size * 0.018) * (0.6 + 0.4 * lift),
          size * s,
          2.4,
          -40 * s,
          rng.next(),
          // When the line gets there: the inverse of its sine easing.
          ((Math.acos(1 - 2 * at) / Math.PI) * DEREZ_MS) / 1000,
        );
      }
      this.bodyFlashes.push({ t0: now, life: DEREZ_MS, trackId: ts.id, color: victim, strength: 1, derez: true });
    }
    // The stamp waits for the effect and stays below it: the nameplate already says who is out.
    const bucket = Math.round(clamp(s, 0.6, 1.35) * 4) / 4;
    this.stampStyle.size = 10.5 * bucket;
    this.stampStyle.letterSpacing = 2 * bucket;
    const word = ts.isDrone ? 'DESTROYED' : 'ELIMINATED';
    const stamp = this.text.get(`k|${word}|${bucket}`, word, this.stampStyle);
    const y = ts.isDrone ? cy + 0.75 * body.scale : feet + 6 * s;
    screenToAnchor(body, cx, y, this.a0);
    this.texts.push({
      t0: now + (ts.isDrone ? 200 : DEREZ_MS),
      t1: now,
      life: 1100,
      at: this.attach(ts.id, this.a0.u, this.a0.v, cx, y),
      sprite: stamp,
      caption: null,
      value: 0,
      zone: 'torso',
      bucket,
      dx0: 0,
      dx: 0,
      rise: 0,
      stamp: true,
      capBelow: false,
      lift: 0,
    });
  }

  /** A drone bursts: its shell flies apart in all directions behind one pressure ring. */
  private killDrone(ts: TrackState, cx: number, cy: number, s: number, victim: ColorEntry, attacker: ColorEntry, now: number): void {
    const rng = this.rng;
    const count = this.reducedMotion ? 16 : this.plain ? 28 : 54;
    for (let i = 0; i < count; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(40, 330) * s;
      const r = rng.next();
      const size = r < 0.12 ? rng.range(13, 19) : r < 0.4 ? rng.range(7, 11) : rng.range(3, 5.5);
      this.particles.spawn(PK_PIXEL, rng.next() < 0.8 ? victim.id : attacker.id, cx + Math.cos(ang) * 0.3 * ts.body.scale, cy + Math.sin(ang) * 0.16 * ts.body.scale, Math.cos(ang) * sp, Math.sin(ang) * sp * 0.8 - 50 * s, rng.range(0.4, 0.95), size * s, 1.6, 420 * s, rng.next());
    }
    for (let i = 0; i < 12; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const sp = rng.range(180, 480) * s;
      this.particles.spawn(PK_SPARK, rng.next() < 0.5 ? attacker.id : this.white.id, cx, cy, Math.cos(ang) * sp, Math.sin(ang) * sp - 80 * s, rng.range(0.2, 0.45), 1, 3.5, 800 * s, rng.next());
    }
    screenToAnchor(ts.body, cx, cy, this.a0);
    this.rings.push({ t0: now, life: 420, at: this.attach(ts.id, this.a0.u, this.a0.v, cx, cy), color: victim, r0: 0.3 * ts.body.scale, r1: 0.95 * ts.body.scale });
  }

  /** A random point on the outline of a body (sides of the limbs, flanks, head). */
  private outlinePoint(b: BodyShapes, out: Vec2): void {
    const rng = this.rng;
    const pick = Math.floor(rng.next() * (b.limbs.length + 3));
    const t = rng.next();
    if (pick < b.limbs.length) {
      const c = b.limbs[pick];
      const len = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) || 1;
      const r = (rng.next() < 0.5 ? -c.r : c.r) / len;
      out.x = lerp(c.a.x, c.b.x, t) - (c.b.y - c.a.y) * r;
      out.y = lerp(c.a.y, c.b.y, t) + (c.b.x - c.a.x) * r;
    } else if (pick < b.limbs.length + 2 && b.torso.length === 4) {
      const p = b.torso[pick === b.limbs.length ? 0 : 1];
      const q = b.torso[pick === b.limbs.length ? 3 : 2];
      out.x = lerp(p.x, q.x, t);
      out.y = lerp(p.y, q.y, t);
    } else {
      out.x = b.head.c.x + Math.cos(t * Math.PI * 2) * b.head.r;
      out.y = b.head.c.y + Math.sin(t * Math.PI * 2) * b.head.r;
    }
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
   * Body hit tint: a brief, matte wash of the attacker's (muted) colour over the limbs/torso and head.
   * The silhouette is painted opaque into a small low-resolution buffer and blitted with normal blending and
   * the tint intensity as alpha: bilinear upscaling softens the hard capsule edges for free (no blur filter),
   * and painting opaque shapes in the buffer means overlapping capsules (elbows, knees, neck) do not double up.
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
      if (f.derez) {
        this.drawDerez(ctx, ts, f.color, k, this.trackFade(ts, now));
        continue;
      }
      const a = f.strength * 0.16 * Math.pow(1 - k, 1.8) * this.trackFade(ts, now);
      if (a <= 0.002) continue;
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
      ctx.imageSmoothingEnabled = true;
      const inv = 1 / FLASH_RES;
      const buf = this.flashCanvas as HTMLCanvasElement;
      ctx.globalAlpha = clamp01(a);
      ctx.drawImage(buf, sx, sy, ex - sx, ey - sy, sx * inv, sy * inv, (ex - sx) * inv, (ey - sy) * inv);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Kill: a thin, broken line rises from the feet to the shoulders and dissolves the player. A fine hatch covers the body
   * just above it and is lost with the distance; nothing is drawn below the line or on the face. Both pictures are ready
   * (SpriteCache) and only cut to the body here: a scratch canvas per frame cost 12 ms.
   */
  private drawDerez(ctx: CanvasRenderingContext2D, ts: TrackState, col: ColorEntry, k: number, fade: number): void {
    const sheet = this.sprites.sheet('derez', col);
    if (!sheet || fade <= 0) return; // the shards alone then
    const b = ts.body;
    const { x0, y0, x1, y1 } = this.bodyBounds(b, b.scale * 0.08, this.bounds);
    if (!(x1 - x0 > 2 && y1 - y0 > 2)) return;
    ctx.save();
    ctx.beginPath();
    this.traceBody(ctx, b);
    ctx.clip();
    // Everything but the face (the neck reaches into it).
    ctx.beginPath();
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
    ctx.arc(b.head.c.x, b.head.c.y, b.head.r * 1.25, 0, Math.PI * 2);
    ctx.clip('evenodd');
    if (this.reducedMotion) {
      // A still hatch over the whole body that fades out.
      ctx.globalAlpha = clamp01(0.45 * (1 - k) * fade);
      ctx.strokeStyle = col.css;
      ctx.lineWidth = HATCH_LINE;
      ctx.beginPath();
      const h = y1 - y0;
      for (let x = x0 - h; x < x1; x += HATCH_STEP) {
        ctx.moveTo(x, y1);
        ctx.lineTo(x + h, y0);
      }
      ctx.stroke();
    } else {
      const line = lerp(y1, y0, (1 - Math.cos(k * Math.PI)) / 2);
      const width = Math.max(DEREZ_WIDTH * fxScale(b.scale), x1 - x0);
      ctx.globalAlpha = clamp01(fade);
      drawSheet(ctx, sheet, 1, (x0 + x1) / 2, line, width);
      drawSheet(ctx, sheet, 0, (x0 + x1) / 2, line, width);
    }
    ctx.restore();
  }

  /** Adds the body below the head to the path: limbs, trunk and its rounded corners, all wound the same way (one union). */
  private traceBody(ctx: CanvasRenderingContext2D, b: BodyShapes): void {
    for (let k = 0; k < b.limbs.length; k++) traceCapsule(ctx, b.limbs[k].a, b.limbs[k].b, b.limbs[k].r);
    const n = b.torso.length;
    if (n < 3) return;
    let area = 0;
    for (let k = 0; k < n; k++) {
      const p = b.torso[k];
      const q = b.torso[(k + 1) % n];
      area += p.x * q.y - q.x * p.y;
      traceCapsule(ctx, p, q, b.scale * 0.07);
    }
    for (let k = 0; k < n; k++) {
      const p = b.torso[area >= 0 ? k : n - 1 - k];
      if (k === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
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

  /** Opaque silhouette: a translucent band around the body, then solid capsules/torso/head. */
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
    g.strokeStyle = col.rgba(0.3);
    g.lineWidth = b.scale * 0.3;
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

  /** Hit marks: an energy burn, lit in the shooter's colour at first, whose dark scorch holds and then fades. */
  private drawScorches(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.scorches.length === 0) return;
    const p = this.p1;
    for (let i = 0; i < this.scorches.length; i++) {
      const sc = this.scorches[i];
      const age = now - sc.t0;
      if (age < 0 || age >= sc.life) continue;
      const vis = this.resolve(sc.at, now, p);
      if (vis <= 0) continue;
      const k = age / sc.life;
      // Settles from slightly larger to its size in the first 120 ms.
      const settle = 1 + 0.35 * (1 - easeOutCubic(clamp01(age / 120)));
      const r = sc.size * settle;
      ctx.globalAlpha = clamp01(vis * scorchFade(k) * 0.9);
      const sheet = this.sprites.sheet('mark', sc.color);
      if (!sheet) {
        ctx.drawImage(this.sprites.mark(sc.color), p.x - r, p.y - r, r * 2, r * 2);
        continue;
      }
      const lit = 1 - k / MARK_LIT;
      if (lit < 1) drawSheet(ctx, sheet, 1, p.x, p.y, r * 3, sc.rot);
      if (lit <= 0) continue;
      ctx.globalAlpha *= Math.min(1, lit * 1.6);
      drawSheet(ctx, sheet, 0, p.x, p.y, r * 3, sc.rot);
    }
    ctx.globalAlpha = 1;
  }

  /** Spawn protection and bonus shields (ADR-0034): a shell of hex plates fitted to the body; a hit lights up its plates. */
  private drawShields(ctx: CanvasRenderingContext2D, targets: RenderTarget[], now: number): void {
    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      const label = tg.label;
      if (!label || !label.alive || tg.drone || !(label.protected || label.shield)) continue;
      const ts = this.tracks.get(tg.trackId);
      if (!ts) continue;
      const age = now - ts.shieldHitT0;
      const flare = age >= 0 && age < SHELL_HIT_MS ? 0.3 * (1 - age / SHELL_HIT_MS) : 0;
      const strength = label.protected || !label.shield ? 1 : 0.65 + 0.35 * clamp01(label.shield.frac);
      const breathe = this.reducedMotion ? 0 : 0.05 * Math.sin((now / 1000) * 2.2 + tg.trackId);
      this.shell.draw(ctx, ts.body, fitShell(ts.body, now, ts.shell), (SHELL_ALPHA * strength + breathe + flare) * clamp01(tg.alpha), this.dpr, age, ts.shieldHitU, ts.shieldHitV);
    }
    ctx.globalAlpha = 1;
  }

  /** Two thin concentric rings opening out (blocked shots, shield hits). */
  private drawRipples(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.ripples.length === 0) return;
    const p = this.p1;
    ctx.lineWidth = 1;
    for (let i = 0; i < this.ripples.length; i++) {
      const r = this.ripples[i];
      const age = now - r.t0;
      if (age < 0 || age >= r.life) continue;
      const vis = this.resolve(r.at, now, p);
      if (vis <= 0) continue;
      const k = age / r.life;
      for (let w = 0; w < 2; w++) {
        const kw = clamp01(k * 1.25 - w * 0.25);
        if (kw <= 0 || kw >= 1) continue;
        const rad = lerp(r.r0, r.r1, easeOutCubic(kw));
        ctx.globalAlpha = vis * (1 - kw) * 0.85;
        ctx.strokeStyle = r.color.css;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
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
      this.plates.layout(ts.plate, tg, now, dt, this.w, this.h, this.panels);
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

  /** Pressure rings opening out (kills, head hits, claims): start firm, end as a hairline; a soft dark edge keeps them
   *  readable on a bright wall. */
  private drawRings(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.rings.length === 0) return;
    const p = this.p1;
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      const age = now - r.t0;
      if (age < 0 || age >= r.life) continue;
      const vis = this.resolve(r.at, now, p);
      if (vis <= 0) continue;
      const k = age / r.life;
      const sheet = this.sprites.sheet('ring', r.color);
      if (sheet) {
        // The circle has a radius of 70 in a frame of 160.
        ctx.globalAlpha = vis * (1 - k * k);
        drawSheet(ctx, sheet, k < 0.22 ? 0 : k < 0.55 ? 1 : 2, p.x, p.y, (lerp(r.r0, r.r1, easeOutCubic(k)) * 160) / 70);
        continue;
      }
      const width = lerp(2.6, 0.6, easeOutCubic(k));
      ctx.beginPath();
      ctx.arc(p.x, p.y, lerp(r.r0, r.r1, easeOutCubic(k)), 0, Math.PI * 2);
      ctx.globalAlpha = vis * (1 - k) * 0.4;
      ctx.strokeStyle = UNDERLAY;
      ctx.lineWidth = width + 1.6;
      ctx.stroke();
      ctx.globalAlpha = vis * (1 - k);
      ctx.strokeStyle = r.color.css;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** Bursts and shield hits: their frames in turn, the last one fading. */
  private drawFlashes(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.flashes.length === 0) return;
    const p = this.p1;
    for (let i = 0; i < this.flashes.length; i++) {
      const f = this.flashes[i];
      const age = now - f.t0;
      if (age < 0 || age >= f.life) continue;
      const vis = this.resolve(f.at, now, p);
      if (vis <= 0) continue;
      const k = age / f.life;
      const sheet = this.sprites.sheet(f.sheet, f.color);
      if (sheet) {
        // Each frame grows a little while it is shown, so 60 fps stays smooth.
        let frame: number;
        let part: number;
        if (sheet.count === BURST_ENDS.length) {
          frame = 0;
          while (frame < BURST_ENDS.length - 1 && k >= BURST_ENDS[frame]) frame++;
          const from = frame > 0 ? BURST_ENDS[frame - 1] : 0;
          part = (k - from) / (BURST_ENDS[frame] - from);
        } else {
          part = k * sheet.count;
          frame = Math.floor(part);
          part -= frame;
        }
        ctx.globalAlpha = vis * (k > 0.6 ? 1 - ((k - 0.6) / 0.4) * 0.8 : 1);
        drawSheet(ctx, sheet, frame, p.x, p.y, f.size * (0.98 + 0.08 * part), f.rot, f.flip);
      } else {
        const size = f.size * 0.3 * (0.8 + 0.4 * easeOutCubic(k));
        ctx.globalAlpha = vis * (1 - k * k);
        ctx.drawImage(this.sprites.mark(f.color), p.x - size / 2, p.y - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Tracers: hot bolts with a thin coloured edge, wide at the muzzle and thin at the target; the Rail Lance leaves a beam. */
  private drawTracers(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.tracers.length === 0) return;
    for (let i = 0; i < this.tracers.length; i++) {
      const tr = this.tracers[i];
      const age = now - tr.t0;
      if (age < 0 || age >= tr.life) continue;
      const k = age / tr.life;
      // The gun kicks while the shot is still visible: keep the shot on its muzzle.
      if (this.gun.isVisible && this.gun.currentWeapon === tr.weapon) {
        this.gun.muzzle(this.p2);
        tr.x0 = this.p2.x;
        tr.y0 = this.p2.y;
      }
      const dx = tr.x1 - tr.x0;
      const dy = tr.y1 - tr.y0;
      if (Math.hypot(dx, dy) < 1) continue;
      const beam = tr.streak >= 1;
      const sheet = this.sprites.sheet(beam ? 'beam' : 'bolt', tr.color);
      let head: number;
      let tail: number;
      if (beam) {
        // Reaches the target within two frames, then dissolves where it is.
        head = clamp01((age + 12) / 28);
        tail = sheet ? 0 : k > 0.2 ? easeInQuad(clamp01((k - 0.2) / 0.5)) : 0;
      } else {
        // A bolt of `streak` x the shot travelling out to the target.
        const out = lerp(BOLT_START, 1 + tr.streak * 0.5, easeOutQuad(clamp01(k / BOLT_TRAVEL)));
        head = clamp01(out);
        tail = clamp01(out - tr.streak);
        if (k >= BOLT_TRAVEL) tail = lerp(tail, 1, (k - BOLT_TRAVEL) / (1 - BOLT_TRAVEL));
      }
      if (head - tail < 0.005) continue;
      const a = 1 - k * k;
      if (sheet && beam) {
        const at = this.reducedMotion ? 0 : Math.min(2, k * 2.7);
        const frame = Math.min(1, Math.floor(at));
        const mix = at - frame;
        ctx.globalAlpha = a * (1 - mix * mix);
        drawStrip(ctx, sheet, frame, tr.x0, tr.y0, tr.x1, tr.y1, tr.height, head);
        if (mix > 0) {
          ctx.globalAlpha = a * mix;
          drawStrip(ctx, sheet, frame + 1, tr.x0, tr.y0, tr.x1, tr.y1, tr.height, head);
        }
        continue;
      }
      if (sheet) {
        const frame = tr.frame === 2 && age % 60 >= 30 ? 3 : tr.frame;
        ctx.globalAlpha = a;
        // 1.5x at the muzzle, 0.6x at the target: the shot flies away from the player.
        drawStrip(ctx, sheet, frame, tr.x0 + dx * tail, tr.y0 + dy * tail, tr.x0 + dx * head, tr.y0 + dy * head, tr.height * (1.5 - 0.9 * head));
        continue;
      }
      const w = tr.width * (1 - 0.3 * k);
      ctx.globalAlpha = a * 0.3;
      ctx.fillStyle = '#0D0F11';
      boltPath(ctx, tr, tail, head, w + 1.6);
      ctx.globalAlpha = a * 0.95;
      ctx.fillStyle = tr.color.css;
      boltPath(ctx, tr, tail, head, w);
      ctx.globalAlpha = a;
      ctx.fillStyle = HOT;
      boltPath(ctx, tr, lerp(tail, head, 0.22), lerp(tail, head, 0.985), w * 0.5);
    }
    ctx.globalAlpha = 1;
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
        // Settles in from slightly larger, fades at the end.
        k = age / tf.life;
        scale = 1 + 0.25 * (1 - easeOutCubic(clamp01(age / 200)));
        alpha = (age < 60 ? age / 60 : 1) * (k > 0.75 ? 1 - (k - 0.75) / 0.25 : 1);
      } else {
        // Rise over the nominal lifetime since spawn; pop and fade restart whenever the value
        // grows (accumulating bursts).
        k = clamp01(age / NUMBER_LIFE_MS);
        const since = now - tf.t1;
        const fresh = tf.t1 === tf.t0;
        scale = 1 + (fresh ? 0.3 : 0.18) * (1 - easeOutBack(clamp01(since / 150), 1.6));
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
      // The kill stamp sits below the body, but never under the HUD at the bottom edge.
      let y = tf.stamp ? Math.min(p.y, this.h - 76) : p.y - rise - (tf.capBelow ? 0 : tf.lift);
      // A number that rises stops below the target's name and health.
      const plate = tf.stamp || tf.capBelow ? undefined : this.tracks.get(tf.at.trackId)?.plate.box;
      if (plate && plate.active && Math.abs(x - plate.cx) < half + plate.w / 2) {
        const under = plate.bottom + plate.dy + h / 2;
        if (p.y > under) y = Math.max(y, under);
      }
      ctx.globalAlpha = clamp01(alpha * vis);
      if (tf.stamp) {
        // Small dark panel with a hairline border and a coral underline behind the kill stamp.
        const bw = w + 16;
        const bh = h + 2;
        ctx.beginPath();
        roundRectPath(ctx, x - bw / 2, y - bh / 2, bw, bh, 6);
        ctx.fillStyle = PANEL_BG;
        ctx.fill();
        ctx.strokeStyle = PANEL_LINE;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = this.danger.css;
        ctx.fillRect(x - bw / 2 + 8, y + bh / 2 - 3, bw - 16, 1);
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
