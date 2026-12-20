// Full-screen effects: damage vignette + crack flash, screen shake, low-health heartbeat edges,
// spawn-protection glow, death overlay ("ELIMINATED"), respawn flash and the scope overlay.

import type { HudRenderState, Vec2 } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { clamp, clamp01, easeOutCubic, easeOutQuad, heartbeatPulse, lerp, wobble } from './easing';
import type { Rng } from './rng';
import type { SpriteCache } from './sprites';
import type { TextCache, TextSprite, TextStyle } from './text';
import { makeStyle } from './text';

const DAMAGE_MS = 750;
const FLASH_MS = 260;
const CRACK_MS = 420;
const RESPAWN_MS = 520;
const DEATH_FADE_MS = 380;
const GLITCH_MS = 520;
const SCOPE_IN_MS = 150;
const MAX_CRACKS = 3;
const CRACK_POINTS = 7;

/** Pearl edge flash after the bonus shield absorbed a hit (ms). */
const SHIELD_FLASH_MS = 320;

/** Damage vignette intensity for a hit of `amount` HP (bigger hits = stronger). */
export function damageIntensity(amount: number): number {
  return clamp(0.35 + (Number.isFinite(amount) ? amount : 0) / 60, 0.35, 1);
}

/** Shake amplitude (CSS px) for a hit of `amount` HP. */
export function shakeAmplitude(amount: number): number {
  return clamp(4 + (Number.isFinite(amount) ? amount : 0) * 0.22, 4, 16);
}

interface Crack {
  pts: Float32Array; // x,y pairs in CSS px
  n: number;
}

export class ScreenFx {
  private w = 0;
  private h = 0;
  private dpr = 1;
  private damageT0 = -Infinity;
  private damageK = 0;
  private attacker: ColorEntry;
  private shakeT0 = -Infinity;
  private shakeAmp = 0;
  private shakeMs = 250;
  private deathT0 = -Infinity;
  private deadSince = -Infinity;
  private wasDead = false;
  private respawnT0 = -Infinity;
  private scopeT0 = -Infinity;
  private wasScoped = false;
  private scopeSprite: HTMLCanvasElement | null = null;
  private scopeR = 0;
  private scanPattern: CanvasPattern | null = null;
  private readonly cracks: Crack[] = [];
  private crackCount = 0;
  private readonly red: ColorEntry;
  private readonly cyan: ColorEntry;
  private readonly pearl: ColorEntry;
  /** Bonus shield absorbed a hit (ADR-0034): soft pearl edge flash instead of the red one. */
  private shieldT0 = -Infinity;
  private readonly white: ColorEntry;
  private readonly black: ColorEntry;
  private title: TextSprite | null = null;
  private titleGen = -1;
  private zoomSprite: TextSprite | null = null;
  private zoomValue = 0;
  private zoomGen = -1;
  private readonly titleStyle: TextStyle = makeStyle({
    size: 44,
    weight: 900,
    letterSpacing: 6,
    fill: '#FFE9ED',
    stroke: 'rgba(40,0,8,0.85)',
    strokeWidth: 3,
    glow: '#FF3B5C',
    glowBlur: 14,
  });
  private readonly zoomStyle: TextStyle = makeStyle({ size: 13, weight: 800, letterSpacing: 1.5, strokeWidth: 3 });

  constructor(
    private readonly create: CanvasFactory,
    private readonly colors: ColorTable,
    private readonly sprites: SpriteCache,
    private readonly text: TextCache,
    private readonly rng: Rng,
  ) {
    this.red = colors.get('#FF2D4A');
    this.cyan = colors.get('#00E5FF');
    this.pearl = colors.get('#CFE8FF');
    this.white = colors.get('#FFFFFF');
    this.black = colors.get('#000000');
    this.attacker = this.red;
    for (let i = 0; i < MAX_CRACKS; i++) this.cracks.push({ pts: new Float32Array(CRACK_POINTS * 2), n: 0 });
  }

  resize(w: number, h: number, dpr: number): void {
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.scopeSprite = null;
    this.title = null;
  }

