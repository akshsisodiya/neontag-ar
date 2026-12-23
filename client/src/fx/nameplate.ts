// Floating nameplates over people's heads (Graphite, #57): a small dark translucent panel with a hairline border,
// the name in Inter Tight, a white health bar (+ damage ghost, segment ticks), a thin teal shield bar and a 1 px
// leader tick down to the head; identity confidence dots, target-lock corner brackets around the body, and ally /
// dummy / protected / dead / unidentified variants. Bonus rewards (ADR-0034): the shield bar with a shield glyph,
// and a sand "NOVA" tag beside the panel.

import type { RenderTarget, TargetLabel } from '../types';
import { plateScale } from './anchor';
import { roundRectPath } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { healthColorCss } from './color';
import { clamp, clamp01, damp, easeInOutCubic, easeOutCubic, lerp } from './easing';
import { ACCENT, ACCENT_TEXT, BAR_TRACK, BAR_TRACK_THIN, DANGER, LEADER, OK, PANEL_BG, PANEL_LINE, TEXT, TEXT_3, UNDERLAY, WARN } from './palette';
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


/** Bonus weapon tag colour (sand, ADR-0034 / #57). */
export const BONUS_TAG = WARN;

const DEAD_GREY = TEXT_3;
const UNKNOWN_GREY = TEXT_3;
/** Dark fill under the ticks / inside glyphs (the panel colour, opaque enough to cut the bar). */
const CUT = 'rgba(12,14,16,0.85)';

/** Quantises plate scale so text sprites are only re-rasterised on meaningful size changes. */
function scaleBucket(s: number): number {
  return Math.round(s * 10) / 10;
}

/** Panel metrics in CSS px for a plate scale. */
interface PlateMetrics {
  padX: number;
  padY: number;
  nameH: number;
  gap: number;
  barH: number;
  shieldGap: number;
  shieldH: number;
  leader: number;
  radius: number;
}

function metrics(s: number, out: PlateMetrics): PlateMetrics {
  out.padX = 8 * s;
  out.padY = 6 * s;
  out.nameH = Math.max(11, 14 * s);
  out.gap = 5 * s;
  out.barH = Math.max(3, 4 * s);
  out.shieldGap = 3 * s;
  out.shieldH = Math.max(1.5, 2 * s);
  out.leader = Math.max(3, 4 * s);
  out.radius = Math.max(5, 8 * s);
  return out;
}

/**
 * Draws nameplates. Owns no per-frame allocations: per-track state lives in PlateState objects
 * owned by the engine.
 */
export class NameplateRenderer {
  private readonly ticks: number[] = [];
  private readonly m: PlateMetrics = { padX: 0, padY: 0, nameH: 0, gap: 0, barH: 0, shieldGap: 0, shieldH: 0, leader: 0, radius: 0 };
  private readonly nameStyle: TextStyle = makeStyle({ size: 12, weight: 600, family: 'display', stroke: null, strokeWidth: 0 });
  private readonly statusStyle: TextStyle = makeStyle({ size: 9.5, weight: 600, letterSpacing: 1, stroke: null, strokeWidth: 0, fill: DANGER });
  private readonly qStyle: TextStyle = makeStyle({ size: 12, weight: 600, family: 'display', stroke: null, strokeWidth: 0, fill: UNKNOWN_GREY });
  private readonly tagStyle: TextStyle = makeStyle({ size: 9, weight: 600, letterSpacing: 1, stroke: null, strokeWidth: 0, fill: BONUS_TAG });
  private readonly accent: ColorEntry;
  private readonly ok: ColorEntry;
  private readonly grey: ColorEntry;
  private readonly white: ColorEntry;
  /** "?" sprites per pixel size (avoids building cache keys every frame). */
  private readonly qSprites: Array<TextSprite | undefined> = [];
  private qGen = -1;

  constructor(
    private readonly colors: ColorTable,
    private readonly text: TextCache,
  ) {
    this.accent = colors.get(ACCENT);
    this.ok = colors.get(OK);
    this.grey = colors.get(DEAD_GREY);
    this.white = colors.get('#FFFFFF');
  }

