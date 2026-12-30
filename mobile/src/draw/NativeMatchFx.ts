// The match graphics of the native app, first version: plain lines and panels (#79, ADR-0051). It gets the same calls as the web page's
// FxEngine and takes colours, captions and the health bar's behaviour from there. What has no simple version (gun, particles, screen
// shake, skeletons) is left out.
//
// MatchEngine calls render() inside the frame of a GameCanvas: attach() gives the pen, paint in between beginFrame() and endFrame().

import {
  CROSSHAIR_COLORS,
  HealthMeter,
  SPREAD_KICK,
  anchorToScreen,
  clamp,
  clamp01,
  confidenceAlpha,
  confidenceDots,
  crosshairCaption,
  declutterPlates,
  easeOutCubic,
  healthColorCss,
  healthTicks,
  heartbeatPulse,
  hitAmountText,
  palette,
  plateScale,
  springStep,
  weaponShortName,
  type AnyWeaponId,
  type BodyAnchor,
  type BodyShapes,
  type BonusVisual,
  type HitZone,
  type HudRenderState,
  type LocalHitInfo,
  type MatchPorts,
  type PlateBox,
  type RenderTarget,
  type ScreenPointer,
  type Spring,
  type TargetLabel,
  type Vec2,
} from '../logic';
import { Pen, type Label } from './pen';
import type { SkCanvas, SkiaModule } from './skia';

const { ACCENT, BAR_TRACK, DANGER, LEADER, OK, PANEL_BG, PANEL_LINE, TEXT, TEXT_2, TEXT_3, UNDERLAY, WARN } = palette;

/** More effects at once than this: the oldest one ends early. */
export const MAX_EFFECTS = 40;
const DARK = '#0D0F11';
const HIT_MS = 260;
const KILL_MS = 520;
const BLOCK_MS = 300;
const DAMAGE_MS = 750;
const SHIELD_FLASH_MS = 320;
const RESPAWN_MS = 520;
const DEATH_FADE_MS = 380;
/** The damage edge: bands from the screen's edge inwards. */
const EDGE_BANDS = 7;
const EDGE_BAND = 9;
/** Text of the bonus weapon beside a plate. */
const SPECIAL_SIZE = 9;
/** The corners around a person: distance, how much further out they start, and both with half a line. */
const BRACKET_PAD = 6;
const BRACKET_CLOSING = 12;
const BRACKET_REACH = BRACKET_PAD + BRACKET_CLOSING + 2;
const DEG = 180 / Math.PI;

type EffectKind = 'tracer' | 'ring' | 'flash' | 'text';

interface Effect {
  kind: EffectKind;
  t0: number;
  life: number;
  color: string;
  size: number;
  text: string;
  /** Stays on this person or drone while they are in view, at the last place after that. null: x / y are fixed. */
  trackId: number | null;
  u: number;
  v: number;
  /** At the first pair of hands instead of (u, v). */
  hands: boolean;
  x: number;
  y: number;
  /** x / y are known. An effect on somebody who is not in view yet or any more waits for them, unseen. */
  placed: boolean;
}

interface Plate {
  meter: HealthMeter;
  playerId: string;
  box: PlateBox;
  aimedSince: number;
  aimed: boolean;
  seen: number;
}

export class NativeMatchFx implements PortFx {
  private pen: Pen | null = null;
  private w = 1;
  private h = 1;
  private frames = 0;
  private last = 0;
  private leftHanded = false;
  private readonly bodies = new Map<number, BodyShapes>();
  private readonly plates = new Map<number, Plate>();
  private readonly boxes: PlateBox[] = [];
  private effects: Effect[] = [];
  private readonly ticks: number[] = [];
  private readonly spot: Vec2 = { x: 0, y: 0 };

  private readonly spread: Spring = { x: 0, v: 0 };
  private hit = { at: -Infinity, killed: false, head: false, absorbed: false };
  private blockedAt = -Infinity;
  private damageAt = -Infinity;
  private damageK = 0;
  private shieldAt = -Infinity;
  private deathAt = -Infinity;
  private respawnAt = -Infinity;