  damage(amount: number, attackerColor: string, now: number): void {
    const k = damageIntensity(amount);
    // Stack with an ongoing vignette instead of restarting from a weaker value.
    const age = now - this.damageT0;
    const current = age >= 0 && age < DAMAGE_MS ? this.damageK * (1 - easeOutQuad(age / DAMAGE_MS)) : 0;
    this.damageK = Math.min(1, Math.max(k, current + k * 0.5));
    this.damageT0 = now;
    this.attacker = this.colors.get(attackerColor);
    this.shake(shakeAmplitude(amount), 250, now);
    this.makeCracks(amount);
  }

  /** The local player's bonus shield absorbed a hit: a soft pearl edge flash, a light shake, no cracks. */
  shieldHit(amount: number, now: number): void {
    this.shieldT0 = now;
    this.shake(Math.min(3, shakeAmplitude(amount) * 0.4), 160, now);
  }

  shake(amp: number, ms: number, now: number): void {
    const age = now - this.shakeT0;
    const remaining = age >= 0 && age < this.shakeMs ? this.shakeAmp * (1 - age / this.shakeMs) : 0;
    this.shakeAmp = Math.max(amp, remaining);
    this.shakeMs = ms;
    this.shakeT0 = now;
  }

  death(now: number): void {
    this.deathT0 = now;
  }

  respawn(now: number): void {
    this.respawnT0 = now;
    this.deathT0 = -Infinity;
  }

  clear(): void {
    this.damageT0 = -Infinity;
    this.shakeT0 = -Infinity;
    this.deathT0 = -Infinity;
    this.respawnT0 = -Infinity;
    this.shieldT0 = -Infinity;
    this.crackCount = 0;
  }

  /** Current shake offset in CSS px. */
  shakeOffset(now: number, out: Vec2): Vec2 {
    const age = now - this.shakeT0;
    if (!(age >= 0 && age < this.shakeMs)) {
      out.x = 0;
      out.y = 0;
      return out;
    }
    const k = 1 - age / this.shakeMs;
    const a = this.shakeAmp * k * k;
    out.x = a * wobble(age * 0.09, 1.7);
    out.y = a * wobble(age * 0.09, 4.3);
    return out;
  }

  private makeCracks(amount: number): void {
    // Jagged "visor crack" lines entering from random screen edges.
    const n = amount >= 30 ? 3 : amount >= 15 ? 2 : 1;
    this.crackCount = n;
    for (let c = 0; c < n; c++) {
      const crack = this.cracks[c];
      const edge = this.rng.int(4);
      let x = edge === 0 ? 0 : edge === 1 ? this.w : this.rng.range(0.1, 0.9) * this.w;
      let y = edge === 2 ? 0 : edge === 3 ? this.h : this.rng.range(0.1, 0.9) * this.h;
      const tx = this.w * this.rng.range(0.3, 0.7);
      const ty = this.h * this.rng.range(0.3, 0.7);
      const len = Math.min(this.w, this.h) * this.rng.range(0.16, 0.3);
      const dir = Math.atan2(ty - y, tx - x);
      crack.n = CRACK_POINTS;
      for (let i = 0; i < CRACK_POINTS; i++) {
        crack.pts[i * 2] = x;
        crack.pts[i * 2 + 1] = y;
        const step = len / (CRACK_POINTS - 1);
        const a = dir + this.rng.range(-0.7, 0.7);
        x += Math.cos(a) * step;
        y += Math.sin(a) * step;
      }
    }
  }

