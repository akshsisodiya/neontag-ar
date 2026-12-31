// The native Skia view in the preview: a canvas that real Skia (WebAssembly) draws on at once. The library's own web view draws a moment
// later, when the app has already freed the picture, and needs WebGL.

import { useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { device } from '../device';

interface NativePicture { ref: { clone(): PictureRef } }
interface PictureRef { delete(): void }
interface Surface { getCanvas(): { clear(c: Float32Array): void; save(): void; restore(): void; scale(x: number, y: number): void; drawPicture(p: unknown): void }; flush(): void; delete(): void }
interface Kit { MakeSWCanvasSurface(c: HTMLCanvasElement): Surface | null; TRANSPARENT: Float32Array }

const views = new Map<number, HTMLCanvasElement>();
/** What a view shows, not drawn yet: only the last picture before a screenshot is worth the time. */
const waiting = new Map<number, PictureRef>();
let nextId = 1;

function draw(canvas: HTMLCanvasElement, picture: PictureRef): void {
  const kit = (globalThis as unknown as { CanvasKit: Kit }).CanvasKit;
  const dpr = window.devicePixelRatio;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  const surface = kit.MakeSWCanvasSurface(canvas);
  if (!surface) throw new Error('no drawing surface');
  const to = surface.getCanvas();
  to.clear(kit.TRANSPARENT);
  to.save();
  to.scale(dpr, dpr);
  to.drawPicture(picture);
  to.restore();
  surface.flush();
  surface.delete();
}

Object.assign(globalThis, {
  SkiaViewApi: {
    setJsiProperty(id: number, name: string, picture: NativePicture) {
      if (name !== 'picture') return;
      waiting.get(id)?.delete();
      // The app frees its own reference right away.
      waiting.set(id, picture.ref.clone());
      if (device.drawing) drawViews();
    },
  },
});

export function drawViews(): void {
  for (const [id, picture] of waiting) {
    const canvas = views.get(id);
    if (canvas) draw(canvas, picture);
    picture.delete();
  }
  waiting.clear();
}

export function SkiaPictureView({ ref }: { ref?: Ref<{ nativeId: number }> }) {
  const nativeId = useMemo(() => nextId++, []);
  const canvas = useRef<HTMLCanvasElement>(null);
  useImperativeHandle(ref, () => ({ nativeId }), [nativeId]);
  return (
    <canvas
      ref={(el) => {
        canvas.current = el;
        if (el) views.set(nativeId, el);
        else views.delete(nativeId);
      }}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
    />
  );
}
