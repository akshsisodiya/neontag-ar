// Centre crosshair (Graphite, #57): a thin white cross with a gap, a centre dot and a dashed ring in the state
// colour when the aim is on someone ("LOCKED · NAME" caption on a small panel), fire spread, hit markers and a thin
// reload progress ring.

import type { AnyWeaponId } from '../../../shared/constants';
import type { CrosshairState, TargetLabel } from '../types';
import { roundRectPath } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import type { Spring } from './easing';
import { clamp01, easeOutCubic, springStep } from './easing';
import { ACCENT, BAR_TRACK, DANGER, OK, PANEL_BG, PANEL_LINE, TEXT, TEXT_2, TEXT_3, UNDERLAY, WARN } from './palette';
import type { TextCache, TextSprite, TextStyle } from './text';
import { makeStyle } from './text';

/** State colours (Graphite): the lock ring is the one accent; allies OK green; the bonus target sand. */
export const CROSSHAIR_COLORS: Record<CrosshairState, string> = {
  idle: TEXT,
  enemy: ACCENT,
  ally: OK,
  unknown: TEXT_3,
  /** Public place, a person without a name: a hollow ring instead of the cross. */
  unnamed: TEXT_2,
  /** Shields have one colour (ShieldShell); blue would read as team colour B. The arms turn teal too, unlike the lock. */
  blocked: ACCENT,
  /** The local player's bonus target (ADR-0034): sand. */
  bonus: WARN,
};

/** Dash pattern of the lock ring (2 on, 4.28 off at r = 15: 15 dashes around). */
const RING_DASH: number[] = [2, 4.28];
const NO_DASH: number[] = [];

const SPREAD_KICK: Record<AnyWeaponId, number> = { blaster: 9, rifle: 5.5, rail: 16, nova: 14 };
const HIT_MS = 260;
const KILL_MS = 520;

/** Label text under the crosshair for a state (and the aimed target's label). */
export function crosshairCaption(state: CrosshairState, label: TargetLabel | null): string {
  switch (state) {
    case 'enemy':
      return label ? `LOCKED · ${label.name.toUpperCase()}` : 'LOCKED';
    case 'ally':
      return label ? `ALLY · ${label.name.toUpperCase()}` : 'ALLY';
    case 'unknown':
      return 'UNIDENTIFIED';
    case 'unnamed':
      // Nothing is said about strangers; "Anna?" is a button of the HUD.
      return '';
    case 'bonus':
      // BonusRenderer draws the tag beside its ring, clear of the crystal.
      return '';
    case 'blocked':
      if (label && !label.alive) return 'DOWN';
      return label && label.protected ? 'SHIELDED' : 'BLOCKED';
    default:
      return '';
  }
}

export class CrosshairRenderer {
  private readonly spread: Spring = { x: 0, v: 0 };
  private hitT0 = -Infinity;
  private hitKill = false;
  private hitHead = false;
  private hitAbsorbed = false;
  private blockT0 = -Infinity;
  private lockT0 = -Infinity;
  private lastState: CrosshairState = 'idle';
  private caption: TextSprite | null = null;
  private captionState: CrosshairState | null = null;
  private captionName: string | null = null;
  private captionAlive = true;
  private captionProtected = false;
  private captionGen = -1;
  private readonly entries: Record<CrosshairState, ColorEntry>;
  private readonly warn: ColorEntry;
  private readonly danger: ColorEntry;
  private readonly pearl: ColorEntry;
  private readonly captionStyle: TextStyle = makeStyle({ size: 9.5, weight: 600, letterSpacing: 1.1, stroke: null, strokeWidth: 0 });

  constructor(
    colors: ColorTable,
    private readonly text: TextCache,
  ) {
    this.entries = {
      idle: colors.get(CROSSHAIR_COLORS.idle),
      enemy: colors.get(CROSSHAIR_COLORS.enemy),
      ally: colors.get(CROSSHAIR_COLORS.ally),
      unknown: colors.get(CROSSHAIR_COLORS.unknown),
      unnamed: colors.get(CROSSHAIR_COLORS.unnamed),
      blocked: colors.get(CROSSHAIR_COLORS.blocked),
      bonus: colors.get(CROSSHAIR_COLORS.bonus),
    };
    this.warn = colors.get(WARN);
    this.danger = colors.get(DANGER);
    this.pearl = colors.get(ACCENT);
  }

