// Full-screen effects (Graphite, #57): a subtle damage vignette tinted towards the attacker, screen shake,
// low-health heartbeat edges, spawn-protection / bonus-shield edges, the death overlay ("ELIMINATED"), the respawn
// fade and the scope overlay. All matte (normal blending), no glow.

import type { HudRenderState, Vec2 } from '../types';
import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry, ColorTable } from './color';
import { clamp, clamp01, easeOutCubic, easeOutQuad, heartbeatPulse, lerp, wobble } from './easing';
import { ACCENT, DANGER, TEXT } from './palette';
import { ShieldFrame } from './shield';
import type { SpriteCache } from './sprites';
import type { TextCache, TextSprite, TextStyle } from './text';
import { makeStyle } from './text';

const DAMAGE_MS = 750;
const FLASH_MS = 260;
const RESPAWN_MS = 520;
const DEATH_FADE_MS = 380;
const SCOPE_IN_MS = 150;

/** Edge flash after the bonus shield absorbed a hit (ms). */
const SHIELD_FLASH_MS = 320;

/** Damage vignette intensity for a hit of `amount` HP (bigger hits = stronger). */
export function damageIntensity(amount: number): number {
  return clamp(0.35 + (Number.isFinite(amount) ? amount : 0) / 60, 0.35, 1);
}

