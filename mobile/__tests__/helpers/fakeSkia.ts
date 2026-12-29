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

class Paint extends Native {
  setAntiAlias(): void {}
  setColor(): void {}
  setStyle(): void {}
  setStrokeWidth(): void {}
}
class Paragraph extends Native {
  constructor(readonly text: string) {
    super();
  }
  layout(): void {}
  paint(canvas: Canvas): void {
    this.use();
    canvas.commands.push(`text ${this.text}`);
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
  private draw(name: string, paint: Paint): void {
    paint.use();
    this.commands.push(name);
  }
  drawLine(_x0: number, _y0: number, _x1: number, _y1: number, p: Paint): void {
    this.draw('line', p);
  }
  drawRRect(_r: unknown, p: Paint): void {
    this.draw('rrect', p);
  }
  drawCircle(_x: number, _y: number, _r: number, p: Paint): void {
    this.draw('circle', p);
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
  Color: (css: string) => css,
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
