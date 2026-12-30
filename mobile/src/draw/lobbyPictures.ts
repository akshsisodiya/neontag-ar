// The pictures of the lobby on Skia (ADR-0056, ADR-0057): the arena and the characters, with the top in the player's colour. One object per
// lobby; dispose() frees everything.

import { FIGURE_ASPECT, type Figure, type MeasureText } from '../logic';
import { LOBBY_PICTURES } from './pictures';
import { readPicture } from './readPicture';
import type { SkiaModule } from './skia';
import { SkiaGraphics, SkiaPicture, type SkiaCanvas } from './skiaCanvas';

export type Ctx = CanvasRenderingContext2D;
/** Something that Ctx.drawImage() takes. */
export type Drawn = CanvasImageSource;

/** Figures are painted in one of these heights: large for the stage, small for the heads to pick from. */
const HEIGHTS = [400, 800] as const;
/** Painted figures are kept up to this many pixels (four bytes each): a full room in both poses. */
const MAX_PIXELS = 9e6;

/** The CSS filters of lobby.css as colour matrices: a player who is offline, and a brighter grey one. */
const BRIGHTER = [1.1, 0, 0, 0, 0, 0, 1.1, 0, 0, 0, 0, 0, 1.1, 0, 0, 0, 0, 0, 1, 0];
const OFFLINE = ((): number[] => {
  const [r, g, b] = [0.2126, 0.7152, 0.0722];
  const k = 0.8 * 0.74;
  const add = 0.1 * 0.74;
  const row = (own: number[]): number[] => [...[r, g, b].map((v, i) => k * (0.9 * v + 0.1 * own[i])), 0, add];
  return [...row([1, 0, 0]), ...row([0, 1, 0]), ...row([0, 0, 1]), 0, 0, 0, 1, 0];
})();

export class LobbyPictures {
  readonly native: SkiaGraphics;
  /** The files; null = cannot be read. */
  private readonly files = new Map<string, SkiaPicture | null>();
  private readonly loading = new Set<string>();
  private readonly painted = new Map<string, { image: SkiaPicture; pixels: number }>();
  private stage: { key: string; image: SkiaPicture } | null = null;
  private readonly soft = new Map<string, SkiaCanvas>();
  private readonly listeners = new Set<() => void>();
  private readonly widths = new Map<string, number>();
  private readonly ruler: Ctx;
  /** One figure is painted per frame, so that a full room does not stop the app. */
  private busy = false;
  /** A figure waits for the next frame. */
  deferred = false;

  constructor(skia: SkiaModule) {
    this.native = new SkiaGraphics(skia);
    this.ruler = this.canvas(1, 1).ctx;
  }

  get disposed(): boolean {
    return this.native.disposed;
  }

  dispose(): void {
    this.listeners.clear();
    this.native.dispose();
  }

