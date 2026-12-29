// A transparent canvas above the camera picture that is drawn anew in every frame, without React: the drawing commands are recorded into
// a picture on the JS thread and handed to the native view (ADR-0048).

import { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { FrameStats } from './frameStats';
import { loadSkia, showPicture, type SkCanvas, type SkiaModule } from './skia';

/** Draws the frames of one GameCanvas and owns the native objects (paints, texts) it needs for that. */
export interface Painter {
  /** `w` and `h` in dp, `now` on the performance.now() clock. The canvas is empty and valid only during the call. */
  paint(canvas: SkCanvas, w: number, h: number, now: number): void;
  dispose(): void;
}

interface GameCanvasProps {
  /** Must keep its identity: a new function starts a new painter. When it throws, it frees first what it had already made. */
  createPainter(skia: SkiaModule): Painter;
  stats?: FrameStats;
  /** The library is missing or drawing failed. The canvas stays empty from then on. Must keep its identity. */
  onError?(error: unknown): void;
  testID?: string;
}

export const GameCanvas = memo(function GameCanvas({ createPainter, stats, onError, testID }: GameCanvasProps) {
  const [skia, setSkia] = useState<SkiaModule | null>(null);
  const view = useRef<InstanceType<SkiaModule['SkiaPictureView']>>(null);
  const size = useRef({ w: 0, h: 0 });

  useEffect(() => {
    try {
      setSkia(loadSkia());
    } catch (e) {
      onError?.(e);
    }
  }, [onError]);

  useEffect(() => (skia ? startLoop(skia, createPainter, view, size.current, stats, onError) : undefined), [skia, createPainter, stats, onError]);

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      onLayout={({ nativeEvent: { layout } }) => {
        size.current.w = layout.width;
        size.current.h = layout.height;
      }}
      testID={testID}>
      {skia ? <skia.SkiaPictureView ref={view} style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
    </View>
  );
});

/** Draws until the returned function is called or a frame fails. */
function startLoop(
  skia: SkiaModule,
  createPainter: GameCanvasProps['createPainter'],
  view: { readonly current: { readonly nativeId: number } | null },
  size: { readonly w: number; readonly h: number },
  stats: FrameStats | undefined,
  onError: GameCanvasProps['onError'],
): () => void {
  let request = 0;
  let stopped = false;
  let painter: Painter | null = null;
  let recorder: ReturnType<SkiaModule['Skia']['PictureRecorder']> | null = null;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(request);
    painter?.dispose();
    recorder?.dispose();
  };
  // An error thrown in an animation frame would end a release build.
  const guarded = (work: () => void): void => {
    try {
      work();
    } catch (e) {
      stop();
      onError?.(e);
    }
  };

  const frame = (): void => {
    request = requestAnimationFrame(tick);
    if (!view.current || !painter || !recorder || size.w <= 0 || size.h <= 0) return;
    const start = performance.now();
    painter.paint(recorder.beginRecording(), size.w, size.h, start);
    const picture = recorder.finishRecordingAsPicture();
    // Also asks the native view to redraw, and the view keeps its own reference: free ours now instead of waiting for the garbage
    // collector, which does not know how large pictures are.
    showPicture(view.current.nativeId, picture);
    picture.dispose();
    stats?.add(start, performance.now() - start);
  };
  const tick = (): void => guarded(frame);

  guarded(() => {
    painter = createPainter(skia);
    recorder = skia.Skia.PictureRecorder();
    request = requestAnimationFrame(tick);
  });
  return stop;
}