  /**
   * Updates smoothing + health state and computes the plate box (before decluttering).
   * screenW/H clamp the plate inside the screen.
   */
  layout(st: PlateState, target: RenderTarget, now: number, dt: number, screenW: number, screenH: number): void {
    const body = target.body;
    const s = plateScale(body.scale);
    const tx = body.headTop.x;
    const ty = body.headTop.y - 3 * s;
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

    const m = metrics(s, this.m);
    const box = st.box;
    if (!label) {
      const d = Math.max(16, 20 * s);
      box.w = d;
      box.h = d + m.leader;
    } else {
      this.refreshSprites(st, label, s);
      box.w = Math.max(this.barWidth(s), this.rowWidth(st, label, s)) + m.padX * 2;
      box.h = this.panelHeight(label, m) + m.leader;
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
    const m = metrics(s, this.m);
    const cx = st.box.cx;
    const bottom = st.box.bottom + st.box.dy;
    ctx.globalAlpha = alpha;
    if (!label) {
      this.drawUnknown(ctx, cx, bottom, s, m);
      ctx.globalAlpha = 1;
      return;
    }
    this.refreshSprites(st, label, s);

    // Not on drones: the corners would land on the rotors. Their eye turns to the lock accent instead.
    if (target.aimed && !target.drone && label.relation !== 'ally') this.drawBrackets(ctx, target, st, s, now, !label.alive);

    // Hit reaction: brief, small horizontal nudge (no shake).
    const sinceHit = now - st.meter.hitAt;
    const jolt = sinceHit >= 0 && sinceHit < 160 ? Math.sin(sinceHit * 0.1) * 1.2 * s * (1 - sinceHit / 160) : 0;
    const x = cx + jolt;

    const ally = label.relation === 'ally';
    const dead = !label.alive;
    const w = st.box.w;
    const h = st.box.h - m.leader;
    const left = x - w / 2;
    const top = bottom - st.box.h;
    const panelBottom = top + h;

    // Leader tick from the panel down towards the head.
    ctx.fillStyle = LEADER;
    ctx.fillRect(Math.round(x) - 0.5, panelBottom, 1, m.leader);

    // Panel.
    ctx.beginPath();
    roundRectPath(ctx, left, top, w, h, m.radius);
    ctx.fillStyle = PANEL_BG;
    ctx.fill();
    ctx.strokeStyle = ally && !dead ? this.ok.rgba(0.45) : PANEL_LINE;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Name row: [chip] NAME .......... [shield glyph] [confidence dots]
    const innerL = left + m.padX;
    const innerR = left + w - m.padX;
    const rowCy = top + m.padY + m.nameH / 2;
    const chip = 6 * s;
    this.drawIcon(ctx, innerL + chip / 2, rowCy, s, label, dead, ally);
    const name = st.nameSprite;
    if (name) ctx.drawImage(name.canvas, innerL + chip + 5 * s - 2, rowCy - name.h / 2, name.w, name.h);
    let right = innerR;
    if (label.relation !== 'dummy' && !dead) {
      right = this.drawConfidence(ctx, right, rowCy, s, label.confidence);
    }
    if (!dead && label.shield) this.drawShieldGlyph(ctx, right - 6 * s, rowCy, s);

    const barW = innerR - innerL;
    const barTop = rowCy + m.nameH / 2 + m.gap;
    if (dead) {
      const status = st.statusSprite;
      if (status) ctx.drawImage(status.canvas, innerL - 2, barTop - 1 * s, status.w, status.h);
    } else {
      this.drawBar(ctx, innerL, barTop, barW, m.barH, label, st, now);
      if (label.shield) this.drawShieldBar(ctx, innerL, barTop + m.barH + m.shieldGap, barW, m.shieldH, label.shield.frac, label.shield.timeFrac);
      if (label.special) this.drawSpecialTag(ctx, st, label.special, left + w + 4 * s, top + h / 2, s);
    }
    ctx.globalAlpha = 1;
  }

  private panelHeight(label: TargetLabel, m: PlateMetrics): number {
    const base = m.padY * 2 + m.nameH + m.gap;
    if (!label.alive) return base + Math.max(10, m.nameH * 0.85);
    return base + m.barH + (label.shield ? m.shieldGap + m.shieldH : 0);
  }

  /** Thin teal shield bar under the health bar (shield HP left), dimming as its time runs out. */
  private drawShieldBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, frac: number, timeFrac: number): void {
    const a = ctx.globalAlpha;
    ctx.fillStyle = BAR_TRACK_THIN;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = a * (0.55 + 0.45 * clamp01(timeFrac));
    ctx.fillStyle = this.accent.css;
    ctx.fillRect(x, y, w * clamp01(frac), h);
    ctx.globalAlpha = a;
  }

