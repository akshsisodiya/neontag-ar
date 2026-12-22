// Pre-rendered effect sprites (Graphite, #57). Everything with a gradient or several paths is drawn ONCE into a
// small offscreen canvas per colour and then blitted with drawImage every frame — no shadowBlur or gradient
// creation in the render loop. Graphite has no glow: the sprites are crisp marks (hit mark, muzzle burst), a matte
// smoke puff and the screen-edge vignette; everything is drawn with normal ('source-over') compositing.

import type { CanvasFactory } from './canvas';
import { get2d } from './canvas';
import type { ColorEntry } from './color';

type SpriteSlot = Array<HTMLCanvasElement | undefined>;

/** Size of the small square sprites (hit mark, muzzle burst, smoke). */
export const MARK_SIZE = 64;
export const VIGNETTE_SIZE = 256;

export class SpriteCache {
  private readonly marks: SpriteSlot = [];
  private readonly bursts: SpriteSlot = [];
  private readonly vignettes: SpriteSlot = [];
  private smokeSprite: HTMLCanvasElement | undefined;

  constructor(private readonly create: CanvasFactory) {}

  /**
   * Crisp hit mark (64x64): a thin ring with a centre dot in the colour, over a faint dark underlay ring so it reads
   * on light clothing. Used for hits on bodies, impacts and remote muzzle fire.
   */
  mark(c: ColorEntry): HTMLCanvasElement {
    let s = this.marks[c.id];
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      g.beginPath();
      g.arc(h, h, h * 0.62, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(12,14,16,0.45)';
      g.lineWidth = 8;
      g.stroke();
      g.strokeStyle = c.rgba(0.95);
      g.lineWidth = 3.5;
      g.stroke();
      g.beginPath();
      g.arc(h, h, h * 0.16, 0, Math.PI * 2);
      g.fillStyle = 'rgba(12,14,16,0.45)';
      g.fill();
      g.beginPath();
      g.arc(h, h, h * 0.11, 0, Math.PI * 2);
      g.fillStyle = c.rgba(1);
      g.fill();
      this.marks[c.id] = s;
    }
    return s;
  }

  /** Short muzzle burst (64x64): four thin tapering rays and a small core, colour fading to the tips. */
  burst(c: ColorEntry): HTMLCanvasElement {
    let s = this.bursts[c.id];
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      g.translate(h, h);
      for (let k = 0; k < 4; k++) {
        g.save();
        g.rotate((k * Math.PI) / 2 + Math.PI / 4);
        const lg = g.createLinearGradient(0, 0, h * 0.95, 0);
        lg.addColorStop(0, 'rgba(241,243,244,0.95)');
        lg.addColorStop(0.35, c.rgba(0.8));
        lg.addColorStop(1, c.rgba(0));
        g.fillStyle = lg;
        g.beginPath();
        g.moveTo(0, -2.2);
        g.lineTo(h * 0.95, 0);
        g.lineTo(0, 2.2);
        g.closePath();
        g.fill();
        g.restore();
      }
      g.beginPath();
      g.arc(0, 0, h * 0.14, 0, Math.PI * 2);
      g.fillStyle = 'rgba(241,243,244,0.95)';
      g.fill();
      g.strokeStyle = c.rgba(0.9);
      g.lineWidth = 2;
      g.stroke();
      this.bursts[c.id] = s;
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
      grad.addColorStop(0.55, c.rgba(0));
      grad.addColorStop(0.72, c.rgba(0.16));
      grad.addColorStop(0.86, c.rgba(0.48));
      grad.addColorStop(1, c.rgba(0.8));
      g.fillStyle = grad;
      g.fillRect(0, 0, VIGNETTE_SIZE, VIGNETTE_SIZE);
      this.vignettes[c.id] = s;
    }
    return s;
  }

  /** Soft matte puff for smoke particles (normal blending). */
  smoke(): HTMLCanvasElement {
    let s = this.smokeSprite;
    if (!s) {
      s = this.create(MARK_SIZE, MARK_SIZE);
      const g = get2d(s);
      const h = MARK_SIZE / 2;
      const grad = g.createRadialGradient(h, h, 0, h, h, h);
      grad.addColorStop(0, 'rgba(36,40,44,0.5)');
      grad.addColorStop(0.5, 'rgba(36,40,44,0.22)');
      grad.addColorStop(1, 'rgba(36,40,44,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, MARK_SIZE, MARK_SIZE);
      this.smokeSprite = s;
    }
    return s;
  }

  clear(): void {
    this.marks.length = 0;
    this.bursts.length = 0;
    this.vignettes.length = 0;
    this.smokeSprite = undefined;
  }
}