/** Shake amplitude (CSS px) for a hit of `amount` HP. */
export function shakeAmplitude(amount: number): number {
  return clamp(4 + (Number.isFinite(amount) ? amount : 0) * 0.22, 4, 16);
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
  private readonly red: ColorEntry;
  private readonly cyan: ColorEntry;
  private readonly shieldFrame: ShieldFrame;
  /** Bonus shield absorbed a hit (ADR-0034): soft edge flash in the shield tone instead of the coral one. */
  private shieldT0 = -Infinity;
  private readonly black: ColorEntry;
  private title: TextSprite | null = null;
  private titleGen = -1;
  private zoomSprite: TextSprite | null = null;
  private zoomValue = 0;
  private zoomGen = -1;
  private readonly titleStyle: TextStyle = makeStyle({ size: 32, weight: 600, family: 'display', letterSpacing: 4, fill: TEXT, stroke: null, strokeWidth: 0 });
  private readonly zoomStyle: TextStyle = makeStyle({ size: 11, weight: 600, letterSpacing: 1, strokeWidth: 1.5 });

  constructor(
    private readonly create: CanvasFactory,
    private readonly colors: ColorTable,
    private readonly sprites: SpriteCache,
    private readonly text: TextCache,
  ) {
    this.red = colors.get(DANGER);
    this.cyan = colors.get(ACCENT);
    this.shieldFrame = new ShieldFrame(create);
    this.black = colors.get('#000000');
    this.attacker = this.red;
  }

  resize(w: number, h: number, dpr: number): void {
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.scopeSprite = null;
    this.title = null;
    if (w > 0 && h > 0) this.shieldFrame.prepare(w, h, dpr);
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
  }

  /** The local player's bonus shield absorbed a hit: a soft edge flash in the shield tone and a light shake. */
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
    ctx.fillStyle = 'rgba(13,15,17,0.92)';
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
    ctx.strokeStyle = accent.rgba(0.7);
    ctx.lineWidth = 1;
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
    g.fillStyle = 'rgba(13,15,17,0.92)';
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
        g.strokeStyle = 'rgba(12,14,16,0.5)';
        g.lineWidth = 2.6;
      } else {
        g.strokeStyle = 'rgba(241,243,244,0.85)';
        g.lineWidth = 1;
      }
      g.stroke();
    }
    // Thick posts entering from the rim (classic sniper reticle).
    g.fillStyle = 'rgba(13,15,17,0.85)';
    const pw = 4;
    g.fillRect(m - R, m - pw / 2, R * 0.16, pw);
    g.fillRect(m + R * 0.84, m - pw / 2, R * 0.16, pw);
    g.fillRect(m - pw / 2, m + R * 0.84, pw, R * 0.16);
    this.scopeSprite = c;
    return c;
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
    // Low health: heartbeat-pulsing coral edges.
    if (hud.lowHealth > 0.01 && !hud.dead) {
      const period = lerp(1.05, 0.62, clamp01(hud.lowHealth));
      ctx.globalAlpha = clamp01(hud.lowHealth) * (0.1 + 0.32 * heartbeatPulse(t, period));
      ctx.drawImage(this.sprites.vignette(this.red), 0, 0, w, h);
    }
    // Spawn protection or bonus shield up: hex plates along the edges and corners, without tinting the picture. They
    // fade a little with the bonus shield's time and flash on an absorbed hit.
    const shield = hud.shield ?? 0;
    const sAge = now - this.shieldT0;
    if ((shield > 0 || hud.protected || (sAge >= 0 && sAge < SHIELD_FLASH_MS)) && !hud.dead) {
      const flash = sAge >= 0 && sAge < SHIELD_FLASH_MS ? 0.4 * (1 - sAge / SHIELD_FLASH_MS) : 0;
      const rest = hud.protected ? 0.6 : shield > 0 ? 0.42 + 0.18 * clamp01(shield) : 0;
      const breathe = hud.reducedMotion === true || rest === 0 ? 0 : 0.04 * Math.sin(t * 2.5);
      this.shieldFrame.draw(ctx, w, h, this.dpr, rest + breathe + flash);
    }
    // Damage: coral vignette, then a short edge tint in the attacker's (muted) colour.
    const dAge = now - this.damageT0;
    if (dAge >= 0 && dAge < DAMAGE_MS) {
      const k = dAge / DAMAGE_MS;
      ctx.globalAlpha = this.damageK * (1 - easeOutQuad(k)) * 0.6;
      ctx.drawImage(this.sprites.vignette(this.red), 0, 0, w, h);
      if (dAge < FLASH_MS) {
        ctx.globalAlpha = 0.32 * (1 - dAge / FLASH_MS);
        ctx.drawImage(this.sprites.vignette(this.attacker), 0, 0, w, h);
      }
    }
    ctx.globalAlpha = 1;

    // Death overlay.
    if (hud.dead) this.drawDeath(ctx, now, w, h);

    // Respawn: a soft fade from light plus one thin teal ring opening out.
    const rAge = now - this.respawnT0;
    if (rAge >= 0 && rAge < RESPAWN_MS) {
      const k = rAge / RESPAWN_MS;
      ctx.globalAlpha = 0.3 * (1 - k) * (1 - k);
      ctx.fillStyle = TEXT;
      ctx.fillRect(0, 0, w, h);
      const r = Math.max(w, h) * (0.08 + 0.6 * easeOutCubic(k));
      ctx.globalAlpha = 0.7 * (1 - k);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.strokeStyle = this.cyan.css;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  private drawDeath(ctx: CanvasRenderingContext2D, now: number, w: number, h: number): void {
    const since = now - Math.max(this.deadSince, this.deathT0 > -Infinity ? this.deathT0 : this.deadSince);
    const fade = clamp01(since / DEATH_FADE_MS);
    // Grey-out: graphite tint + dark edges.
    ctx.globalAlpha = 0.62 * fade;
    ctx.fillStyle = '#0D0F11';
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 0.8 * fade;
    ctx.drawImage(this.sprites.vignette(this.black), 0, 0, w, h);

    // Title.
    // Also bounded by the height: on a short landscape phone (568×320) a width-only size ran the title under the
    // kill feed on the right. Rebuilt when the size changes (e.g. after a rotation).
    const titleSize = Math.round(clamp(Math.min(w * 0.06, h * 0.09), 22, 40));
    if (!this.title || this.titleGen !== this.text.generation || this.titleStyle.size !== titleSize) {
      this.titleStyle.size = titleSize;
      this.titleStyle.letterSpacing = titleSize * 0.14;
      this.title = this.text.get(`death|${titleSize}`, 'ELIMINATED', this.titleStyle);
      this.titleGen = this.text.generation;
    }
    const sp = this.title;
    const cx = w / 2;
    // At least 130 px down: on a 320 px tall landscape phone the reconnect banner (top ≈ 70–104 px) sits above it.
    const rise = 6 * (1 - easeOutCubic(fade));
    const cy = Math.max(h * 0.36, 130) + rise;
    ctx.globalAlpha = fade;
    ctx.drawImage(sp.canvas, cx - sp.w / 2, cy - sp.h / 2, sp.w, sp.h);
    // Hairline underline opening out from the centre.
    const lineK = easeOutCubic(clamp01(since / 500));
    const lw = sp.w * 0.5 * lineK;
    ctx.fillStyle = this.red.rgba(0.9);
    ctx.fillRect(cx - lw / 2, cy + sp.h * 0.5 + 2, lw, 1);
    ctx.globalAlpha = 1;
  }
}