  /** Line shield glyph (the shield is told by shape, not only by colour). */
  private drawShieldGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
    const hw = 4 * s;
    const hh = 4.5 * s;
    ctx.beginPath();
    ctx.moveTo(cx, cy - hh);
    ctx.lineTo(cx + hw, cy - hh + 1.5 * s);
    ctx.lineTo(cx + hw, cy);
    ctx.quadraticCurveTo(cx + hw, cy + hh * 0.7, cx, cy + hh);
    ctx.quadraticCurveTo(cx - hw, cy + hh * 0.7, cx - hw, cy);
    ctx.lineTo(cx - hw, cy - hh + 1.5 * s);
    ctx.closePath();
    ctx.strokeStyle = ACCENT_TEXT;
    ctx.lineWidth = 1.1;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  /** Sand weapon tag ("NOVA") right of the panel; the sprite is cached per plate. */
  private drawSpecialTag(ctx: CanvasRenderingContext2D, st: PlateState, weapon: string, left: number, cy: number, s: number): void {
    const bucket = scaleBucket(s);
    const gen = this.text.generation;
    if (!st.tagSprite || st.tagWeapon !== weapon || st.tagScale !== bucket || st.tagGen !== gen) {
      const text = weapon.toUpperCase();
      this.tagStyle.size = Math.max(8, 9 * bucket);
      this.tagStyle.letterSpacing = 1 * bucket;
      st.tagSprite = this.text.get(`tag|${text}|${bucket}`, text, this.tagStyle);
      st.tagWeapon = weapon;
      st.tagScale = bucket;
      st.tagGen = gen;
    }
    const sp = st.tagSprite;
    const pw = sp.w + 2 * s;
    const ph = Math.max(12, 15 * s);
    ctx.beginPath();
    roundRectPath(ctx, left, cy - ph / 2, pw, ph, 4 * s);
    ctx.fillStyle = PANEL_BG;
    ctx.fill();
    ctx.strokeStyle = PANEL_LINE;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.drawImage(sp.canvas, left + 1 * s, cy - sp.h / 2, sp.w, sp.h);
  }

  private barWidth(s: number): number {
    return Math.max(60, 84 * s);
  }

  /** Width of the name row (chip + name + right cluster). */
  private rowWidth(st: PlateState, label: TargetLabel, s: number): number {
    const nameW = st.nameSprite ? st.nameSprite.w - 4 : label.name.length * 8 * s;
    const dots = label.relation === 'dummy' || !label.alive ? 0 : 14 * s;
    const shield = label.alive && label.shield ? 12 * s : 0;
    const status = !label.alive && st.statusSprite ? st.statusSprite.w - 4 : 0;
    return Math.max(6 * s + 5 * s + nameW + (dots || shield ? 8 * s : 0) + dots + shield, status);
  }