  fire(weapon: AnyWeaponId): void {
    this.spread.v += (SPREAD_KICK[weapon] ?? 9) * 22;
  }

  /** Hit marker; `absorbed` = a bonus shield took all of it (a hollow diamond instead of the X, ADR-0034). */
  hit(killed: boolean, headshot: boolean, now: number, absorbed = false): void {
    this.hitT0 = now;
    this.hitKill = killed;
    this.hitHead = headshot;
    this.hitAbsorbed = absorbed && !killed;
  }

  blocked(now: number): void {
    this.blockT0 = now;
  }

  clear(): void {
    this.spread.x = this.spread.v = 0;
    this.hitT0 = -Infinity;
    this.blockT0 = -Infinity;
  }

  update(dt: number): void {
    springStep(this.spread, dt, 420, 30);
  }

  /**
   * Draws at (cx, cy). `reload` = reload progress 0..1 or null; `accent` = weapon colour for the
   * reload ring; `dim` fades everything (e.g. while dead).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    state: CrosshairState,
    label: TargetLabel | null,
    now: number,
    reload: number | null,
    accent: ColorEntry,
    dim: number,
  ): void {
    if (state !== this.lastState) {
      if (state !== 'idle') this.lockT0 = now;
      this.lastState = state;
    }
    const sinceBlock = now - this.blockT0;
    const blockedFlash = sinceBlock >= 0 && sinceBlock < 300;
    const effState: CrosshairState = blockedFlash ? 'blocked' : state;
    const col = this.entries[effState];
    const a = clamp01(dim);
    if (a <= 0.01) return;
    ctx.globalAlpha = a;

    if (effState === 'unnamed') this.drawHollowRing(ctx, cx, cy, col);
    else this.drawCross(ctx, cx, cy, effState, col, now);

    // Reload progress ring: hairline track + accent arc.
    if (reload !== null) {
      const p = clamp01(reload);
      ctx.beginPath();
      ctx.arc(cx, cy, 24, 0, Math.PI * 2);
      ctx.strokeStyle = BAR_TRACK;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 24, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
      ctx.strokeStyle = accent.rgba(1);
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Hit marker.
    const hitMs = this.hitKill ? KILL_MS : HIT_MS;
    const hitAge = now - this.hitT0;
    if (hitAge >= 0 && hitAge < hitMs && this.hitAbsorbed) {
      // Fully absorbed by a bonus shield: a hollow diamond.
      const k = hitAge / hitMs;
      const alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      const r = 11 * (1 + 0.2 * Math.max(0, 1 - hitAge / 90));
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.strokeStyle = this.pearl.rgba(alpha);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else if (hitAge >= 0 && hitAge < hitMs) {
      const k = hitAge / hitMs;
      const pop = 1 + 0.2 * Math.max(0, 1 - hitAge / 90);
      const r1 = (this.hitKill ? 8 : 6) * pop;
      const r2 = (this.hitKill ? 17 : 12) * pop;
      const color = this.hitKill ? this.danger : this.hitHead ? this.warn : this.entries.idle;
      const alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      // Four tapered ticks: a fine point towards the centre, wide outside.
      const hw = (this.hitKill ? 1.15 : 0.9) * pop;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const dx = i & 1 ? Math.SQRT1_2 : -Math.SQRT1_2;
        const dy = i & 2 ? Math.SQRT1_2 : -Math.SQRT1_2;
        ctx.moveTo(cx + dx * r1, cy + dy * r1);
        ctx.lineTo(cx + dx * r2 - dy * hw, cy + dy * r2 + dx * hw);
        ctx.lineTo(cx + dx * r2 + dy * hw, cy + dy * r2 - dx * hw);
        ctx.closePath();
      }
      ctx.lineJoin = 'round';
      ctx.strokeStyle = UNDERLAY;
      ctx.lineWidth = 1.8;
      ctx.globalAlpha = a * alpha;
      ctx.stroke();
      ctx.globalAlpha = a;
      ctx.fillStyle = color.rgba(alpha);
      ctx.fill();
    }

    // Caption ("LOCKED · BOB") on a small panel under the cross.
    this.drawCaption(ctx, cx, cy + 42, effState, label);
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /** No cross, no dot: a shot at this person does not count. */
  private drawHollowRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, col: ColorEntry): void {
    ctx.beginPath();
    ctx.arc(cx, cy, 13 + Math.max(0, this.spread.x) * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = UNDERLAY;
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = col.rgba(1);
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  private drawCross(ctx: CanvasRenderingContext2D, cx: number, cy: number, effState: CrosshairState, col: ColorEntry, now: number): void {
    // Cross: four thin white arms around a gap (state colour only for the non-enemy states, so the lock reads by
    // the ring, as in the mockup).
    const spread = Math.max(0, this.spread.x);
    const gap = 9 + spread;
    const len = effState === 'idle' ? 11 : 15;
    const armCol = effState === 'idle' || effState === 'enemy' ? this.entries.idle : col;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - gap - len, cy);
    ctx.lineTo(cx - gap, cy);
    ctx.moveTo(cx + gap, cy);
    ctx.lineTo(cx + gap + len, cy);
    ctx.moveTo(cx, cy - gap - len);
    ctx.lineTo(cx, cy - gap);
    ctx.moveTo(cx, cy + gap);
    ctx.lineTo(cx, cy + gap + len);
    // A soft, thin underlay keeps it readable over bright walls without a heavy outline.
    ctx.strokeStyle = UNDERLAY;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = armCol.rgba(1);
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Centre dot (accent).
    ctx.beginPath();
    ctx.arc(cx, cy, 1.6, 0, Math.PI * 2);
    ctx.fillStyle = effState === 'idle' ? this.entries.enemy.rgba(1) : col.rgba(1);
    ctx.fill();

    // Dashed lock ring in the state colour: closes in from further out, then holds still.
    if (effState !== 'idle') {
      const k = easeOutCubic(clamp01((now - this.lockT0) / 160));
      const r = 15 + 7 * (1 - k) + spread * 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.setLineDash(RING_DASH);
      ctx.strokeStyle = col.rgba(0.55 + 0.3 * (1 - k));
      ctx.lineWidth = 1;
      ctx.lineCap = 'butt';
      ctx.stroke();
      ctx.setLineDash(NO_DASH);
      ctx.lineCap = 'round';
    }
  }

  private drawCaption(ctx: CanvasRenderingContext2D, cx: number, y: number, state: CrosshairState, label: TargetLabel | null): void {
    if (state === 'idle') return;
    const name = label ? label.name : null;
    const alive = label ? label.alive : true;
    const prot = label ? label.protected : false;
    if (
      this.captionGen !== this.text.generation ||
      this.captionState !== state ||
      this.captionName !== name ||
      this.captionAlive !== alive ||
      this.captionProtected !== prot
    ) {
      const text = crosshairCaption(state, label);
      this.captionStyle.fill = state === 'enemy' ? TEXT_2 : CROSSHAIR_COLORS[state];
      this.caption = text ? this.text.get(`x|${state}|${text}`, text, this.captionStyle) : null;
      this.captionState = state;
      this.captionName = name;
      this.captionAlive = alive;
      this.captionProtected = prot;
      this.captionGen = this.text.generation;
    }
    const sp = this.caption;
    if (!sp) return;
    const w = sp.w + 8;
    const h = 18;
    ctx.beginPath();
    roundRectPath(ctx, cx - w / 2, y - h / 2, w, h, 6);
    ctx.fillStyle = PANEL_BG;
    ctx.fill();
    ctx.strokeStyle = PANEL_LINE;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.drawImage(sp.canvas, cx - sp.w / 2, y - sp.h / 2, sp.w, sp.h);
  }
}
