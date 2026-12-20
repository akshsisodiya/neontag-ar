// Floating nameplates over people's heads: name + health bar (+ damage ghost, ticks, identity
// confidence dots, aim brackets, ally / dummy / protected / dead / unidentified variants). Bonus rewards
// (ADR-0034): a pearl shield strip with a hex glyph over the health bar, and a gold "NOVA" tag beside it.

import type { RenderTarget, TargetLabel } from '../types';
import { plateScale } from './anchor';
import { roundRectPath } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { healthColorCss } from './color';
import { clamp, clamp01, damp, easeInOutCubic, lerp } from './easing';
import type { TextCache, TextSprite, TextStyle } from './text';
import { makeStyle } from './text';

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

/** Per-track nameplate state kept by the engine. */
export class PlateState {
  x = 0;
  y = 0;
  initialized = false;
  readonly meter = new HealthMeter();
  playerId: string | null = null;
  readonly box: PlateBox = { cx: 0, bottom: 0, w: 0, h: 0, dy: 0, active: false };
  // Cached text sprites (refreshed when text / scale bucket / cache generation change).
  nameSprite: TextSprite | null = null;
  rawName = '';
  nameFill = '';
  statusSprite: TextSprite | null = null;
  statusSecs = -2;
  textGen = -1;
  /** Scale used for the cached sprites (quantised). */
  spriteScale = 0;
  /** Lock-on animation start (aim brackets). */
  aimedSince = -Infinity;
  wasAimed = false;
  /** Bonus weapon tag ("NOVA") sprite, its weapon and the scale / text generation it was made for. */
  tagSprite: TextSprite | null = null;
  tagWeapon: string | null = null;
  tagScale = 0;
  tagGen = -1;
}

/** Pearl (bonus shield) and bonus gold (ADR-0034). */
export const SHIELD_PEARL = '#CFE8FF';
export const BONUS_GOLD = '#FFC94D';

const ALLY_TINT = '#9DFFC6';
const DEAD_GREY = '#8A93A6';
const UNKNOWN_GREY = '#AAB3C5';
const AIM_RED = '#FF3B5C';
const PROTECT_CYAN = '#7DF9FF';

/** Quantises plate scale so text sprites are only re-rasterised on meaningful size changes. */
function scaleBucket(s: number): number {
  return Math.round(s * 10) / 10;
}

/**
 * Draws nameplates. Owns no per-frame allocations: per-track state lives in PlateState objects
 * owned by the engine.
 */
export class NameplateRenderer {
  private readonly ticks: number[] = [];
  private readonly nameStyle: TextStyle = makeStyle({ size: 13, weight: 800, letterSpacing: 1.2, strokeWidth: 3 });
  private readonly statusStyle: TextStyle = makeStyle({
    size: 10,
    weight: 800,
    letterSpacing: 1,
    strokeWidth: 0,
    stroke: null,
    fill: '#FFD7DD',
  });
  private readonly qStyle: TextStyle = makeStyle({ size: 14, weight: 900, strokeWidth: 0, stroke: null, fill: UNKNOWN_GREY });
  private readonly tagStyle: TextStyle = makeStyle({ size: 9, weight: 900, letterSpacing: 1.2, strokeWidth: 2.5, fill: BONUS_GOLD, stroke: 'rgba(30,18,0,0.92)' });
  private readonly pearl: ColorEntry;
  private readonly aimRed: ColorEntry;
  private readonly allyTint: ColorEntry;
  private readonly grey: ColorEntry;
  private readonly unknownGrey: ColorEntry;
  private readonly cyan: ColorEntry;
  private readonly white: ColorEntry;
  /** "?" sprites per pixel size (avoids building cache keys every frame). */
  private readonly qSprites: Array<TextSprite | undefined> = [];
  private qGen = -1;

  constructor(
    private readonly colors: ColorTable,
    private readonly text: TextCache,
  ) {
    this.aimRed = colors.get(AIM_RED);
    this.allyTint = colors.get(ALLY_TINT);
    this.grey = colors.get(DEAD_GREY);
    this.unknownGrey = colors.get(UNKNOWN_GREY);
    this.cyan = colors.get(PROTECT_CYAN);
    this.white = colors.get('#FFFFFF');
    this.pearl = colors.get(SHIELD_PEARL);
  }