  /** Called when a picture has arrived. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Real widths of the app's fonts; names (over 12 px) are in the display font. */
  readonly measure: MeasureText = (text, px) => {
    const key = `${px}|${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      if (this.disposed) return text.length * px * 0.6;
      this.ruler.font = `600 ${px}px ${px > 12 ? "'Inter Tight'" : 'Inter'}`;
      w = this.ruler.measureText(text).width + 1;
      if (this.widths.size > 500) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  };

  /** Before each frame. */
  nextFrame(): void {
    this.busy = this.deferred = false;
  }

  /** The arena over the whole stage, darker behind the bars, in pixels of the screen. undefined = not yet, null = never. */
  arena(w: number, h: number, density: number): Drawn | null | undefined {
    const key = `${w}x${h}@${density}`;
    if (this.stage?.key === key) return this.stage.image as unknown as Drawn;
    const file = this.file('lobby-arena');
    // After a change of the size the old one is stretched until the file is there again.
    if (!file) return this.stage ? (this.stage.image as unknown as Drawn) : file;
    const { el, ctx, own } = this.canvas(w * density, h * density);
    ctx.scale(density, density);
    const k = Math.max(w / file.width, h / file.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(file as unknown as Drawn, (w - k * file.width) / 2, (h - k * file.height) / 2, k * file.width, k * file.height);
    const top = ctx.createLinearGradient(0, 0, 0, 74);
    top.addColorStop(0, 'rgba(9, 11, 13, 0.55)');
    top.addColorStop(1, 'rgba(9, 11, 13, 0)');
    ctx.fillStyle = top;
    ctx.fillRect(0, 0, w, 74);
    const bottom = ctx.createLinearGradient(0, h, 0, h - 92);
    bottom.addColorStop(0, 'rgba(9, 11, 13, 0.62)');
    bottom.addColorStop(1, 'rgba(9, 11, 13, 0)');
    ctx.fillStyle = bottom;
    ctx.fillRect(0, h - 92, w, 92);
    this.stage?.image.close();
    this.stage = { key, image: this.keep(el, own) };
    // Twelve megabytes that nobody needs before the screen changes its size.
    file.close();
    this.files.delete('lobby-arena');
    return this.stage.image as unknown as Drawn;
  }

  /** A player's picture, `height` pixels high on the screen. undefined = not yet, null = never. */
  figure(f: Figure, height: number, offline = false): Drawn | null | undefined {
    const h = height <= HEIGHTS[0] ? HEIGHTS[0] : HEIGHTS[1];
    const key = `${f.picture} ${f.topPicture ? f.topColor : ''} ${offline ? 'off' : ''} ${h}`;
    const known = this.painted.get(key);
    if (known) {
      // The last one used is the last one to go.
      this.painted.delete(key);
      this.painted.set(key, known);
      return known.image as unknown as Drawn;
    }
    const file = this.file(f.picture);
    const top = f.topPicture ? this.file(f.topPicture) : undefined;
    if (file === null) return null;
    if (!file || (f.topPicture && top === undefined)) return undefined;
    if (this.busy) {
      this.deferred = true;
      return undefined;
    }
    this.busy = true;
    const image = this.paint(f, file, top ?? null, h, offline);
    const pixels = h * h * FIGURE_ASPECT;
    this.painted.set(key, { image, pixels });
    this.tidy();
    return image as unknown as Drawn;
  }

  private paint(f: Figure, file: SkiaPicture, top: SkiaPicture | null, h: number, offline: boolean): SkiaPicture {
    const w = h * FIGURE_ASPECT;
    const { el, ctx, own } = this.canvas(w, h);
    ctx.imageSmoothingQuality = 'high';
    if (top) {
      // The painted picture has a hole where the top is; the colour lies below it, under a grey picture with the folds and lights.
      const cloth = this.canvas(w, h);
      cloth.ctx.imageSmoothingQuality = 'high';
      cloth.ctx.fillStyle = f.topColor;
      cloth.ctx.fillRect(0, 0, w, h);
      cloth.ctx.globalCompositeOperation = 'hard-light';
      cloth.ctx.drawImage(top as unknown as Drawn, 0, 0, w, h);
      cloth.ctx.globalCompositeOperation = 'destination-in';
      cloth.ctx.drawImage(top as unknown as Drawn, 0, 0, w, h);
      ctx.drawImage(cloth.el, 0, 0);
      this.native.release(cloth.own);
    }
    ctx.drawImage(file as unknown as Drawn, 0, 0, w, h);
    return this.keep(el, own, offline ? OFFLINE : f.topPicture ? undefined : BRIGHTER);
  }

  /** A round spot that fades towards its edge: shadows and patches of colour, drawn stretched. */
  spot(name: string, stops: ReadonlyArray<readonly [at: number, css: string]>): Drawn {
    let el = this.soft.get(name);
    if (!el) {
      const made = this.canvas(128, 128);
      const g = made.ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      for (const [at, css] of stops) g.addColorStop(at, css);
      made.ctx.fillStyle = g;
      made.ctx.fillRect(0, 0, 128, 128);
      el = made.own;
      this.soft.set(name, el);
    }
    return el.web;
  }

  private canvas(w: number, h: number): { el: HTMLCanvasElement; ctx: Ctx; own: SkiaCanvas } {
    const el = this.native.createCanvas(w, h);
    return { el, ctx: el.getContext('2d') as Ctx, own: el as unknown as SkiaCanvas };
  }

  /** What was painted as a picture without its canvas, through a colour matrix. */
  private keep(el: HTMLCanvasElement, own: SkiaCanvas, matrix?: number[]): SkiaPicture {
    const { Skia } = this.native.skia;
    const { width: w, height: h } = el;
    const from = own.sk;
    const surface = Skia.Surface.Make(w, h);
    if (!from || !surface) throw new Error(`no memory for a picture of ${w} x ${h}`);
    const paint = Skia.Paint();
    const filter = matrix ? Skia.ColorFilter.MakeMatrix(matrix) : null;
    if (filter) paint.setColorFilter(filter);
    surface.getCanvas().drawImage(from, 0, 0, paint);
    const image = surface.makeImageSnapshot();
    filter?.dispose();
    paint.dispose();
    surface.dispose();
    this.native.release(own);
    return new SkiaPicture(this.native, w, h, image);
  }

  private tidy(): void {
    let pixels = 0;
    for (const p of this.painted.values()) pixels += p.pixels;
    for (const [key, p] of this.painted) {
      if (pixels <= MAX_PIXELS) return;
      this.painted.delete(key);
      p.image.close();
      pixels -= p.pixels;
    }
  }

  private file(name: string): SkiaPicture | null | undefined {
    const known = this.files.get(name);
    if (known !== undefined || this.loading.has(name)) return known;
    this.loading.add(name);
    void this.load(name);
    return undefined;
  }

  private async load(name: string, tries = 3): Promise<void> {
    let picture: SkiaPicture | null = null;
    try {
      const data = await readPicture(this.native.skia, LOBBY_PICTURES.get(name) ?? 0);
      try {
        if (!this.disposed) picture = this.native.decode(data);
      } finally {
        data.dispose();
      }
    } catch (e) {
      // While the match pictures load too, a slow phone may need longer than one try waits.
      if (tries > 1 && !this.disposed) return this.load(name, tries - 1);
      console.warn(`Lobby picture ${name} cannot be loaded`, e);
    }
    this.loading.delete(name);
    if (this.disposed) return;
    this.files.set(name, picture);
    for (const l of [...this.listeners]) l();
  }
}

/** The font of words that lie on the ground. */
export const GROUND_FONT = (px: number): string => `600 ${px}px 'Inter Tight'`;