  constructor(private readonly now: () => number = () => performance.now()) {}

  // --- canvas ----------------------------------------------------------------------------------------------

  /** Draws with this library until the returned function is called. Until then, and after it, render() does nothing. */
  attach(skia: SkiaModule): () => void {
    this.pen?.dispose();
    const pen = new Pen(skia);
    this.pen = pen;
    return () => {
      pen.dispose();
      if (this.pen === pen) this.pen = null;
    };
  }

  beginFrame(canvas: SkCanvas): void {
    this.pen?.begin(canvas);
  }

  endFrame(): void {
    this.pen?.end();
  }

  /** Running effects (tests). */
  get active(): number {
    return this.effects.length;
  }

  // --- what happened ---------------------------------------------------------------------------------------

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
  }

  /** Nothing to prepare: there are no pictures. */
  prepare(): void {}
  /** The HUD state brings the progress of both. */
  reload(): void {}
  switchWeapon(): void {}

  fire(weapon: AnyWeaponId, aimPoint: Vec2, hit: LocalHitInfo | null, color: string): void {
    this.spread.v += SPREAD_KICK[weapon] * 22;
    this.add('tracer', color, { life: weapon === 'rail' || weapon === 'nova' ? 170 : 90, size: weapon === 'rail' || weapon === 'nova' ? 3 : 2, x: aimPoint.x, y: aimPoint.y, placed: true });
    if (hit) this.add('ring', color, { life: 260, size: 12, ...onBody(hit.trackId, hit.anchor) });
  }

  confirmHit(hit: LocalHitInfo | null, damage: number, killed: boolean, shielded = 0): void {
    this.hit = { at: this.now(), killed, head: hit?.zone === 'head', absorbed: shielded > 0 && !(damage > 0) && !killed };
    if (!hit) return;
    const color = killed ? DANGER : this.hit.absorbed ? ACCENT : this.hit.head ? WARN : TEXT;
    this.add('text', color, { life: 700, size: killed || this.hit.head ? 17 : 14, text: hitAmountText(damage, shielded), ...onBody(hit.trackId, hit.anchor) });
    if (killed) this.add('ring', DANGER, { life: 480, size: 46, ...onBody(hit.trackId, hit.anchor) });
  }

  blocked(trackId: number | null, anchor: BodyAnchor | null): void {
    this.blockedAt = this.now();
    if (trackId !== null) this.add('ring', ACCENT, { life: 320, size: 26, ...onBody(trackId, anchor) });
  }

  remoteFire(trackId: number, color: string): void {
    this.add('flash', color, { life: 130, size: 13, ...onBody(trackId, null), hands: true });
  }

  remoteImpact(trackId: number, anchor: BodyAnchor | null, _zone: HitZone, color: string, killed: boolean): void {
    this.add('ring', color, { life: killed ? 480 : 260, size: killed ? 46 : 14, ...onBody(trackId, anchor) });
  }

  shieldHit(trackId: number, anchor: BodyAnchor | null, _absorbed: number, broke: boolean): void {
    this.add('ring', ACCENT, { life: broke ? 480 : 320, size: broke ? 44 : 26, ...onBody(trackId, anchor) });
  }

  damageTaken(amount: number): void {
    const now = this.now();
    const left = clamp01(1 - (now - this.damageAt) / DAMAGE_MS) * this.damageK;
    const k = clamp(0.35 + amount / 60, 0.35, 1);
    this.damageK = Math.min(1, Math.max(k, left + k * 0.5));
    this.damageAt = now;
  }

  shieldTaken(): void {
    this.shieldAt = this.now();
  }

  bonusClaimed(x: number, y: number, size: number): void {
    this.add('ring', WARN, { life: 480, size: Math.max(30, size), x, y, placed: true });
  }

  death(): void {
    this.deathAt = this.now();
  }

  respawn(): void {
    this.respawnAt = this.now();
    this.deathAt = -Infinity;
  }

  clear(): void {
    this.effects = [];
    this.plates.clear();
    this.spread.x = this.spread.v = 0;
    this.hit.at = this.blockedAt = this.damageAt = this.shieldAt = this.deathAt = this.respawnAt = -Infinity;
  }

  private add(kind: EffectKind, color: string, part: Partial<Effect>): void {
    this.effects.push({ kind, color, t0: this.now(), life: 300, size: 12, text: '', trackId: null, u: 0, v: 0, hands: false, x: 0, y: 0, placed: false, ...part });
    if (this.effects.length > MAX_EFFECTS) this.effects.shift();
  }

  // --- one frame -------------------------------------------------------------------------------------------

  render(now: number, targets: RenderTarget[], hud: HudRenderState): void {
    this.frames++;
    springStep(this.spread, clamp((now - this.last) / 1000, 0, 0.1), 420, 30);
    this.last = now;
    this.leftHanded = hud.leftHanded === true;
    this.effects = this.effects.filter((e) => now - e.t0 < e.life);
    const pen = this.pen;
    if (!pen) return;
    const still = hud.reducedMotion === true;

    this.bodies.clear();
    for (const t of targets) this.bodies.set(t.trackId, t.body);
    for (const t of targets) if (t.drone) this.drawDrone(pen, t);
    if (hud.bonus?.active) this.drawBonus(pen, hud.bonus, now, still);
    for (const e of this.effects) if (e.kind !== 'tracer') this.drawEffect(pen, e, now, still);
    this.drawPlates(pen, targets, now, still);
    if (hud.pointers) for (const p of hud.pointers) if (p.active) drawPointer(pen, p);
    if (hud.zoom > 1.001) this.drawScope(pen, hud.zoom);
    for (const e of this.effects) if (e.kind === 'tracer') this.drawTracer(pen, e, now);
    this.drawScreen(pen, hud, now, still);
    if (!hud.dead) this.drawCrosshair(pen, hud, targets, now, still);
  }

  private drawEffect(pen: Pen, e: Effect, now: number, still: boolean): void {
    const body = e.trackId === null ? undefined : this.bodies.get(e.trackId);
    if (body) {
      if (e.hands && body.hands.length > 0) {
        e.x = body.hands[0].x;
        e.y = body.hands[0].y;
      } else {
        anchorToScreen(body, e.u, e.v, this.spot);
        e.x = this.spot.x;
        e.y = this.spot.y;
      }
      e.placed = true;
    }
    if (!e.placed) return;
    const k = clamp01((now - e.t0) / e.life);
    if (e.kind === 'text') {
      const label = pen.label(e.text, e.size, e.color);
      const rise = still ? 18 : 18 + 22 * easeOutCubic(k);
      pen.text(label, e.x + 14, e.y - rise);
    } else if (e.kind === 'flash') {
      pen.disc(e.x, e.y, e.size * (1 - 0.5 * k), e.color, 0.7 * (1 - k));
    } else {
      pen.circle(e.x, e.y, still ? e.size : e.size * (0.35 + 0.65 * easeOutCubic(k)), e.color, 2, 1 - k);
    }
  }

  /** From where the phone's gun would be to the aim point. */
  private drawTracer(pen: Pen, e: Effect, now: number): void {
    const k = clamp01((now - e.t0) / e.life);
    const x = this.w * (this.leftHanded ? 0.36 : 0.64);
    const y = this.h * 0.96;
    // The tail follows the head, so the line reads as something that flies.
    const from = 0.55 * k;
    pen.line(x + (e.x - x) * from, y + (e.y - y) * from, e.x, e.y, UNDERLAY, e.size + 2, 1 - k);
    pen.line(x + (e.x - x) * from, y + (e.y - y) * from, e.x, e.y, e.color, e.size, 1 - k);
  }

  // --- targets ---------------------------------------------------------------------------------------------

  /** Line art over its hit shapes: rotor arms with rotors, hull, core. */
  private drawDrone(pen: Pen, t: RenderTarget): void {
    const d = t.drone;
    if (!d) return;
    const { body } = t;
    const c = body.origin;
    const k = 0.4 + 0.6 * d.warp;
    const alpha = clamp01(d.warp) * t.alpha;
    if (alpha <= 0.02) return;
    const color = t.label?.color ?? TEXT_2;
    const X = (p: Vec2): number => c.x + (p.x - c.x) * k;
    const Y = (p: Vec2): number => c.y + (p.y - c.y) * k;
    const s = body.scale * k;
    const width = clamp(s / 45, 1.2, 3);
    for (const arm of body.limbs) {
      pen.line(X(arm.a), Y(arm.a), X(arm.b), Y(arm.b), UNDERLAY, width + 2.5, alpha);
      pen.line(X(arm.a), Y(arm.a), X(arm.b), Y(arm.b), color, width, alpha);
      pen.circle(X(arm.b), Y(arm.b), s * 0.15, color, width, 0.8 * alpha);
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < body.torso.length; i++) {
        const a = body.torso[i];
        const b = body.torso[(i + 1) % body.torso.length];
        pen.line(X(a), Y(a), X(b), Y(b), pass === 0 ? UNDERLAY : color, pass === 0 ? width + 2.5 : width, alpha);
      }
    }
    // The core is the critical spot: it fills up red with damage and turns to the lock colour under the crosshair.
    const r = body.head.r * k;
    pen.disc(c.x, c.y, r, PANEL_BG, alpha);
    if (d.damage > 0.02) pen.disc(c.x, c.y, r * Math.sqrt(clamp01(d.damage)), DANGER, 0.7 * alpha);
    pen.circle(c.x, c.y, r, t.aimed ? ACCENT : color, t.aimed ? width + 1 : width, alpha);
    pen.disc(c.x, c.y, Math.max(1.5, r * 0.22), t.aimed ? ACCENT : TEXT, alpha);
  }

  private drawBonus(pen: Pen, b: BonusVisual, now: number, still: boolean): void {
    const gone = b.state === 'fizzle';
    const color = gone ? TEXT_3 : WARN;
    const alpha = clamp01(b.warp) * (gone ? 1 - clamp01(b.fizzle) : 1);
    if (alpha <= 0.02) return;
    const pulse = b.state === 'claiming' && !still ? 0.06 * Math.sin(now / 40) : 0;
    const rx = b.size * 0.5 * (0.4 + 0.6 * b.warp) * (gone ? 1 - 0.5 * b.fizzle : 1 + pulse);
    const ry = rx * 1.3;
    const { x, y } = b;
    const width = b.aimed ? 2.6 : 1.8;
    for (let pass = 0; pass < 2; pass++) {
      const css = pass === 0 ? UNDERLAY : color;
      const lw = pass === 0 ? width + 2.5 : width;
      pen.line(x, y - ry, x + rx, y, css, lw, alpha);
      pen.line(x + rx, y, x, y + ry, css, lw, alpha);
      pen.line(x, y + ry, x - rx, y, css, lw, alpha);
      pen.line(x - rx, y, x, y - ry, css, lw, alpha);
    }
    pen.line(x - rx, y, x + rx, y, color, 1, 0.6 * alpha);
    if (gone) return;
    // Time left.
    const r = b.size * 0.95;
    pen.circle(x, y, r, BAR_TRACK, 2, alpha);
    pen.arc(x, y, r, -90, 360 * clamp01(b.life), color, 2, alpha);
  }

  // --- nameplates ------------------------------------------------------------------------------------------

  /** Only people and drones with a name get anything. */
  private drawPlates(pen: Pen, targets: RenderTarget[], now: number, still: boolean): void {
    this.boxes.length = 0;
    for (const t of targets) if (t.label) this.layoutPlate(pen, t, t.label, now);
    declutterPlates(this.boxes, 3);
    for (const t of targets) {
      const plate = t.label ? this.plates.get(t.trackId) : undefined;
      if (!t.label || !plate) continue;
      const { label } = t;
      const alpha = clamp01(t.alpha) * confidenceAlpha(label.confidence) * (t.drone ? clamp01(t.drone.warp) : 1);
      if (alpha <= 0.02) continue;
      const { box } = plate;
      const bracketed = t.aimed && !t.drone && label.relation !== 'ally';
      // The plate with its edge, beside it the bonus weapon, below it the line to the head and the corners around the body.
      let x0 = box.cx - box.w / 2 - 2;
      let x1 = box.cx + box.w / 2 + 2;
      if (label.special && label.alive) x1 += 4 + pen.label(weaponShortName(label.special), SPECIAL_SIZE, WARN, true).w + 10;
      if (!label.alive) x1 = Math.max(x1, box.cx - box.w / 2 + 8 * plateScale(t.body.scale) + outLabel(pen, label).w + 2);
      let y0 = box.bottom + box.dy - box.h - 2;
      let y1 = box.bottom + box.dy + 2;
      if (bracketed) {
        const b = t.body.bounds;
        x0 = Math.min(x0, b.x - BRACKET_REACH);
        x1 = Math.max(x1, b.x + b.w + BRACKET_REACH);
        y0 = Math.min(y0, b.y - BRACKET_REACH);
        y1 = Math.max(y1, b.y + b.h + BRACKET_REACH);
      }
      pen.faded(alpha, x0, y0, x1, y1, () => {
        if (bracketed) drawBrackets(pen, t.body, plate, now, still);
        this.drawPlate(pen, plate, t.body, label, now);
      });
    }
    if (this.plates.size > this.boxes.length) for (const [id, p] of this.plates) if (p.seen !== this.frames) this.plates.delete(id);
  }

  private layoutPlate(pen: Pen, t: RenderTarget, label: TargetLabel, now: number): void {
    let p = this.plates.get(t.trackId);
    if (!p) {
      p = { meter: new HealthMeter(), playerId: '', box: { cx: 0, bottom: 0, w: 0, h: 0, dy: 0, active: true }, aimedSince: now, aimed: false, seen: 0 };
      this.plates.set(t.trackId, p);
    }
    p.seen = this.frames;
    const health = label.maxHealth > 0 ? label.health / label.maxHealth : 0;
    if (p.playerId === label.playerId) p.meter.update(health, now);
    else {
      p.playerId = label.playerId;
      p.meter.reset(health);
    }
    if (t.aimed && !p.aimed) p.aimedSince = now;
    p.aimed = t.aimed;

    const s = plateScale(t.body.scale);
    const name = pen.label(label.name.toUpperCase(), nameSize(s), label.alive ? TEXT : TEXT_3);
    const dots = label.relation === 'dummy' || !label.alive ? 0 : 16 * s;
    const { box } = p;
    box.w = Math.max(60, 84 * s, 11 * s + name.w + dots) + 16 * s;
    box.h = 12 * s + 14 * s + 5 * s + Math.max(3, 4 * s) + (label.alive && label.shield ? 5 * s : 0) + (label.alive ? 0 : 6 * s) + 4 * s;
    const half = box.w / 2 + 4;
    box.cx = clamp(t.body.headTop.x, half, Math.max(half, this.w - half));
    box.bottom = clamp(t.body.headTop.y - 3 * s, box.h + 6, Math.max(box.h + 6, this.h - 4));
    this.boxes.push(box);
  }

  private drawPlate(pen: Pen, p: Plate, body: BodyShapes, label: TargetLabel, now: number): void {
    const s = plateScale(body.scale);
    const { box } = p;
    const bottom = box.bottom + box.dy;
    const left = box.cx - box.w / 2;
    const top = bottom - box.h;
    const h = box.h - 4 * s;
    const dead = !label.alive;
    const ally = label.relation === 'ally';
    pen.line(box.cx, top + h, box.cx, bottom, LEADER, 1);
    pen.panel(left, top, box.w, h, 8 * s, PANEL_BG, ally && !dead ? OK : PANEL_LINE, ally && !dead ? 0.45 : 1);

    // [mark] NAME ... [how sure the name is]
    const x = left + 8 * s;
    const barW = box.w - 16 * s;
    const row = top + 13 * s;
    drawMark(pen, x + 3 * s, row, 3 * s, label);
    pen.text(pen.label(label.name.toUpperCase(), nameSize(s), dead ? TEXT_3 : TEXT), x + 11 * s, row);
    if (label.relation !== 'dummy' && !dead) {
      const lit = confidenceDots(label.confidence);
      const r = Math.max(1, 1.3 * s);
      for (let i = 0; i < 3; i++) pen.disc(x + barW - r - (2 - i) * 3 * r, row, r, i < lit ? TEXT_3 : BAR_TRACK);
    }

    const y = row + 12 * s;
    if (dead) {
      pen.text(outLabel(pen, label), x, y + 4 * s);
      return;
    }
    const barH = Math.max(3, 4 * s);
    const { value, ghost, hitAt } = p.meter;
    pen.bar(x, y, barW, barH, BAR_TRACK);
    // What the last hit took, for a moment.
    if (ghost > value + 0.002) pen.bar(x + barW * value, y, barW * (ghost - value), barH, DANGER, now - hitAt < 90 ? 0.95 : 0.7);
    pen.bar(x, y, barW * value, barH, healthColorCss(value));
    for (const f of healthTicks(label.maxHealth, this.ticks)) pen.line(x + barW * f, y, x + barW * f, y + barH, DARK, 1, 0.85);
    if (label.shield) {
      pen.bar(x, y + barH + 3 * s, barW, 2 * s, BAR_TRACK);
      pen.bar(x, y + barH + 3 * s, barW * clamp01(label.shield.frac), 2 * s, ACCENT, 0.55 + 0.45 * clamp01(label.shield.timeFrac));
    }
    if (label.special) {
      const tag = pen.label(weaponShortName(label.special), SPECIAL_SIZE, WARN, true);
      pen.panel(left + box.w + 4, top + h / 2 - 8, tag.w + 10, 16, 4, PANEL_BG, PANEL_LINE);
      pen.text(tag, left + box.w + 9, top + h / 2);
    }
  }

  // --- screen ----------------------------------------------------------------------------------------------

  private drawScope(pen: Pen, zoom: number): void {
    const cx = this.w / 2;
    const cy = this.h / 2;
    const r = 0.46 * Math.min(this.w, this.h);
    // Everything outside the lens: one ring as wide as the screen.
    const wide = Math.hypot(cx, cy) + 20;
    pen.circle(cx, cy, r + wide / 2, DARK, wide, 0.85);
    pen.circle(cx, cy, r, ACCENT, 1, 0.7);
    for (const [dx, dy] of CROSS) pen.line(cx + dx * r * 0.45, cy + dy * r * 0.45, cx + dx * r, cy + dy * r, TEXT, 1, 0.6);
    pen.text(pen.label(`×${Math.round(zoom * 10) / 10}`, 11, ACCENT), cx + r * 0.52, cy + r * 0.52);
  }

  /** Damage, low health, shield, death and coming back. */
  private drawScreen(pen: Pen, hud: HudRenderState, now: number, still: boolean): void {
    const { w, h } = this;
    if (hud.dead) {
      const k = clamp01((now - (this.deathAt === -Infinity ? 0 : this.deathAt)) / DEATH_FADE_MS);
      pen.bar(0, 0, w, h, DARK, 0.62 * k);
      const title = pen.label('ELIMINATED', clamp(Math.round(h * 0.09), 22, 36), TEXT);
      pen.text(title, (w - title.w) / 2, Math.max(h * 0.36, 130));
    } else if (hud.lowHealth > 0.01) {
      const beat = still ? 0.5 : heartbeatPulse(now / 1000, 1.05 - 0.43 * clamp01(hud.lowHealth));
      this.drawEdge(pen, DANGER, clamp01(hud.lowHealth) * (0.12 + 0.35 * beat));
    }
    const shield = hud.shield ?? 0;
    const flash = clamp01(1 - (now - this.shieldAt) / SHIELD_FLASH_MS);
    if (!hud.dead && (shield > 0 || hud.protected || flash > 0)) pen.frame(3, 3, w - 6, h - 6, ACCENT, 2 + 4 * flash, hud.protected ? 0.7 : 0.35 + 0.35 * Math.max(shield, flash));
    const damage = clamp01(1 - (now - this.damageAt) / DAMAGE_MS);
    if (damage > 0) this.drawEdge(pen, DANGER, this.damageK * damage * (still ? 0.4 : 0.7));
    const back = clamp01(1 - (now - this.respawnAt) / RESPAWN_MS);
    if (back > 0) pen.bar(0, 0, w, h, TEXT, 0.3 * back * back * (still ? 0.4 : 1));
  }

  private drawEdge(pen: Pen, css: string, alpha: number): void {
    for (let i = 0; i < EDGE_BANDS; i++) {
      const inset = (i + 0.5) * EDGE_BAND;
      const k = 1 - i / EDGE_BANDS;
      pen.frame(inset, inset, this.w - 2 * inset, this.h - 2 * inset, css, EDGE_BAND, alpha * k * k);
    }
  }

  private drawCrosshair(pen: Pen, hud: HudRenderState, targets: RenderTarget[], now: number, still: boolean): void {
    const cx = this.w / 2;
    const cy = this.h / 2;
    const state = now - this.blockedAt < BLOCK_MS ? 'blocked' : hud.crosshair;
    const color = CROSSHAIR_COLORS[state];
    const spread = still ? 0 : Math.max(0, this.spread.x);
    if (state === 'unnamed') {
      // A shot at this person does not count: no cross, no dot.
      pen.circle(cx, cy, 13 + spread * 0.5, UNDERLAY, 3.5);
      pen.circle(cx, cy, 13 + spread * 0.5, color, 1.5);
    } else {
      const from = 9 + spread;
      const to = from + (state === 'idle' ? 11 : 15);
      const arms = state === 'idle' || state === 'enemy' ? TEXT : color;
      for (const [dx, dy] of CROSS) pen.line(cx + dx * from, cy + dy * from, cx + dx * to, cy + dy * to, UNDERLAY, 3);
      for (const [dx, dy] of CROSS) pen.line(cx + dx * from, cy + dy * from, cx + dx * to, cy + dy * to, arms, 1.4);
      pen.disc(cx, cy, 1.6, state === 'idle' ? ACCENT : color);
      // The lock: a broken ring.
      if (state !== 'idle') for (let i = 0; i < 4; i++) pen.arc(cx, cy, 16 + spread * 0.5, 20 + i * 90, 50, color, 1.5, 0.8);
    }
    if (hud.reloading !== null) {
      pen.circle(cx, cy, 24, BAR_TRACK, 2);
      pen.arc(cx, cy, 24, -90, 360 * clamp01(hud.reloading), ACCENT, 2);
    }
    this.drawHitMarker(pen, cx, cy, now);
    if (state === 'idle') return;
    const caption = crosshairCaption(state, targets.find((t) => t.aimed)?.label ?? null);
    if (caption === '') return;
    const label = pen.label(caption, 9.5, state === 'enemy' ? TEXT_2 : color, true);
    pen.panel(cx - label.w / 2 - 7, cy + 33, label.w + 14, 18, 6, PANEL_BG, PANEL_LINE);
    pen.text(label, cx - label.w / 2, cy + 42);
  }

  private drawHitMarker(pen: Pen, cx: number, cy: number, now: number): void {
    const { at, killed, head, absorbed } = this.hit;
    const life = killed ? KILL_MS : HIT_MS;
    const age = now - at;
    if (!(age >= 0 && age < life)) return;
    const alpha = Math.min(1, (1 - age / life) / 0.4);
    if (absorbed) {
      // A bonus shield took all of it: a diamond.
      for (const [dx, dy] of CROSS) pen.line(cx + dx * 11, cy + dy * 11, cx - dy * 11, cy + dx * 11, ACCENT, 1.6, alpha);
      return;
    }
    const color = killed ? DANGER : head ? WARN : TEXT;
    const from = killed ? 8 : 6;
    const to = killed ? 17 : 12;
    for (const [dx, dy] of DIAGONALS) {
      pen.line(cx + dx * from, cy + dy * from, cx + dx * to, cy + dy * to, UNDERLAY, 4, alpha);
      pen.line(cx + dx * from, cy + dy * from, cx + dx * to, cy + dy * to, color, 2, alpha);
    }
  }
}

