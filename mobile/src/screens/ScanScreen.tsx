// Outfit scan (SPEC §5.8): the web app's Calibration guides the player and averages the outfit colours.

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useApp } from '../app/AppContext';
import { useArSession } from '../app/useArSession';
import {
  Calibration,
  Viewport,
  calibrationColor,
  calibrationPrompt,
  qualityBars,
  qualityHint,
  type CalibrationStatus,
  type SignatureResult,
} from '../logic';
import { color, font } from '../theme/tokens';
import { ArStage } from '../ui/ArStage';
import { SampleFrame, ScanGuide, ScanRing } from '../ui/ScanGuide';
import { Skeleton } from '../ui/Skeleton';
import { Button, LiveText, T } from '../ui/components';
import { Appear } from '../ui/motion';
import { sampleFrame, skeleton, type Bone, type Frame } from '../ui/poseOverlay';

const QUALITY_STEPS = [1, 2, 3, 4];

interface Progress {
  status: CalibrationStatus;
  fraction: number;
  bones: Bone[];
  frame: Frame | null;
}
const START: Progress = { status: 'no_person', fraction: 0, bones: [], frame: null };

export function ScanScreen() {
  const app = useApp();
  const { camera, vision } = app.services;
  const session = useArSession(app.services, 'user');
  const [progress, setProgress] = useState<Progress>(START);
  const [result, setResult] = useState<SignatureResult | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const [picture, setPicture] = useState({ w: 0, h: 0 });
  // The guide stands in the middle: on narrow phones the panel is narrower, with the buttons on top of each other.
  const narrow = useWindowDimensions().width <= 720;

  const { facing, running } = session;
  const scanning = running && !result;
  useEffect(() => {
    if (!scanning) return;
    const cal = new Calibration();
    const viewport = new Viewport();
    let live = true;
    // The frame size can change with the way the phone is held; Calibration's progress does not carry it.
    const offFrame = vision.onFrame((f) => {
      const { w, h } = size.current;
      viewport.configure({ screenW: w, screenH: h, videoW: f.videoWidth, videoH: f.videoHeight, zoom: 1, mirror: camera.facing === 'user' });
    });
    const offProgress = cal.onProgress((p) => {
      setProgress({ status: p.status, fraction: p.fraction, bones: p.pose ? skeleton(p.pose.landmarks, viewport) : [], frame: p.pose ? sampleFrame(p.pose.landmarks, viewport) : null });
    });
    cal.start(vision);
    vision.start();
    cal.result().then(
      (r) => {
        if (!live) return;
        // Nothing left to analyse while the player decides.
        vision.stop();
        setResult(r);
      },
      // stop() below cancels the scan.
      () => undefined,
    );
    return () => {
      live = false;
      offFrame();
      offProgress();
      cal.stop();
      setProgress(START);
    };
    // Another camera is a new scan.
  }, [camera, vision, facing, scanning]);

  const onSize = useCallback((w: number, h: number) => {
    size.current = { w, h };
    setPicture({ w, h });
  }, []);
  const leave = (): void => {
    app.back();
  };
  const ink = calibrationColor(progress.status);

  return (
    <ArStage
      session={{
        ...session,
        flip: () => {
          setResult(null);
          session.flip();
        },
      }}
      title="Outfit scan"
      onBack={leave}
      onSize={onSize}
      testID="screen-scan"
      overlay={
        result ? null : progress.bones.length > 0 ? (
          <>
            <Skeleton bones={progress.bones} ink={ink} />
            {progress.frame ? <SampleFrame frame={progress.frame} /> : null}
          </>
        ) : (
          <ScanGuide w={picture.w} h={picture.h} ink={ink} />
        )
      }>
      <View style={styles.bottom} pointerEvents="box-none">
        {result ? (
          <Appear way="pop" style={[styles.panel, narrow && styles.panelNarrow]} testID="scan-result">
            <View style={styles.row}>
              <View style={[styles.swatch, { backgroundColor: result.swatch }]} />
              <View style={styles.texts}>
                <T variant="kicker" numberOfLines={1} style={narrow && styles.kickerNarrow}>
                  {narrow ? 'Outfit colour' : 'Your outfit colour'}
                </T>
                <T style={[styles.status, !qualityHint(result.quality).good && { color: color.warn }]}>{qualityHint(result.quality).text}</T>
                <View style={styles.meter} accessible accessibilityLabel={`Scan quality ${qualityBars(result.quality)} of 4`}>
                  {QUALITY_STEPS.map((n) => (
                    <View key={n} style={[styles.step, n <= qualityBars(result.quality) && { backgroundColor: qualityHint(result.quality).good ? color.accent : color.warn }]} />
                  ))}
                </View>
              </View>
            </View>
            <View style={narrow ? styles.stack : styles.buttons}>
              <Button
                label="Save"
                icon="check"
                variant="primary"
                style={!narrow && styles.fill}
                testID="scan-save"
                onPress={() => {
                  app.saveOutfit(result);
                  leave();
                }}
              />
              <Button label="Rescan" icon="hudReload" style={[styles.again, !narrow && styles.fill]} testID="scan-again" onPress={() => setResult(null)} />
            </View>
          </Appear>
        ) : (
          <View style={[styles.panel, styles.row, narrow && styles.panelNarrow]} testID="scan-progress">
            <ScanRing fraction={progress.fraction} ink={ink} size={narrow ? 48 : 58} />
            <View style={styles.texts}>
              <LiveText style={styles.status}>{calibrationPrompt(progress.status)}</LiveText>
              {narrow ? null : (
                <T variant="note" style={styles.hint}>
                  {facing === 'user' ? 'Prop the phone up 2–3 m away, top and trousers in view.' : 'Let a friend point this camera at you from 2–3 m away.'}
                </T>
              )}
            </View>
          </View>
        )}
      </View>
    </ArStage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  buttons: { flexDirection: 'row', gap: 8 },
  stack: { gap: 8 },
  bottom: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-start' },
  panel: { width: 312, gap: 12, backgroundColor: 'rgba(12, 14, 16, 0.8)', borderColor: color.hudBorder, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
  panelNarrow: { width: 206, gap: 10, paddingHorizontal: 10, paddingVertical: 10 },
  texts: { flex: 1, gap: 4 },
  status: { color: color.text, fontFamily: font.display, fontSize: 14, lineHeight: 18 },
  hint: { lineHeight: 16 },
  kickerNarrow: { fontSize: 9.5, letterSpacing: 0.9 },
  swatch: { width: 50, height: 50, borderRadius: 11, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.18)' },
  meter: { flexDirection: 'row', gap: 3, marginTop: 2 },
  step: { width: 16, height: 3, borderRadius: 2, backgroundColor: 'rgba(255, 255, 255, 0.14)' },
  again: { borderColor: 'rgba(255, 255, 255, 0.18)' },
});
