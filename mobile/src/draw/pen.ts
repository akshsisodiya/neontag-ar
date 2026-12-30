// Lines, shapes and short texts on the canvas of the current frame, by CSS colour. Makes each paint and text once, keeps a fixed number of
// them and frees the rest, so nothing piles up during a match.

import { font } from '../theme/tokens';
import type { SkCanvas, SkiaModule, SkPaint, SkParagraph, SkRect } from './skia';

const MAX_PAINTS = 48;
const MAX_TEXTS = 64;
/** Times the letter size: longer texts end in "…". */
const TEXT_MAX_W = 16;

interface PaintEntry {
  paint: SkPaint;
  /** Opacity that is part of the colour. */
  own: number;
  alpha: number;
  width: number;
}

export interface Label {
  readonly paragraph: SkParagraph;
  readonly w: number;
  readonly h: number;
}

export class Pen {
  private canvas: SkCanvas | null = null;
  private readonly fills = new Map<string, PaintEntry>();
  private readonly strokes = new Map<string, PaintEntry>();
  private readonly labels = new Map<string, Label>();
  private readonly layerPaint: SkPaint;
  // Changed for every shape instead of making new ones: the library copies the numbers.
  private readonly rect: { -readonly [K in keyof SkRect]: SkRect[K] } = { x: 0, y: 0, width: 0, height: 0 };
  private readonly rounded = { rect: this.rect, rx: 0, ry: 0 };

  constructor(private readonly skia: SkiaModule) {
    this.layerPaint = skia.Skia.Paint();
  }

  /** The canvas is valid only until end(). */
  begin(canvas: SkCanvas): void {
    this.canvas = canvas;
  }

  end(): void {
    this.canvas = null;
  }

  dispose(): void {
    this.canvas = null;
    for (const map of [this.fills, this.strokes]) {
      for (const e of map.values()) e.paint.dispose();
      map.clear();
    }
    for (const l of this.labels.values()) l.paragraph.dispose();
    this.labels.clear();
    this.layerPaint.dispose();
  }

  line(x0: number, y0: number, x1: number, y1: number, css: string, width: number, alpha = 1): void {
    this.on.drawLine(x0, y0, x1, y1, this.stroke(css, width, alpha));
  }

  circle(x: number, y: number, r: number, css: string, width: number, alpha = 1): void {
    this.on.drawCircle(x, y, r, this.stroke(css, width, alpha));
  }

  disc(x: number, y: number, r: number, css: string, alpha = 1): void {
    this.on.drawCircle(x, y, r, this.fill(css, alpha));
  }

  /** Part of a circle; degrees, 0 = right, clockwise. */
  arc(x: number, y: number, r: number, from: number, sweep: number, css: string, width: number, alpha = 1): void {
    this.on.drawArc(this.box(x - r, y - r, 2 * r, 2 * r), from, sweep, false, this.stroke(css, width, alpha));
  }

  bar(x: number, y: number, w: number, h: number, css: string, alpha = 1): void {
    if (w > 0 && h > 0) this.on.drawRect(this.box(x, y, w, h), this.fill(css, alpha));
  }

  frame(x: number, y: number, w: number, h: number, css: string, width: number, alpha = 1): void {
    if (w > 0 && h > 0) this.on.drawRect(this.box(x, y, w, h), this.stroke(css, width, alpha));
  }

  panel(x: number, y: number, w: number, h: number, r: number, css: string, edge: string, edgeAlpha = 1): void {
    this.box(x, y, w, h);
    this.rounded.rx = this.rounded.ry = r;
    this.on.drawRRect(this.rounded, this.fill(css, 1));
    this.on.drawRRect(this.rounded, this.stroke(edge, 1, edgeAlpha));
  }

