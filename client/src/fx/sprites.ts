// Pre-rendered glow sprites. Everything soft (glows, flares, beams, vignettes, shields) is drawn
// ONCE into small offscreen canvases per colour and then blitted with drawImage + 'lighter'
// compositing every frame — no shadowBlur or gradient creation in the render loop.

import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry } from './color';

type SpriteSlot = Array<HTMLCanvasElement | undefined>;

export const GLOW_SIZE = 64;
export const FLARE_SIZE = 128;
export const BEAM_PROFILE = 64;
export const VIGNETTE_SIZE = 256;
export const SHIELD_W = 200;
export const SHIELD_H = 250;

export class SpriteCache {
  private readonly glows: SpriteSlot = [];
  private readonly flares: SpriteSlot = [];
  private readonly beams: SpriteSlot = [];
  private readonly vignettes: SpriteSlot = [];
  private readonly shields: SpriteSlot = [];
  private readonly rings: SpriteSlot = [];
  private smokeSprite: HTMLCanvasElement | undefined;
  private scorchSprite: HTMLCanvasElement | undefined;

  constructor(private readonly create: CanvasFactory) {}

  /** Soft radial glow with a white-hot centre (64x64). Draw with 'lighter'. */
  glow(c: ColorEntry): HTMLCanvasElement {
    let s = this.glows[c.id];
    if (!s) {
      s = this.create(GLOW_SIZE, GLOW_SIZE);
      const g = get2d(s);
      const h = GLOW_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.1, c.hotRgba(0.95));
      grad.addColorStop(0.28, c.rgba(0.55));
      grad.addColorStop(0.55, c.rgba(0.16));
      grad.addColorStop(1, c.rgba(0));
      g.fillStyle = grad;
      g.fillRect(0, 0, GLOW_SIZE, GLOW_SIZE);
      this.glows[c.id] = s;
    }
    return s;
  }

  /** Star-shaped flare (rays + core) for muzzle flashes and impact flashes (128x128). */
  flare(c: ColorEntry): HTMLCanvasElement {
    let s = this.flares[c.id];
    if (!s) {
      s = this.create(FLARE_SIZE, FLARE_SIZE);
      const g = get2d(s);
      const h = FLARE_SIZE / 2;
      g.globalCompositeOperation = 'lighter';
      const core = g.createRadialGradient(h, h, 0, h, h, h * 0.62);
      core.addColorStop(0, 'rgba(255,255,255,1)');
      core.addColorStop(0.12, c.hotRgba(0.9));
      core.addColorStop(0.35, c.rgba(0.42));
      core.addColorStop(1, c.rgba(0));
      g.fillStyle = core;
      g.fillRect(0, 0, FLARE_SIZE, FLARE_SIZE);
      // Rays: thin diamonds with a gradient fading towards the tip.
      const rays: ReadonlyArray<readonly [number, number, number]> = [
        [0, h * 0.98, 5.5],
        [Math.PI / 2, h * 0.98, 5.5],
        [Math.PI, h * 0.98, 5.5],
        [Math.PI * 1.5, h * 0.98, 5.5],
        [Math.PI / 4, h * 0.55, 3.5],
        [(Math.PI * 3) / 4, h * 0.55, 3.5],
        [(Math.PI * 5) / 4, h * 0.55, 3.5],
        [(Math.PI * 7) / 4, h * 0.55, 3.5],
      ];
      for (const [ang, len, wid] of rays) {
        g.save();
        g.translate(h, h);
        g.rotate(ang);
        const lg = g.createLinearGradient(0, 0, len, 0);
        lg.addColorStop(0, 'rgba(255,255,255,0.95)');
        lg.addColorStop(0.25, c.hotRgba(0.7));
        lg.addColorStop(0.6, c.rgba(0.3));
        lg.addColorStop(1, c.rgba(0));
        g.fillStyle = lg;
        g.beginPath();
        g.moveTo(0, -wid);
        g.lineTo(len, 0);
        g.lineTo(0, wid);
        g.lineTo(-wid, 0);
        g.closePath();
        g.fill();
        g.restore();
      }
      this.flares[c.id] = s;
    }
    return s;
  }

  /**
   * Cross-section profile of a laser beam (2 x 64): transparent edges -> colour glow -> white
   * core. Stretch it along the beam with drawImage to get a smooth glowing line.
   */
  beam(c: ColorEntry): HTMLCanvasElement {
    let s = this.beams[c.id];
    if (!s) {
      s = this.create(2, BEAM_PROFILE);
      const g = get2d(s);
      const lg = g.createLinearGradient(0, 0, 0, BEAM_PROFILE);
      lg.addColorStop(0, c.rgba(0));
      lg.addColorStop(0.18, c.rgba(0.08));
      lg.addColorStop(0.36, c.rgba(0.45));
      lg.addColorStop(0.45, c.hotRgba(0.9));
      lg.addColorStop(0.5, 'rgba(255,255,255,1)');
      lg.addColorStop(0.55, c.hotRgba(0.9));
      lg.addColorStop(0.64, c.rgba(0.45));
      lg.addColorStop(0.82, c.rgba(0.08));
      lg.addColorStop(1, c.rgba(0));
      g.fillStyle = lg;
      g.fillRect(0, 0, 2, BEAM_PROFILE);
      this.beams[c.id] = s;
    }
    return s;
  }

  /** Screen-edge vignette in a colour (transparent centre). Stretch over the whole screen. */
  vignette(c: ColorEntry): HTMLCanvasElement {
    let s = this.vignettes[c.id];
    if (!s) {
      s = this.create(VIGNETTE_SIZE, VIGNETTE_SIZE);
      const g = get2d(s);
      const h = VIGNETTE_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h * Math.SQRT2);
      grad.addColorStop(0, c.rgba(0));
      grad.addColorStop(0.48, c.rgba(0));
      grad.addColorStop(0.66, c.rgba(0.22));
      grad.addColorStop(0.82, c.rgba(0.62));
      grad.addColorStop(1, c.rgba(0.95));
      g.fillStyle = grad;
      g.fillRect(0, 0, VIGNETTE_SIZE, VIGNETTE_SIZE);
      this.vignettes[c.id] = s;
    }
    return s;
  }

  /** Thin glowing ring (128x128), drawn scaled for shockwaves. */
  ring(c: ColorEntry): HTMLCanvasElement {
    let s = this.rings[c.id];
    if (!s) {
      s = this.create(FLARE_SIZE, FLARE_SIZE);
      const g = get2d(s);
      const h = FLARE_SIZE / 2;
      const grad = g.createRadialGradient(h, h, h * 0.6, h, h, h);
      grad.addColorStop(0, c.rgba(0));
      grad.addColorStop(0.55, c.rgba(0.35));
      grad.addColorStop(0.72, c.hotRgba(1));
      grad.addColorStop(0.8, c.rgba(0.5));
      grad.addColorStop(1, c.rgba(0));
      g.fillStyle = grad;
      g.fillRect(0, 0, FLARE_SIZE, FLARE_SIZE);
      this.rings[c.id] = s;
    }
    return s;
  }

  /**
   * Energy shield bubble: translucent ellipse with a hexagon lattice that gets denser towards the
   * rim, plus a bright rim and a specular highlight. Draw with 'lighter'.
   */
  shield(c: ColorEntry): HTMLCanvasElement {
    let s = this.shields[c.id];
    if (!s) {
      s = this.create(SHIELD_W, SHIELD_H);
      const g = get2d(s);
      const cx = SHIELD_W / 2;
      const cy = SHIELD_H / 2;
      const rx = SHIELD_W / 2 - 6;
      const ry = SHIELD_H / 2 - 6;

      // Body fill: almost clear in the middle, coloured towards the rim (fresnel look).
      g.save();
      g.translate(cx, cy);
      g.scale(1, ry / rx);
      const fill = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      fill.addColorStop(0, c.rgba(0.02));
      fill.addColorStop(0.6, c.rgba(0.07));
      fill.addColorStop(0.88, c.rgba(0.26));
      fill.addColorStop(1, c.rgba(0.5));
      g.fillStyle = fill;
      g.beginPath();
      g.arc(0, 0, rx, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // Hex lattice on a temp canvas, masked by a radial alpha ramp.
      const lattice = this.create(SHIELD_W, SHIELD_H);
      const lg = get2d(lattice);
      lg.strokeStyle = c.hotRgba(0.9);
      lg.lineWidth = 1.2;
      const side = 11;
      const hw = Math.sqrt(3) * side;
      lg.beginPath();
      for (let row = -1; row * side * 1.5 < SHIELD_H + side; row++) {
        const y = row * side * 1.5;
        const off = row % 2 === 0 ? 0 : hw / 2;
        for (let x = -hw + off; x < SHIELD_W + hw; x += hw) {
          for (let k = 0; k < 6; k++) {
            const a = (Math.PI / 3) * k + Math.PI / 6;
            const px = x + Math.cos(a) * side;
            const py = y + Math.sin(a) * side;
            if (k === 0) lg.moveTo(px, py);
            else lg.lineTo(px, py);
          }
          lg.closePath();
        }
      }
      lg.stroke();
      lg.globalCompositeOperation = 'destination-in';
      lg.save();
      lg.translate(cx, cy);
      lg.scale(1, ry / rx);
      const mask = lg.createRadialGradient(0, 0, 0, 0, 0, rx);
      mask.addColorStop(0, 'rgba(0,0,0,0.08)');
      mask.addColorStop(0.55, 'rgba(0,0,0,0.22)');
      mask.addColorStop(0.9, 'rgba(0,0,0,0.75)');
      mask.addColorStop(0.98, 'rgba(0,0,0,0.9)');
      mask.addColorStop(1, 'rgba(0,0,0,0)');
      lg.fillStyle = mask;
      lg.beginPath();
      lg.arc(0, 0, rx, 0, Math.PI * 2);
      lg.fill();
      lg.restore();
      g.drawImage(lattice, 0, 0);

      // Rim with a baked glow (shadowBlur is fine here: this runs once per colour).
      g.save();
      g.translate(cx, cy);
      g.scale(1, ry / rx);
      g.shadowColor = c.rgba(0.9);
      g.shadowBlur = 8;
      g.strokeStyle = c.hotRgba(0.85);
      g.lineWidth = 2.2;
      g.beginPath();
      g.arc(0, 0, rx - 1, 0, Math.PI * 2);
      g.stroke();
      g.shadowBlur = 0;
      // Specular arc (top-left).
      g.strokeStyle = 'rgba(255,255,255,0.55)';
      g.lineWidth = 3;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(0, 0, rx * 0.84, Math.PI * 1.08, Math.PI * 1.38);
      g.stroke();
      g.restore();
      this.shields[c.id] = s;
    }
    return s;
  }

  /** Soft dark puff for smoke particles (normal blending). */
  smoke(): HTMLCanvasElement {
    let s = this.smokeSprite;
    if (!s) {
      s = this.create(GLOW_SIZE, GLOW_SIZE);
      const g = get2d(s);
      const h = GLOW_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, 'rgba(24,26,34,0.55)');
      grad.addColorStop(0.5, 'rgba(24,26,34,0.25)');
      grad.addColorStop(1, 'rgba(24,26,34,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, GLOW_SIZE, GLOW_SIZE);
      this.smokeSprite = s;
    }
    return s;
  }

  /** Dark, slightly irregular burn spot under scorch-mark glows (normal blending). */
  scorch(): HTMLCanvasElement {
    let s = this.scorchSprite;
    if (!s) {
      s = this.create(GLOW_SIZE, GLOW_SIZE);
      const g = get2d(s);
      const h = GLOW_SIZE / 2;
      // A few overlapping blobs make the burn less perfectly round.
      const blobs: ReadonlyArray<readonly [number, number, number, number]> = [
        [0, 0, 1, 0.55],
        [-0.18, 0.1, 0.7, 0.35],
        [0.2, -0.12, 0.65, 0.35],
        [0.05, 0.22, 0.55, 0.3],
      ];
      for (const [dx, dy, r, a] of blobs) {
        const x = h + dx * h;
        const y = h + dy * h;
        const rad = r * h;
        const grad = g.createRadialGradient(x, y, 0, x, y, rad);
        grad.addColorStop(0, `rgba(10,8,10,${a})`);
        grad.addColorStop(0.55, `rgba(20,12,10,${a * 0.6})`);
        grad.addColorStop(1, 'rgba(20,12,10,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, GLOW_SIZE, GLOW_SIZE);
      }
      this.scorchSprite = s;
    }
    return s;
  }

  clear(): void {
    this.glows.length = 0;
    this.flares.length = 0;
    this.beams.length = 0;
    this.vignettes.length = 0;
    this.shields.length = 0;
    this.rings.length = 0;
    this.smokeSprite = undefined;
    this.scorchSprite = undefined;
  }
}