  /**
   * Updates smoothing + health state and computes the plate box (before decluttering).
   * screenW/H clamp the plate inside the screen.
   */
  layout(st: PlateState, target: RenderTarget, now: number, dt: number, screenW: number, screenH: number): void {
    const body = target.body;
    const s = plateScale(body.scale);
    const tx = body.headTop.x;
    const ty = body.headTop.y - 5 * s;
    if (!st.initialized || Math.hypot(tx - st.x, ty - st.y) > 140) {
      st.x = tx;
      st.y = ty;
      st.initialized = true;
    } else {
      // Light smoothing only: landmarks are already filtered upstream, more lag would look floaty.
      st.x = damp(st.x, tx, 28, dt);
      st.y = damp(st.y, ty, 28, dt);
    }
    const label = target.label;
    if (label) {
      if (st.playerId !== label.playerId) {
        st.playerId = label.playerId;
        st.meter.reset(label.maxHealth > 0 ? label.health / label.maxHealth : 0);
      } else {
        st.meter.update(label.maxHealth > 0 ? label.health / label.maxHealth : 0, now);
      }
    } else {
      st.playerId = null;
    }
    const aimed = target.aimed && !!label && label.relation !== 'ally';
    if (aimed && !st.wasAimed) st.aimedSince = now;
    st.wasAimed = aimed;

    const box = st.box;
    if (!label) {
      box.w = 24 * s;
      box.h = 24 * s;
    } else {
      box.w = Math.max(this.barWidth(s), this.nameWidth(label, s)) + 14 * s;
      box.h = (label.alive ? (label.shield ? 37 : 33) : 46) * s;
    }
    const halfW = box.w / 2;
    box.cx = clamp(st.x, halfW + 4, Math.max(halfW + 4, screenW - halfW - 4));
    box.bottom = clamp(st.y, box.h + 6, Math.max(box.h + 6, screenH - 4));
    box.dy = 0;
    box.active = true;
  }

  draw(ctx: CanvasRenderingContext2D, st: PlateState, target: RenderTarget, now: number): void {
    const label = target.label;
    const s = plateScale(target.body.scale);
    const alpha = clamp01(target.alpha) * (label ? confidenceAlpha(label.confidence) : 0.85);
    if (alpha <= 0.01) return;
    const cx = st.box.cx;
    const bottom = st.box.bottom + st.box.dy;
    if (!label) {
      this.drawUnknown(ctx, cx, bottom, s, alpha);
      return;
    }
    this.refreshSprites(st, label, s);

    // Hit reaction: brief horizontal jolt.
    const sinceHit = now - st.meter.hitAt;
    const jolt = sinceHit >= 0 && sinceHit < 180 ? Math.sin(sinceHit * 0.11) * 2.2 * s * (1 - sinceHit / 180) : 0;
    const x = cx + jolt;

    const ally = label.relation === 'ally';
    const dead = !label.alive;
    const baseColor = dead ? this.grey : this.colors.get(label.color);
    const barW = this.barWidth(s);
    const barH = Math.max(6, 9 * s);
    const pointerH = 5 * s;

    ctx.globalAlpha = alpha;
    let barBottom: number;
    if (dead) {
      const status = st.statusSprite;
      const sh = status ? status.h : 14 * s;
      const statusY = bottom - sh / 2 - 1 * s;
      if (status) this.drawStatusPill(ctx, x, statusY, status, s);
      barBottom = statusY - sh / 2 - 2 * s;
    } else {
      this.drawPointer(ctx, x, bottom, pointerH, s, baseColor);
      barBottom = bottom - pointerH;
    }
    const barTop = barBottom - barH;
    this.drawBar(ctx, x - barW / 2, barTop, barW, barH, label, st, now, baseColor, dead);
    if (!dead && label.shield) this.drawShieldStrip(ctx, x - barW / 2, barTop, barW, s, label.shield.frac, label.shield.timeFrac);
    if (!dead && label.special) this.drawSpecialTag(ctx, st, label.special, x + barW / 2 + 3 * s, barTop + barH / 2, s);

    // Name row: [icon] NAME [confidence dots]
    const name = st.nameSprite;
    if (name) {
      const nameCy = barTop - 3 * s - name.h * 0.5 + 3 * s;
      const iconW = 11 * s;
      const dotsW = label.relation === 'dummy' ? 0 : 13 * s;
      const rowW = iconW + name.w - 6 + dotsW;
      const left = x - rowW / 2;
      this.drawIcon(ctx, left + iconW / 2, nameCy, s, label, dead, ally);
      ctx.drawImage(name.canvas, left + iconW - 3, nameCy - name.h / 2, name.w, name.h);
      if (dotsW > 0) this.drawConfidence(ctx, left + iconW + name.w - 6 + 4 * s, nameCy, s, label.confidence, baseColor);
    }

    if (target.aimed && label.relation !== 'ally') {
      this.drawBrackets(ctx, x, bottom, st, s, now, dead);
    }
    ctx.globalAlpha = 1;
  }