  /**
   * One line of text; `size` in dp. Names and numbers in the display font, `caption`: small words in the font of the screens. Names in
   * scripts that these do not have come out in the phone's own fonts.
   */
  label(text: string, size: number, css: string, caption = false): Label {
    const key = `${caption ? 'c' : ''}${css}|${size}|${text}`;
    const known = this.labels.get(key);
    if (known) {
      // The oldest entry goes first when the store is full: this one is the newest now.
      this.labels.delete(key);
      this.labels.set(key, known);
      return known;
    }
    const { Skia, FontWeight, fonts } = this.skia;
    const textStyle = {
      color: Skia.Color(css),
      fontFamilies: [caption ? font.semibold : font.display],
      fontSize: size,
      fontStyle: { weight: FontWeight.SemiBold },
      letterSpacing: size * 0.06,
    };
    const builder = Skia.ParagraphBuilder.Make({ maxLines: 1, ellipsis: '…', textStyle }, fonts);
    // On phones a builder has no dispose(), although the types say so: the garbage collector frees it.
    const paragraph = builder.addText(text).build();
    const most = Math.max(200, TEXT_MAX_W * size);
    paragraph.layout(most);
    const label = { paragraph, w: Math.min(most, Math.ceil(paragraph.getLongestLine())), h: paragraph.getHeight() };
    trim(this.labels, MAX_TEXTS - 1, (l) => l.paragraph.dispose());
    this.labels.set(key, label);
    return label;
  }

  /** `y` is the middle of the line. */
  text(label: Label, x: number, y: number): void {
    label.paragraph.paint(this.on, x, y - label.h / 2);
  }

  /** What `draw` draws, as a whole at this opacity. It must stay between (x0, y0) and (x1, y1): without them the layer is as large as the screen. */
  faded(alpha: number, x0: number, y0: number, x1: number, y1: number, draw: () => void): void {
    if (alpha >= 0.99) {
      draw();
      return;
    }
    this.layerPaint.setAlphaf(alpha);
    this.on.saveLayer(this.layerPaint, this.box(x0, y0, x1 - x0, y1 - y0));
    draw();
    this.on.restore();
  }

  private get on(): SkCanvas {
    if (!this.canvas) throw new Error('drawing outside a frame');
    return this.canvas;
  }

  private box(x: number, y: number, w: number, h: number): SkRect {
    this.rect.x = x;
    this.rect.y = y;
    this.rect.width = w;
    this.rect.height = h;
    return this.rect;
  }

  private fill(css: string, alpha: number): SkPaint {
    return withAlpha(this.fills.get(css) ?? this.make(this.fills, css, false), alpha);
  }

  private stroke(css: string, width: number, alpha: number): SkPaint {
    const e = this.strokes.get(css) ?? this.make(this.strokes, css, true);
    if (e.width !== width) {
      e.width = width;
      e.paint.setStrokeWidth(width);
    }
    return withAlpha(e, alpha);
  }

  private make(map: Map<string, PaintEntry>, css: string, stroke: boolean): PaintEntry {
    const { Skia, PaintStyle } = this.skia;
    trim(map, MAX_PAINTS - 1, (e) => e.paint.dispose());
    const paint = Skia.Paint();
    const e: PaintEntry = { paint, own: 1, alpha: 1, width: -1 };
    // In the map before anything can fail, so dispose() finds it.
    map.set(css, e);
    const c = Skia.Color(css);
    paint.setAntiAlias(true);
    paint.setColor(c);
    if (stroke) paint.setStyle(PaintStyle.Stroke);
    e.own = c[3];
    e.alpha = e.own;
    return e;
  }
}

function withAlpha(e: PaintEntry, alpha: number): SkPaint {
  const a = Math.max(0, Math.min(1, e.own * alpha));
  if (e.alpha !== a) {
    e.alpha = a;
    e.paint.setAlphaf(a);
  }
  return e.paint;
}

function trim<V>(map: Map<string, V>, keep: number, free: (v: V) => void): void {
  for (const [key, v] of map) {
    if (map.size <= keep) return;
    map.delete(key);
    free(v);
  }
}