  /** Scope overlay (drawn instead of the weapon while zoomed). */
  drawScope(ctx: CanvasRenderingContext2D, zoom: number, accent: ColorEntry, now: number): void {
    const scoped = zoom > 1.001;
    if (scoped && !this.wasScoped) this.scopeT0 = now;
    this.wasScoped = scoped;
    if (!scoped) return;
    const sprite = this.getScopeSprite();
    const R = this.scopeR;
    const k = clamp01((now - this.scopeT0) / SCOPE_IN_MS);
    const scale = lerp(1.25, 1, easeOutCubic(k));
    const cx = this.w / 2;
    const cy = this.h / 2;
    const half = (sprite.width / this.dpr / 2) * scale;
    ctx.globalAlpha = k;
    ctx.drawImage(sprite, cx - half, cy - half, half * 2, half * 2);
    // Cover everything outside the sprite square.
    ctx.fillStyle = 'rgba(0,0,0,0.9)';
    const l = cx - half;
    const r = cx + half;
    const t = cy - half;
    const b = cy + half;
    if (t > 0) ctx.fillRect(-20, -20, this.w + 40, t + 20);
    if (b < this.h) ctx.fillRect(-20, b, this.w + 40, this.h - b + 20);
    if (l > 0) ctx.fillRect(-20, t, l + 20, b - t);
    if (r < this.w) ctx.fillRect(r, t, this.w - r + 20, b - t);
    // Accent rim.
    ctx.beginPath();
    ctx.arc(cx, cy, R * scale, 0, Math.PI * 2);
    ctx.strokeStyle = accent.rgba(0.8);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Zoom readout.
    if (this.zoomGen !== this.text.generation || this.zoomValue !== zoom || !this.zoomSprite) {
      const label = `×${(Math.round(zoom * 10) / 10).toFixed(1)}`;
      this.zoomStyle.fill = accent.css;
      this.zoomSprite = this.text.get(`z|${label}|${accent.css}`, label, this.zoomStyle);
      this.zoomValue = zoom;
      this.zoomGen = this.text.generation;
    }
    const zs = this.zoomSprite;
    ctx.drawImage(zs.canvas, cx + R * 0.52 - zs.w / 2, cy + R * 0.52 - zs.h / 2, zs.w, zs.h);
    ctx.globalAlpha = 1;
  }