  /** Bonus shield: a pearl strip just above the health bar (HP left), dimming as its time runs out, + a hex glyph. */
  private drawShieldStrip(ctx: CanvasRenderingContext2D, x: number, barTop: number, w: number, s: number, frac: number, timeFrac: number): void {
    const h = Math.max(2, 3 * s);
    const y = barTop - h - 2 * s;
    const a = ctx.globalAlpha;
    ctx.fillStyle = 'rgba(2,5,12,0.6)';
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.globalAlpha = a * (0.55 + 0.45 * clamp01(timeFrac));
    ctx.fillStyle = this.pearl.css;
    ctx.fillRect(x, y, w * clamp01(frac), h);
    ctx.globalAlpha = a;
    // Hex glyph at the left end (the shield is told by shape, not only by colour).
    const r = Math.max(3, 4 * s);
    const gx = x - r - 3 * s;
    const gy = y + h / 2;
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const ang = Math.PI / 6 + (k * Math.PI) / 3;
      const px = gx + Math.cos(ang) * r;
      const py = gy + Math.sin(ang) * r;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(8,14,26,0.85)';
    ctx.fill();
    ctx.strokeStyle = this.pearl.css;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  /** Gold weapon tag ("NOVA") right of the health bar; the sprite is cached per plate. */
  private drawSpecialTag(ctx: CanvasRenderingContext2D, st: PlateState, weapon: string, left: number, cy: number, s: number): void {
    const bucket = scaleBucket(s);
    const gen = this.text.generation;
    if (!st.tagSprite || st.tagWeapon !== weapon || st.tagScale !== bucket || st.tagGen !== gen) {
      const text = weapon.toUpperCase();
      this.tagStyle.size = Math.max(8, 9.5 * bucket);
      st.tagSprite = this.text.get(`tag|${text}|${bucket}`, text, this.tagStyle);
      st.tagWeapon = weapon;
      st.tagScale = bucket;
      st.tagGen = gen;
    }
    const sp = st.tagSprite;
    ctx.drawImage(sp.canvas, left, cy - sp.h / 2, sp.w, sp.h);
  }

  private barWidth(s: number): number {
    return Math.max(62, 92 * s);
  }

  private nameWidth(label: TargetLabel, s: number): number {
    // Approximation for layout (exact width is known once the sprite exists).
    return label.name.length * 8.6 * s + 30 * s;
  }

  private refreshSprites(st: PlateState, label: TargetLabel, s: number): void {
    const bucket = scaleBucket(s);
    const ally = label.relation === 'ally';
    const dead = !label.alive;
    const fill = dead ? DEAD_GREY : ally ? ALLY_TINT : '#FFFFFF';
    const gen = this.text.generation;
    // Compare raw inputs first so steady frames build no strings at all.
    const stale = st.textGen !== gen || st.spriteScale !== bucket;
    if (stale || st.rawName !== label.name || st.nameFill !== fill) {
      const nameText = label.name.toUpperCase();
      const style = this.nameStyle;
      style.size = Math.max(10.5, 13.5 * bucket);
      style.letterSpacing = 1.2 * bucket;
      style.strokeWidth = Math.max(2.2, 3 * bucket);
      style.fill = fill;
      st.nameSprite = this.text.get(`n|${nameText}|${fill}|${bucket}`, nameText, style);
      st.rawName = label.name;
      st.nameFill = fill;
    }
    if (dead) {
      const secs = label.respawnInMs !== null ? Math.max(0, Math.ceil(label.respawnInMs / 1000)) : -1;
      if (stale || st.statusSecs !== secs || !st.statusSprite) {
        const statusText = secs >= 0 ? `ELIMINATED · ${secs}s` : 'ELIMINATED';
        const style = this.statusStyle;
        style.size = Math.max(9, 10.5 * bucket);
        style.letterSpacing = 1 * bucket;
        st.statusSprite = this.text.get(`s|${statusText}|${bucket}`, statusText, style);
        st.statusSecs = secs;
      }
    }
    st.spriteScale = bucket;
    st.textGen = gen;
  }

  private drawPointer(ctx: CanvasRenderingContext2D, x: number, tipY: number, h: number, s: number, color: ColorEntry): void {
    const w = 5 * s;
    ctx.beginPath();
    ctx.moveTo(x - w, tipY - h);
    ctx.lineTo(x + w, tipY - h);
    ctx.lineTo(x, tipY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(4,8,16,0.85)';
    ctx.fill();
    ctx.strokeStyle = color.rgba(0.95);
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  private drawBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    label: TargetLabel,
    st: PlateState,
    now: number,
    border: ColorEntry,
    dead: boolean,
  ): void {
    const r = h / 2;
    const meter = st.meter;
    // Dark outer halo for contrast on bright camera images.
    ctx.beginPath();
    roundRectPath(ctx, x - 2.5, y - 2.5, w + 5, h + 5, r + 2.5);
    ctx.fillStyle = 'rgba(2,5,12,0.55)';
    ctx.fill();
    // Track.
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = 'rgba(8,12,24,0.92)';
    ctx.fill();

    if (!dead) {
      ctx.save();
      ctx.beginPath();
      roundRectPath(ctx, x, y, w, h, r);
      ctx.clip();
      const fillW = w * meter.value;
      // Damage ghost (white, drains after a hit).
      if (meter.ghost > meter.value + 0.002) {
        const gw = w * (meter.ghost - meter.value);
        const sinceHit = now - meter.hitAt;
        ctx.fillStyle = sinceHit < 90 ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.82)';
        ctx.fillRect(x + fillW, y, gw, h);
      }
      if (fillW > 0.5) {
        ctx.fillStyle = healthColorCss(meter.value);
        ctx.fillRect(x, y, fillW, h);
        // Gloss on the upper half.
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        ctx.fillRect(x, y, fillW, h * 0.42);
        // Fresh-hit flash over the fill.
        const sinceHit = now - meter.hitAt;
        if (sinceHit >= 0 && sinceHit < 140) {
          ctx.fillStyle = this.white.rgba(0.55 * (1 - sinceHit / 140));
          ctx.fillRect(x, y, fillW, h);
        }
      }
      // Segment ticks.
      healthTicks(label.maxHealth, this.ticks);
      if (this.ticks.length > 0) {
        ctx.fillStyle = 'rgba(4,8,16,0.75)';
        for (let i = 0; i < this.ticks.length; i++) {
          ctx.fillRect(Math.round(x + w * this.ticks[i]) - 0.75, y, 1.5, h);
        }
      }
      ctx.restore();
    }

    // Border in the label colour.
    ctx.beginPath();
    roundRectPath(ctx, x, y, w, h, r);
    ctx.strokeStyle = border.rgba(dead ? 0.7 : 1);
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  private drawStatusPill(ctx: CanvasRenderingContext2D, x: number, cy: number, sprite: TextSprite, s: number): void {
    const w = sprite.w + 4 * s;
    const h = sprite.h - 2;
    ctx.beginPath();
    roundRectPath(ctx, x - w / 2, cy - h / 2, w, h, h / 2);
    ctx.fillStyle = 'rgba(70,8,20,0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,59,92,0.9)';
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.drawImage(sprite.canvas, x - sprite.w / 2, cy - sprite.h / 2, sprite.w, sprite.h);
  }

  private drawIcon(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    s: number,
    label: TargetLabel,
    dead: boolean,
    ally: boolean,
  ): void {
    const r = 4.2 * s;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(4,8,16,0.9)';
    if (label.protected && !dead) {
      // Hexagon shield.
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k + Math.PI / 6;
        const px = x + Math.cos(a) * r * 1.15;
        const py = y + Math.sin(a) * r * 1.15;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = this.cyan.rgba(0.9);
      ctx.fill();
      ctx.stroke();
      return;
    }
    if (label.relation === 'dummy') {
      // Target rings.
      ctx.beginPath();
      ctx.arc(x, y, r * 1.05, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(4,8,16,0.85)';
      ctx.fill();
      ctx.strokeStyle = this.colors.get(label.color).rgba(1);
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.42, 0, Math.PI * 2);
      ctx.fillStyle = this.colors.get(label.color).rgba(1);
      ctx.fill();
      return;
    }
    if (ally) {
      // Chevron (friendly marker).
      ctx.beginPath();
      ctx.moveTo(x - r, y - r * 0.2);
      ctx.lineTo(x, y - r);
      ctx.lineTo(x + r, y - r * 0.2);
      ctx.lineTo(x + r, y + r * 0.45);
      ctx.lineTo(x, y - r * 0.35);
      ctx.lineTo(x - r, y + r * 0.45);
      ctx.closePath();
      ctx.fillStyle = this.allyTint.rgba(1);
      ctx.fill();
      ctx.stroke();
      return;
    }
    // Diamond chip in the player's colour.
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.fillStyle = dead ? this.grey.rgba(1) : this.colors.get(label.color).rgba(1);
    ctx.fill();
    ctx.stroke();
  }

  private drawConfidence(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, confidence: number, color: ColorEntry): void {
    const n = confidenceDots(confidence);
    const r = Math.max(1.3, 1.7 * s);
    for (let i = 0; i < 3; i++) {
      const px = x + i * r * 2.7;
      ctx.beginPath();
      ctx.arc(px, y, r, 0, Math.PI * 2);
      ctx.fillStyle = i < n ? color.rgba(1) : 'rgba(4,8,16,0.75)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(4,8,16,0.85)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  private drawBrackets(ctx: CanvasRenderingContext2D, x: number, bottom: number, st: PlateState, s: number, now: number, dead: boolean): void {
    const box = st.box;
    const since = now - st.aimedSince;
    // Lock-on: brackets slam in from further out, then breathe gently.
    const lockIn = since < 140 ? 1 - since / 140 : 0;
    const breathe = Math.sin(now * 0.008) * 1.2;
    const pad = 5 * s + lockIn * 14 + breathe;
    const left = x - box.w / 2 - pad;
    const right = x + box.w / 2 + pad;
    const top = bottom - box.h - pad;
    const bot = bottom + pad * 0.4;
    const arm = 7 * s;
    const color = dead ? this.grey : this.aimRed;
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.moveTo(left, top + arm);
      ctx.lineTo(left, top);
      ctx.lineTo(left + arm, top);
      ctx.moveTo(right - arm, top);
      ctx.lineTo(right, top);
      ctx.lineTo(right, top + arm);
      ctx.moveTo(right, bot - arm);
      ctx.lineTo(right, bot);
      ctx.lineTo(right - arm, bot);
      ctx.moveTo(left + arm, bot);
      ctx.lineTo(left, bot);
      ctx.lineTo(left, bot - arm);
      if (pass === 0) {
        ctx.strokeStyle = 'rgba(4,8,16,0.8)';
        ctx.lineWidth = 4;
      } else {
        ctx.strokeStyle = color.rgba(1 - lockIn * 0.5);
        ctx.lineWidth = 2;
      }
      ctx.lineCap = 'square';
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  private drawUnknown(ctx: CanvasRenderingContext2D, x: number, bottom: number, s: number, alpha: number): void {
    const r = 10 * s;
    const cy = bottom - r - 2 * s;
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, cy, r + 2.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2,5,12,0.45)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8,12,24,0.88)';
    ctx.fill();
    ctx.strokeStyle = this.unknownGrey.rgba(0.95);
    ctx.lineWidth = 2;
    ctx.stroke();
    const size = Math.round(Math.max(10, 13 * s));
    if (this.qGen !== this.text.generation) {
      this.qSprites.length = 0;
      this.qGen = this.text.generation;
    }
    let q = this.qSprites[size];
    if (!q) {
      this.qStyle.size = size;
      q = this.text.get(`q|${size}`, '?', this.qStyle);
      this.qSprites[size] = q;
    }
    ctx.drawImage(q.canvas, x - q.w / 2, cy - q.h / 2 + 0.5, q.w, q.h);
    ctx.globalAlpha = 1;
  }
}
