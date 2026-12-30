// A Skia view that is drawn anew only when something has changed, unlike GameCanvas: the lobby's stage, characters and QR code.

import { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import type { Ctx, LobbyPictures } from './lobbyPictures';
import { showPicture } from './skia';
import { ScreenCanvas } from './skiaCanvas';

/** After an error it tries again after these times (ms); then without pictures. */
const AGAIN_MS = [300, 1000, 3000];

interface StillCanvasProps {
  pictures: LobbyPictures | null;
  /** In dp. A new function is drawn at once. True: another frame, please. */
  paint(ctx: Ctx, w: number, h: number, now: number): boolean;
  testID?: string;
}

export function StillCanvas({ pictures, paint, testID }: StillCanvasProps) {
  type View = InstanceType<LobbyPictures['native']['skia']['SkiaPictureView']>;
  const view = useRef<View>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [screen, setScreen] = useState<ScreenCanvas | null>(null);
  useEffect(() => setScreen(pictures ? new ScreenCanvas(pictures.native) : null), [pictures]);

  useEffect(() => {
    if (!pictures || !screen || size.w <= 0 || size.h <= 0) return;
    let request = 0;
    let errors = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const draw = (): void => {
      request = 0;
      if (!view.current || pictures.disposed) return;
      pictures.nextFrame();
      const recorder = pictures.native.skia.Skia.PictureRecorder();
      let again = false;
      try {
        screen.begin(recorder.beginRecording());
        again = paint(screen.getContext('2d') as unknown as Ctx, size.w, size.h, performance.now()) || pictures.deferred;
        screen.end();
        const picture = recorder.finishRecordingAsPicture();
        showPicture(view.current.nativeId, picture);
        picture.dispose();
        errors = 0;
      } catch (e) {
        // The words and buttons around it work without the picture.
        console.warn('The lobby cannot be drawn', e);
        again = false;
        if (errors <= AGAIN_MS.length && !pictures.disposed) {
          // The last time without pictures.
          if (errors === AGAIN_MS.length) pictures.plain = true;
          clearTimeout(retry);
          retry = setTimeout(ask, AGAIN_MS[Math.min(errors, AGAIN_MS.length - 1)]);
          errors++;
        }
      } finally {
        recorder.dispose();
      }
      if (again) ask();
    };
    const ask = (): void => {
      if (request === 0) request = requestAnimationFrame(draw);
    };
    draw();
    const off = pictures.onChange(ask);
    // The system may have taken the view's surface away in the meantime.
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') ask();
    });
    return () => {
      off();
      app.remove();
      clearTimeout(retry);
      if (request !== 0) cancelAnimationFrame(request);
    };
  }, [pictures, screen, paint, size]);

  const Native = pictures?.native.skia.SkiaPictureView;
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={({ nativeEvent: { layout } }) => setSize((s) => (s.w === layout.width && s.h === layout.height ? s : { w: layout.width, h: layout.height }))}
      testID={testID}>
      {Native ? <Native ref={view} style={StyleSheet.absoluteFill} pointerEvents="none" /> : null}
    </View>
  );
}