type PortFx = MatchPorts['fx'];

const CROSS: ReadonlyArray<readonly [number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const DIAGONALS: ReadonlyArray<readonly [number, number]> = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => [x * Math.SQRT1_2, y * Math.SQRT1_2]);

/** On the chest when the place is not known. */
function onBody(trackId: number, anchor: BodyAnchor | null): Pick<Effect, 'trackId' | 'u' | 'v'> {
  return { trackId, u: anchor?.u ?? 0, v: anchor?.v ?? 0.6 };
}

/** In steps, so a person coming closer does not need a new text in every frame. */
function nameSize(s: number): number {
  return Math.max(10, Math.round(12 * s));
}

/** In the place of the health bar; it can be wider than the plate. */
function outLabel(pen: Pen, { respawnInMs }: TargetLabel): Label {
  return pen.label(respawnInMs === null ? 'ELIMINATED' : `ELIMINATED · ${Math.max(0, Math.ceil(respawnInMs / 1000))}s`, 9, DANGER, true);
}

/** What the person is, by shape: friend, practice target, protected, else their colour. */
function drawMark(pen: Pen, x: number, y: number, r: number, label: TargetLabel): void {
  if (!label.alive) pen.disc(x, y, r, TEXT_3);
  else if (label.protected) pen.circle(x, y, r * 1.2, ACCENT, 1.4);
  else if (label.relation === 'dummy') {
    pen.circle(x, y, r * 1.1, label.color, 1.1);
    pen.disc(x, y, r * 0.4, label.color);
  } else if (label.relation === 'ally') {
    pen.line(x - r, y + r * 0.55, x, y - r * 0.55, OK, 1.4);
    pen.line(x, y - r * 0.55, x + r, y + r * 0.55, OK, 1.4);
  } else pen.disc(x, y, r, label.color);
}