  private getScopeSprite(): HTMLCanvasElement {
    if (this.scopeSprite) return this.scopeSprite;
    const R = Math.round(0.46 * Math.min(this.w, this.h));
    this.scopeR = R;
    const size = R * 2 + 8;
    const dpr = this.dpr;
    const c = this.create(size * dpr, size * dpr);
    const g = get2d(c);
    g.scale(dpr, dpr);
    const m = size / 2;
    // Dark outside the lens, soft inner vignette towards the rim.
    g.fillStyle = 'rgba(0,0,0,0.9)';
    g.fillRect(0, 0, size, size);
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.arc(m, m, R, 0, Math.PI * 2);
    g.fill();
    g.globalCompositeOperation = 'source-over';
    const vg = g.createRadialGradient(m, m, R * 0.55, m, m, R);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.75, 'rgba(0,0,0,0.18)');
    vg.addColorStop(1, 'rgba(0,0,0,0.75)');
    g.fillStyle = vg;
    g.beginPath();
    g.arc(m, m, R, 0, Math.PI * 2);
    g.fill();
    // Reticle: fine lines + mil ticks (white with dark outline for any background).
    const gap = R * 0.13;
    for (let pass = 0; pass < 2; pass++) {
      g.beginPath();
      g.moveTo(m - R, m);
      g.lineTo(m - gap, m);
      g.moveTo(m + gap, m);
      g.lineTo(m + R, m);
      g.moveTo(m, m - R);
      g.lineTo(m, m - gap);
      g.moveTo(m, m + gap);
      g.lineTo(m, m + R);
      for (let i = 1; i <= 8; i++) {
        const d = gap + ((R * 0.82 - gap) * i) / 8;
        const tl = i % 2 === 0 ? 6 : 3.5;
        g.moveTo(m - d, m - tl);
        g.lineTo(m - d, m + tl);
        g.moveTo(m + d, m - tl);
        g.lineTo(m + d, m + tl);
        g.moveTo(m - tl, m + d);
        g.lineTo(m + tl, m + d);
        if (i <= 4) {
          g.moveTo(m - tl, m - d);
          g.lineTo(m + tl, m - d);
        }
      }
      if (pass === 0) {
        g.strokeStyle = 'rgba(0,0,0,0.6)';
        g.lineWidth = 3;
      } else {
        g.strokeStyle = 'rgba(255,255,255,0.85)';
        g.lineWidth = 1.1;
      }
      g.stroke();
    }
    // Thick posts entering from the rim (classic sniper reticle).
    g.fillStyle = 'rgba(0,0,0,0.85)';
    const pw = 5;
    g.fillRect(m - R, m - pw / 2, R * 0.16, pw);
    g.fillRect(m + R * 0.84, m - pw / 2, R * 0.16, pw);
    g.fillRect(m - pw / 2, m + R * 0.84, pw, R * 0.16);
    this.scopeSprite = c;
    return c;
  }

  private getScanPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
    if (this.scanPattern) return this.scanPattern;
    const tile = this.create(4, 4);
    const g = get2d(tile);
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fillRect(0, 0, 4, 2);
    this.scanPattern = ctx.createPattern(tile, 'repeat');
    return this.scanPattern;
  }

  /** Draws all full-screen effects (no shake). */
  draw(ctx: CanvasRenderingContext2D, hud: HudRenderState, now: number): void {
    const w = this.w;
    const h = this.h;
    const t = now / 1000;
    // Track the dead state for the overlay fade.
    if (hud.dead && !this.wasDead) this.deadSince = now;
    this.wasDead = hud.dead;

    ctx.globalCompositeOperation = 'source-over';
    // Low health: heartbeat-pulsing red edges.
    if (hud.lowHealth > 0.01 && !hud.dead) {
      const period = lerp(1.05, 0.62, clamp01(hud.lowHealth));
      const a = clamp01(hud.lowHealth) * (0.16 + 0.5 * heartbeatPulse(t, period));
      ctx.globalAlpha = a;
      ctx.drawImage(this.sprites.vignette(this.red), 0, 0, w, h);
    }
    // Spawn protection: cyan edge glow.
    if (hud.protected && !hud.dead) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.32 + 0.12 * Math.sin(t * 5.5);
      ctx.drawImage(this.sprites.vignette(this.cyan), 0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    // Bonus shield up: a pearl hairline at the edges (fades out with the shield's time); flash on an absorbed hit.
    const shield = hud.shield ?? 0;
    const sAge = now - this.shieldT0;
    if ((shield > 0 || (sAge >= 0 && sAge < SHIELD_FLASH_MS)) && !hud.dead) {
      ctx.globalCompositeOperation = 'lighter';
      const flash = sAge >= 0 && sAge < SHIELD_FLASH_MS ? 0.5 * (1 - sAge / SHIELD_FLASH_MS) : 0;
      ctx.globalAlpha = clamp01(0.1 + 0.1 * clamp01(shield) + flash);
      ctx.drawImage(this.sprites.vignette(this.pearl), 0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
    }
    // Damage: red vignette + attacker-coloured edge flash + crack lines.
    const dAge = now - this.damageT0;
    if (dAge >= 0 && dAge < DAMAGE_MS) {
      const k = dAge / DAMAGE_MS;
      ctx.globalAlpha = this.damageK * (1 - easeOutQuad(k)) * 0.95;
      ctx.drawImage(this.sprites.vignette(this.red), 0, 0, w, h);
      if (dAge < FLASH_MS) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.55 * (1 - dAge / FLASH_MS);
        ctx.drawImage(this.sprites.vignette(this.attacker), 0, 0, w, h);
        ctx.globalCompositeOperation = 'source-over';
      }
      if (dAge < CRACK_MS) this.drawCracks(ctx, 1 - dAge / CRACK_MS);
    }
    ctx.globalAlpha = 1;

    // Death overlay.
    if (hud.dead) this.drawDeath(ctx, now, w, h);

    // Respawn flash.
    const rAge = now - this.respawnT0;
    if (rAge >= 0 && rAge < RESPAWN_MS) {
      const k = rAge / RESPAWN_MS;
      ctx.globalAlpha = 0.85 * (1 - k) * (1 - k);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'lighter';
      const r = Math.max(w, h) * (0.1 + 0.9 * easeOutCubic(k));
      ctx.globalAlpha = 0.9 * (1 - k);
      ctx.drawImage(this.sprites.ring(this.cyan), w / 2 - r, h / 2 - r, r * 2, r * 2);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
  }

  private drawCracks(ctx: CanvasRenderingContext2D, alpha: number): void {
    ctx.lineJoin = 'miter';
    for (let pass = 0; pass < 2; pass++) {
      ctx.beginPath();
      for (let c = 0; c < this.crackCount; c++) {
        const cr = this.cracks[c];
        for (let i = 0; i < cr.n; i++) {
          const x = cr.pts[i * 2];
          const y = cr.pts[i * 2 + 1];
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      if (pass === 0) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = this.attacker.rgba(0.5 * alpha);
        ctx.lineWidth = 5;
      } else {
        ctx.strokeStyle = this.white.rgba(0.85 * alpha);
        ctx.lineWidth = 1.4;
      }
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawDeath(ctx: CanvasRenderingContext2D, now: number, w: number, h: number): void {
    const since = now - Math.max(this.deadSince, this.deathT0 > -Infinity ? this.deathT0 : this.deadSince);
    const fade = clamp01(since / DEATH_FADE_MS);
    // Grey-out: dark desaturating tint + scanlines.
    ctx.globalAlpha = 0.62 * fade;
    ctx.fillStyle = '#15171D';
    ctx.fillRect(0, 0, w, h);
    const pat = this.getScanPattern(ctx);
    if (pat) {
      ctx.globalAlpha = 0.35 * fade;
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.globalAlpha = fade;
    ctx.drawImage(this.sprites.vignette(this.black), 0, 0, w, h);

    // Title.
    // Also bounded by the height: on a short landscape phone (568×320) a width-only size ran the title under the
    // kill feed on the right. Rebuilt when the size changes (e.g. after a rotation).
    const titleSize = Math.round(clamp(Math.min(w * 0.1, h * 0.12), 28, 60));
    if (!this.title || this.titleGen !== this.text.generation || this.titleStyle.size !== titleSize) {
      this.titleStyle.size = titleSize;
      this.titleStyle.letterSpacing = this.titleStyle.size * 0.14;
      this.title = this.text.get(`death|${this.titleStyle.size}`, 'ELIMINATED', this.titleStyle);
      this.titleGen = this.text.generation;
    }
    const sp = this.title;
    const cx = w / 2;
    // At least 130 px down: on a 320 px tall landscape phone the reconnect banner (top ≈ 70–104 px) sits above it.
    const cy = Math.max(h * 0.36, 130);
    const x0 = cx - sp.w / 2;
    const y0 = cy - sp.h / 2;
    const glitch = since < GLITCH_MS ? 1 - since / GLITCH_MS : 0;
    ctx.globalAlpha = fade;
    if (glitch > 0) {
      // Glitch-in: horizontal slices jitter + chromatic split.
      const slices = 6;
      const sh = sp.canvas.height / slices;
      const dh = sp.h / slices;
      for (let i = 0; i < slices; i++) {
        const off = wobble(now * 0.05 + i * 3.1, i) * 18 * glitch;
        ctx.drawImage(sp.canvas, 0, i * sh, sp.canvas.width, sh, x0 + off, y0 + i * dh, sp.w, dh);
      }
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.6 * glitch;
      ctx.drawImage(sp.canvas, x0 - 6 * glitch, y0, sp.w, sp.h);
      ctx.drawImage(sp.canvas, x0 + 6 * glitch, y0, sp.w, sp.h);
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.drawImage(sp.canvas, x0, y0, sp.w, sp.h);
    }
    // Underline sweeping out from the centre.
    const lineK = easeOutCubic(clamp01(since / 500));
    const lw = sp.w * 0.9 * lineK;
    ctx.globalAlpha = fade;
    ctx.fillStyle = this.red.rgba(0.9);
    ctx.fillRect(cx - lw / 2, cy + sp.h * 0.42, lw, 2);
    ctx.globalAlpha = 1;
  }
}