  private refreshSprites(st: PlateState, label: TargetLabel, s: number): void {
    const bucket = scaleBucket(s);
    const dead = !label.alive;
    const fill = dead ? DEAD_GREY : TEXT;
    const gen = this.text.generation;
    // Compare raw inputs first so steady frames build no strings at all.
    const stale = st.textGen !== gen || st.spriteScale !== bucket;
    if (stale || st.rawName !== label.name || st.nameFill !== fill) {
      const nameText = label.name.toUpperCase();
      const style = this.nameStyle;
      style.size = Math.max(10, 12 * bucket);
      style.letterSpacing = style.size * 0.1;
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
        style.size = Math.max(8.5, 9.5 * bucket);
        style.letterSpacing = 0.9 * bucket;
        st.statusSprite = this.text.get(`s|${statusText}|${bucket}`, statusText, style);
        st.statusSecs = secs;
      }
    }
    st.spriteScale = bucket;
    st.textGen = gen;
  }

  private drawBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: TargetLabel, st: PlateState, now: number): void {
    const meter = st.meter;
    ctx.fillStyle = BAR_TRACK;
    ctx.fillRect(x, y, w, h);
    const fillW = w * meter.value;
    // Damage ghost (coral, drains after a hit).
    if (meter.ghost > meter.value + 0.002) {
      const sinceHit = now - meter.hitAt;
      ctx.fillStyle = sinceHit < 90 ? 'rgba(229,134,122,0.95)' : 'rgba(229,134,122,0.7)';
      ctx.fillRect(x + fillW, y, w * (meter.ghost - meter.value), h);
    }
    if (fillW > 0.5) {
      ctx.fillStyle = healthColorCss(meter.value);
      ctx.fillRect(x, y, fillW, h);
      // Fresh-hit flash over the fill.
      const sinceHit = now - meter.hitAt;
      if (sinceHit >= 0 && sinceHit < 120) {
        ctx.fillStyle = this.white.rgba(0.45 * (1 - sinceHit / 120));
        ctx.fillRect(x, y, fillW, h);
      }
    }
    // Segment ticks: 1 px cuts in the panel colour.
    healthTicks(label.maxHealth, this.ticks);
    if (this.ticks.length > 0) {
      ctx.fillStyle = CUT;
      for (let i = 0; i < this.ticks.length; i++) ctx.fillRect(Math.round(x + w * this.ticks[i]) - 0.5, y, 1, h);
    }
  }

  private drawIcon(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, label: TargetLabel, dead: boolean, ally: boolean): void {
    const r = 3 * s;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (label.protected && !dead) {
      // Hexagon outline (spawn protection).
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k + Math.PI / 6;
        const px = x + Math.cos(a) * r * 1.2;
        const py = y + Math.sin(a) * r * 1.2;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = this.accent.css;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.lineCap = 'butt';
      return;
    }
    if (label.relation === 'dummy') {
      // Target ring with a centre dot.
      ctx.beginPath();
      ctx.arc(x, y, r * 1.1, 0, Math.PI * 2);
      ctx.strokeStyle = this.colors.get(label.color).css;
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, r * 0.4, 0, Math.PI * 2);
      ctx.fillStyle = this.colors.get(label.color).css;
      ctx.fill();
      ctx.lineCap = 'butt';
      return;
    }
    if (ally && !dead) {
      // Chevron (friendly marker), line style.
      ctx.beginPath();
      ctx.moveTo(x - r, y + r * 0.55);
      ctx.lineTo(x, y - r * 0.55);
      ctx.lineTo(x + r, y + r * 0.55);
      ctx.strokeStyle = this.ok.css;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.lineCap = 'butt';
      return;
    }
    // Player colour chip.
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = dead ? this.grey.css : this.colors.get(label.color).css;
    ctx.fill();
    ctx.lineCap = 'butt';
  }

  /** Three small identity-confidence dots ending at `right`; returns the x left of them. */
  private drawConfidence(ctx: CanvasRenderingContext2D, right: number, y: number, s: number, confidence: number): number {
    const n = confidenceDots(confidence);
    const r = Math.max(1, 1.3 * s);
    const step = r * 3;
    for (let i = 0; i < 3; i++) {
      const px = right - r - (2 - i) * step;
      ctx.beginPath();
      ctx.arc(px, y, r, 0, Math.PI * 2);
      ctx.fillStyle = i < n ? TEXT_3 : BAR_TRACK;
      ctx.fill();
    }
    return right - 2 * r - 2 * step - 4 * s;
  }

  /** Thin accent corner brackets around the aimed body (target lock): ease in from further out, then hold. */
  private drawBrackets(ctx: CanvasRenderingContext2D, target: RenderTarget, st: PlateState, s: number, now: number, dead: boolean): void {
    const b = target.body;
    let x0 = b.head.c.x - b.head.r;
    let y0 = b.head.c.y - b.head.r;
    let x1 = b.head.c.x + b.head.r;
    let y1 = b.head.c.y + b.head.r;
    for (let k = 0; k < b.limbs.length; k++) {
      const c = b.limbs[k];
      x0 = Math.min(x0, c.a.x, c.b.x);
      y0 = Math.min(y0, c.a.y, c.b.y);
      x1 = Math.max(x1, c.a.x, c.b.x);
      y1 = Math.max(y1, c.a.y, c.b.y);
    }
    for (let k = 0; k < b.torso.length; k++) {
      const p = b.torso[k];
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    if (!(x1 > x0 && y1 > y0)) return;
    const lockIn = 1 - easeOutCubic(clamp01((now - st.aimedSince) / 180));
    const pad = 6 * s + lockIn * 12;
    // Keep the top brackets clear of the nameplate's leader tick.
    const left = Math.round(x0 - pad) + 0.5;
    const right = Math.round(x1 + pad) - 0.5;
    const top = Math.round(Math.max(y0 - pad, st.box.bottom + st.box.dy + 2)) + 0.5;
    const bot = Math.round(y1 + pad) - 0.5;
    if (bot - top < 8) return;
    const arm = Math.min(10 * s, (right - left) / 3, (bot - top) / 3);
    const a = ctx.globalAlpha;
    ctx.globalAlpha = a * (0.5 + 0.3 * lockIn);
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
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    // A faint dark underlay keeps the thin accent readable over light walls.
    ctx.strokeStyle = UNDERLAY;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = dead ? this.grey.css : this.accent.css;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = a;
  }

  /** Unidentified person: a small round panel with "?" and the leader tick. */
  private drawUnknown(ctx: CanvasRenderingContext2D, x: number, bottom: number, s: number, m: PlateMetrics): void {
    const d = Math.max(16, 20 * s);
    const r = d / 2;
    const cy = bottom - m.leader - r;
    ctx.fillStyle = LEADER;
    ctx.fillRect(Math.round(x) - 0.5, cy + r, 1, m.leader);
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = PANEL_BG;
    ctx.fill();
    ctx.strokeStyle = PANEL_LINE;
    ctx.lineWidth = 1;
    ctx.stroke();
    const size = Math.round(Math.max(10, 12 * s));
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
    ctx.drawImage(q.canvas, x - q.w / 2, cy - q.h / 2, q.w, q.h);
  }
}
