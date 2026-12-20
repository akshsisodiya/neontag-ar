// Centre crosshair with state colours ("LOCKED · NAME" on enemies), fire spread, hit markers and
// a reload progress ring.

import type { AnyWeaponId } from '../../../shared/constants';
import type { CrosshairState, TargetLabel } from '../types';
import type { ColorEntry, ColorTable } from './color';
import type { Spring } from './easing';
import { clamp01, easeOutBack, springStep } from './easing';
import type { TextCache, TextSprite, TextStyle } from './text';
import { makeStyle } from './text';

export const CROSSHAIR_COLORS: Record<CrosshairState, string> = {
  idle: '#FFFFFF',
  enemy: '#FF3B5C',
  ally: '#3DFF8B',
  unknown: '#AAB3C5',
  blocked: '#4DA6FF',
  /** The local player's bonus target (ADR-0034): bonus gold. */
  bonus: '#FFC94D',
};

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
    case 'bonus':
      return '◆ BONUS';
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
  private readonly gold: ColorEntry;
  private readonly pearl: ColorEntry;
  private readonly black: ColorEntry;
  private readonly captionStyle: TextStyle = makeStyle({ size: 11, weight: 800, letterSpacing: 1.6, strokeWidth: 3 });

  constructor(
    colors: ColorTable,
    private readonly text: TextCache,
  ) {
    this.entries = {
      idle: colors.get(CROSSHAIR_COLORS.idle),
      enemy: colors.get(CROSSHAIR_COLORS.enemy),
      ally: colors.get(CROSSHAIR_COLORS.ally),
      unknown: colors.get(CROSSHAIR_COLORS.unknown),
      blocked: colors.get(CROSSHAIR_COLORS.blocked),
      bonus: colors.get(CROSSHAIR_COLORS.bonus),
    };
    this.gold = colors.get('#FFD23F');
    this.pearl = colors.get('#CFE8FF');
    this.black = colors.get('#000000');
  }

  fire(weapon: AnyWeaponId): void {
    this.spread.v += (SPREAD_KICK[weapon] ?? 9) * 22;
  }

  /** Hit marker; `absorbed` = a bonus shield took all of it (a hollow pearl diamond instead of the X, ADR-0034). */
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
      if (state === 'enemy') this.lockT0 = now;
      this.lastState = state;
    }
    const sinceBlock = now - this.blockT0;
    const blockedFlash = sinceBlock >= 0 && sinceBlock < 300;
    const effState: CrosshairState = blockedFlash ? 'blocked' : state;
    const col = this.entries[effState];
    const a = clamp01(dim);
    if (a <= 0.01) return;
    ctx.globalAlpha = a;

    const spread = Math.max(0, this.spread.x);
    const gap = 6 + spread;
    const len = 8;
    ctx.lineCap = 'round';
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      ctx.moveTo(cx - gap - len, cy);
      ctx.lineTo(cx - gap, cy);
      ctx.moveTo(cx + gap, cy);
      ctx.lineTo(cx + gap + len, cy);
      ctx.moveTo(cx, cy - gap - len);
      ctx.lineTo(cx, cy - gap);
      ctx.moveTo(cx, cy + gap);
      ctx.lineTo(cx, cy + gap + len);
      if (pass === 0) {
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = 4.2;
      } else {
        ctx.strokeStyle = col.rgba(1);
        ctx.lineWidth = 2;
      }
      ctx.stroke();
    }
    // Centre dot.
    ctx.beginPath();
    ctx.arc(cx, cy, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fillStyle = col.rgba(1);
    ctx.fill();

    // Lock-on diamond when on an enemy: snaps in, then slowly rotates.
    if (effState === 'enemy') {
      const since = now - this.lockT0;
      const k = clamp01(since / 160);
      const r = 26 - 9 * easeOutBack(k) + spread * 0.6;
      const rot = Math.PI / 4 + (1 - k) * 0.8;
      this.drawLockDiamond(ctx, cx, cy, r, rot, col, 0.5 + 0.5 * k);
    }

    // Reload progress ring.
    if (reload !== null) {
      const p = clamp01(reload);
      ctx.beginPath();
      ctx.arc(cx, cy, 22, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 22, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
      ctx.strokeStyle = accent.rgba(1);
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Hit marker.
    const hitMs = this.hitKill ? KILL_MS : HIT_MS;
    const hitAge = now - this.hitT0;
    if (hitAge >= 0 && hitAge < hitMs && this.hitAbsorbed) {
      // Fully absorbed by a bonus shield: a hollow diamond.
      const k = hitAge / hitMs;
      const alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      const r = 11 * (1 + 0.3 * Math.max(0, 1 - hitAge / 90));
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        ctx.moveTo(cx, cy - r);
        ctx.lineTo(cx + r, cy);
        ctx.lineTo(cx, cy + r);
        ctx.lineTo(cx - r, cy);
        ctx.closePath();
        ctx.strokeStyle = pass === 0 ? this.black.rgba(0.55 * alpha) : this.pearl.rgba(alpha);
        ctx.lineWidth = pass === 0 ? 4 : 2;
        ctx.stroke();
      }
    } else if (hitAge >= 0 && hitAge < hitMs) {
      const k = hitAge / hitMs;
      const pop = 1 + 0.35 * Math.max(0, 1 - hitAge / 90);
      const r1 = (this.hitKill ? 9 : 7) * pop;
      const r2 = (this.hitKill ? 22 : 15) * pop;
      const color = this.hitKill ? this.entries.enemy : this.hitHead ? this.gold : this.entries.idle;
      const alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
      const d = Math.SQRT1_2;
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        ctx.moveTo(cx - r1 * d, cy - r1 * d);
        ctx.lineTo(cx - r2 * d, cy - r2 * d);
        ctx.moveTo(cx + r1 * d, cy - r1 * d);
        ctx.lineTo(cx + r2 * d, cy - r2 * d);
        ctx.moveTo(cx - r1 * d, cy + r1 * d);
        ctx.lineTo(cx - r2 * d, cy + r2 * d);
        ctx.moveTo(cx + r1 * d, cy + r1 * d);
        ctx.lineTo(cx + r2 * d, cy + r2 * d);
        if (pass === 0) {
          ctx.strokeStyle = this.black.rgba(0.6 * alpha);
          ctx.lineWidth = this.hitKill ? 6 : 4.5;
        } else {
          ctx.strokeStyle = color.rgba(alpha);
          ctx.lineWidth = this.hitKill ? 3.4 : 2.4;
        }
        ctx.stroke();
      }
    }

    // Caption ("LOCKED · BOB").
    this.drawCaption(ctx, cx, cy + 34, effState, label, col);
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  private drawLockDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, rot: number, col: ColorEntry, alpha: number): void {
    const arm = 0.42;
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = rot + (k * Math.PI) / 2;
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        // Short chevron at each corner of the diamond.
        const a1 = a + Math.PI * 0.75;
        const a2 = a - Math.PI * 0.75;
        ctx.moveTo(px + Math.cos(a1) * r * arm, py + Math.sin(a1) * r * arm);
        ctx.lineTo(px, py);
        ctx.lineTo(px + Math.cos(a2) * r * arm, py + Math.sin(a2) * r * arm);
      }
      if (pass === 0) {
        ctx.strokeStyle = 'rgba(0,0,0,0.5)';
        ctx.lineWidth = 4;
      } else {
        ctx.strokeStyle = col.rgba(alpha);
        ctx.lineWidth = 1.8;
      }
      ctx.stroke();
    }
  }

  private drawCaption(ctx: CanvasRenderingContext2D, cx: number, y: number, state: CrosshairState, label: TargetLabel | null, col: ColorEntry): void {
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
      this.captionStyle.fill = CROSSHAIR_COLORS[state];
      this.caption = text ? this.text.get(`x|${state}|${text}`, text, this.captionStyle) : null;
      this.captionState = state;
      this.captionName = name;
      this.captionAlive = alive;
      this.captionProtected = prot;
      this.captionGen = this.text.generation;
    }
    const sp = this.caption;
    if (!sp) return;
    // Dark backplate for readability on bright scenes.
    const w = sp.w + 6;
    const h = sp.h - 4;
    ctx.fillStyle = 'rgba(4,8,16,0.55)';
    ctx.beginPath();
    ctx.moveTo(cx - w / 2 + 5, y - h / 2);
    ctx.lineTo(cx + w / 2 - 5, y - h / 2);
    ctx.lineTo(cx + w / 2, y);
    ctx.lineTo(cx + w / 2 - 5, y + h / 2);
    ctx.lineTo(cx - w / 2 + 5, y + h / 2);
    ctx.lineTo(cx - w / 2, y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = col.rgba(0.55);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.drawImage(sp.canvas, cx - sp.w / 2, y - sp.h / 2, sp.w, sp.h);
  }
}
