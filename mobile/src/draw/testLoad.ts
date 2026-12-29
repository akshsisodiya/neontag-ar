// The drawing test of the AR check screen: about what a busy match draws, moving, on top of the camera. It is not the look of the match.

import { color } from '../theme/tokens';
import type { Painter } from './GameCanvas';
import type { SkCanvas, SkiaModule, SkRect } from './skia';

/** Names in several scripts, because players type them: the phone's own fonts have to fill in what one font lacks. */
export const TEST_NAMES = ['Asha', 'आशा', 'Zoë', '小林', 'Иван', 'سارة', 'Max 🔥', 'The longest name'] as const;
export const TEST_LINES = 30;

const PLATE_W = 104;
const PLATE_H = 34;
const BAR_H = 5;
const PAD = 7;

type Freeable = { dispose(): void };

export function createTestLoad(skia: SkiaModule): Painter {
  const owned: Freeable[] = [];
  const dispose = (): void => {
    for (const o of owned.splice(0)) o.dispose();
  };
  const own = <T extends Freeable>(o: T): T => {
    owned.push(o);
    return o;
  };
  try {
    return { paint: preparePaint(skia, own), dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

function preparePaint({ Skia, PaintStyle, FontWeight }: SkiaModule, own: <T extends Freeable>(o: T) => T): Painter['paint'] {
  const fill = (css: string) => {
    const p = own(Skia.Paint());
    p.setAntiAlias(true);
    p.setColor(Skia.Color(css));
    return p;
  };
  const stroke = (css: string, width: number) => {
    const p = fill(css);
    p.setStyle(PaintStyle.Stroke);
    p.setStrokeWidth(width);
    return p;
  };
  const panel = fill(color.hudPanel);
  const track = fill('rgba(255, 255, 255, 0.12)');
  const health = fill(color.text);
  const hairline = stroke('rgba(255, 255, 255, 0.12)', 1);
  const cross = stroke(color.text, 2);
  const ring = stroke(color.accent, 1.5);
  const tracer = stroke(color.accent, 2);
  const names = TEST_NAMES.map((name) => {
    const builder = Skia.ParagraphBuilder.Make({
      maxLines: 1,
      ellipsis: '…',
      textStyle: { color: Skia.Color(color.text), fontSize: 13, fontStyle: { weight: FontWeight.SemiBold } },
    });
    // On phones a builder has no dispose(), although the types say so: the garbage collector frees it.
    const text = own(builder.addText(name).build());
    text.layout(PLATE_W - 2 * PAD);
    return text;
  });

  // Changed for every shape instead of making new ones: the library copies the numbers.
  const rect: { -readonly [K in keyof SkRect]: SkRect[K] } = { x: 0, y: 0, width: 0, height: 0 };
  const rounded = { rect, rx: 0, ry: 0 };
  const box = (x: number, y: number, w: number, h: number, r: number): typeof rounded => {
    rect.x = x;
    rect.y = y;
    rect.width = w;
    rect.height = h;
    rounded.rx = rounded.ry = r;
    return rounded;
  };

  const plate = (canvas: SkCanvas, i: number, w: number, h: number, t: number): void => {
    // Two rows of four, each plate on its own small circle.
    const x = ((i % 4) + 0.5) * (w / 4) - PLATE_W / 2 + 14 * Math.cos(t * 1.3 + i);
    const y = (i < 4 ? 0.25 : 0.6) * h + 14 * Math.sin(t * 1.3 + i);
    const shape = box(x, y, PLATE_W, PLATE_H, 6);
    canvas.drawRRect(shape, panel);
    canvas.drawRRect(shape, hairline);
    names[i].paint(canvas, x + PAD, y + 5);
    const barW = PLATE_W - 2 * PAD;
    const barY = y + PLATE_H - PAD - BAR_H + 2;
    canvas.drawRRect(box(x + PAD, barY, barW, BAR_H, BAR_H / 2), track);
    canvas.drawRRect(box(x + PAD, barY, barW * (0.55 + 0.4 * Math.sin(t + i)), BAR_H, BAR_H / 2), health);
  };

  return (canvas, w, h, now) => {
    const t = now / 1000;
    const cx = w / 2;
    const cy = h / 2;
    for (let i = 0; i < TEST_LINES; i++) {
      const angle = (i / TEST_LINES) * 2 * Math.PI + t * 0.4;
      const from = 40 + 30 * (0.5 + 0.5 * Math.sin(t * 3 + i));
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      canvas.drawLine(cx + dx * from, cy + dy * from, cx + dx * (from + 60), cy + dy * (from + 60), tracer);
    }
    for (let i = 0; i < names.length; i++) plate(canvas, i, w, h, t);
    canvas.drawLine(cx - 16, cy, cx - 6, cy, cross);
    canvas.drawLine(cx + 6, cy, cx + 16, cy, cross);
    canvas.drawLine(cx, cy - 16, cx, cy - 6, cross);
    canvas.drawLine(cx, cy + 6, cx, cy + 16, cross);
    canvas.drawCircle(cx, cy, 22, ring);
  };
}
