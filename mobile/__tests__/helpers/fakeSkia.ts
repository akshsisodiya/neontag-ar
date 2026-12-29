// A stand-in for src/draw/skiaPackage.ts: jest.mock('../src/draw/skiaPackage', () => require('./helpers/fakeSkia')). It counts native objects, so a
// test sees leaks, and refuses to use one that was freed, as the library does.

import { Component, createElement } from 'react';

class Native {
  static alive = new Set<Native>();
  private freed = false;
  constructor() {
    Native.alive.add(this);
  }
  use(): void {
    if (this.freed) throw new Error('Attempted to access a disposed object.');
  }
  dispose(): void {
    this.freed = true;
    Native.alive.delete(this);
  }
}

/** Skia draws nothing at all, or everything, at NaN. */
function finite(...numbers: number[]): void {
  if (!numbers.every(Number.isFinite)) throw new Error(`not a number: ${numbers.join(' ')}`);
}

/** Four numbers like the real one, and where they came from. */
type Color = number[] & { css: string };
function toColor(css: string): Color {
  const alpha = /rgba\([^)]*,\s*([\d.]+)\)/.exec(css);
  return Object.assign([0, 0, 0, alpha ? Number(alpha[1]) : 1], { css });
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

class Paint extends Native {
  setAntiAlias(): void {}
  css = '';
  alpha = 1;
  setColor(css: Color): void {
    this.use();
    this.css = css.css;
    this.alpha = css[3];
  }
  setAlphaf(a: number): void {
    this.use();
    if (!(a >= 0 && a <= 1)) throw new Error(`alpha ${a}`);
    this.alpha = a;
  }
  setStyle(): void {}
  width = 0;
  setStrokeWidth(w: number): void {
    this.width = w;
  }
}
class Paragraph extends Native {
  constructor(readonly text: string) {
    super();
  }
  layout(): void {}
  getLongestLine(): number {
    this.use();
    return 7 * this.text.length;
  }
  getHeight(): number {
    this.use();
    return 14;
  }
  paint(canvas: Canvas, x: number, y: number): void {
    this.use();
    finite(x, y);
    canvas.commands.push(`text ${this.text}`);
    canvas.textAt(x, y, this.getLongestLine(), this.getHeight());
  }
}
/** Has no dispose() on phones, although the library's types say so. */
class ParagraphBuilder {
  private text = '';
  addText(t: string): this {
    this.text += t;
    return this;
  }
  build(): Paragraph {
    return new Paragraph(this.text);
  }
}
export class Canvas {
  readonly commands: string[] = [];
  /** The same, with colour and opacity. */
  readonly inks: string[] = [];
  /** save / saveLayer without restore. */
  depth = 0;
  /** Places of the open layers: x0, y0, x1, y1. */
  private readonly layers: number[][] = [];
  /** Skia may cut off what a layer draws outside its place. */
  private inside(x0: number, y0: number, x1: number, y1: number, line = 0): void {
    const at = this.layers[this.layers.length - 1];
    if (!at) return;
    const m = line / 2;
    if (x0 - m < at[0] || y0 - m < at[1] || x1 + m > at[2] || y1 + m > at[3]) throw new Error(`outside its layer: ${[x0, y0, x1, y1, line].join(' ')}, layer ${at.join(' ')}`);
  }
  private draw(name: string, paint: Paint, ...numbers: number[]): void {
    paint.use();
    finite(...numbers);
    this.commands.push(name);
    this.inks.push(`${name} ${paint.css} ${paint.alpha.toFixed(2)}`);
  }
  textAt(x: number, y: number, w: number, h: number): void {
    this.inside(x, y, x + w, y + h);
  }
  drawLine(x0: number, y0: number, x1: number, y1: number, p: Paint): void {
    this.draw('line', p, x0, y0, x1, y1);
    this.inside(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1), p.width);
  }
  drawRRect({ rect: r }: { rect: Rect }, p: Paint): void {
    this.draw('rrect', p);
    this.inside(r.x, r.y, r.x + r.width, r.y + r.height, p.width);
  }
  drawRect(r: Rect, p: Paint): void {
    this.draw('rect', p, r.x, r.y, r.width, r.height);
    this.inside(r.x, r.y, r.x + r.width, r.y + r.height, p.width);
  }
  drawArc(r: { x: number; y: number }, from: number, sweep: number, _center: boolean, p: Paint): void {
    this.draw('arc', p, r.x, r.y, from, sweep);
  }
  drawCircle(x: number, y: number, r: number, p: Paint): void {
    this.draw('circle', p, x, y, r);
    this.inside(x - r, y - r, x + r, y + r, p.width);
  }
  /** Without a place the library makes a layer as large as the screen: too slow for each plate. */
  saveLayer(p: Paint, at: Rect): void {
    p.use();
    finite(at.x, at.y, at.width, at.height);
    this.layers.push([at.x, at.y, at.x + at.width, at.y + at.height]);
    this.depth++;
  }
  restore(): void {
    if (this.depth-- <= 0) throw new Error('restore without save');
    this.layers.pop();
  }
}
class Picture extends Native {
  constructor(readonly commands: readonly string[]) {
    super();
  }
}
class PictureRecorder extends Native {
  private canvas: Canvas | null = null;
  beginRecording(): Canvas {
    this.use();
    this.canvas = new Canvas();
    return this.canvas;
  }
  finishRecordingAsPicture(): Picture {
    this.use();
    const p = new Picture(this.canvas?.commands ?? []);
    this.canvas = null;
    return p;
  }
}

export const fake = {
  /** Native objects that nobody freed. */
  alive: Native.alive,
  /** What each view shows: view id and the commands of its picture. */
  shown: [] as Array<{ view: number; commands: readonly string[] }>,
  reset(): void {
    Native.alive.clear();
    fake.shown.length = 0;
  },
};

let nextId = 1000;
export class SkiaPictureView extends Component<object> {
  readonly nativeId = nextId++;
  override render() {
    return createElement('SkiaPictureView', this.props);
  }
}
export const PaintStyle = { Fill: 0, Stroke: 1 };
export const FontWeight = { SemiBold: 600 };
export const Skia = {
  Paint: () => new Paint(),
  Color: toColor,
  PictureRecorder: () => new PictureRecorder(),
  ParagraphBuilder: { Make: () => new ParagraphBuilder() },
};

Object.assign(globalThis, {
  SkiaViewApi: {
    setJsiProperty: (view: number, name: string, picture: Picture) => {
      if (name !== 'picture') throw new Error(`unexpected property ${name}`);
      picture.use();
      fake.shown.push({ view, commands: picture.commands });
    },
  },
});