/** Corners around the person under the crosshair. */
function drawBrackets(pen: Pen, b: BodyShapes, plate: Plate, now: number, still: boolean): void {
  const closing = still ? 0 : 1 - easeOutCubic(clamp01((now - plate.aimedSince) / 180));
  const pad = BRACKET_PAD + closing * BRACKET_CLOSING;
  const x0 = b.bounds.x - pad;
  const x1 = b.bounds.x + b.bounds.w + pad;
  const y0 = Math.max(b.bounds.y - pad, plate.box.bottom + plate.box.dy + 2);
  const y1 = b.bounds.y + b.bounds.h + pad;
  if (y1 - y0 < 8) return;
  const arm = Math.min(12, (x1 - x0) / 3, (y1 - y0) / 3);
  for (let pass = 0; pass < 2; pass++) {
    const css = pass === 0 ? UNDERLAY : ACCENT;
    const lw = pass === 0 ? 3 : 1.2;
    for (const [x, dx] of [[x0, 1], [x1, -1]]) {
      for (const [y, dy] of [[y0, 1], [y1, -1]]) {
        pen.line(x, y, x + dx * arm, y, css, lw, 0.8);
        pen.line(x, y, x, y + dy * arm, css, lw, 0.8);
      }
    }
  }
}

/** Where to turn to: an arrow head at the edge, with the time left around it for a bonus target. */
function drawPointer(pen: Pen, p: ScreenPointer): void {
  const size = p.kind === 'bonus' ? 9 : 8;
  const tipX = p.x + Math.cos(p.angle) * size;
  const tipY = p.y + Math.sin(p.angle) * size;
  for (let pass = 0; pass < 2; pass++) {
    for (const turn of [2.35, -2.35]) {
      const x = p.x + Math.cos(p.angle + turn) * size;
      const y = p.y + Math.sin(p.angle + turn) * size;
      pen.line(tipX, tipY, x, y, pass === 0 ? UNDERLAY : p.color, pass === 0 ? 5 : 2.4, p.alpha);
    }
  }
  if (p.kind === 'bonus') pen.arc(p.x, p.y, 16, p.angle * DEG - 180 * clamp01(p.progress ?? 1), 360 * clamp01(p.progress ?? 1), p.color, 1.5, 0.7 * p.alpha);
}
