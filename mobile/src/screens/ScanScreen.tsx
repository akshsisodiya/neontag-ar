// Outfit scan (SPEC §5.8): the web app's Calibration guides the player and averages the outfit colours.

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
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
import { color, radius } from '../theme/tokens';
import { ArStage } from '../ui/ArStage';
import { Skeleton } from '../ui/Skeleton';
import { Button, LiveText, T } from '../ui/components';
import { skeleton, type Bone } from '../ui/poseOverlay';

const QUALITY_STEPS = [1, 2, 3, 4];

interface Progress {
  status: CalibrationStatus;
  fraction: number;
  bones: Bone[];
}
const START: Progress = { status: 'no_person', fraction: 0, bones: [] };

export function ScanScreen() {
  const app = useApp();
  const { camera, vision } = app.services;
  const session = useArSession(app.services, 'user');
  const [progress, setProgress] = useState<Progress>(START);
  const [result, setResult] = useState<SignatureResult | null>(null);
  const size = useRef({ w: 0, h: 0 });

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
      setProgress({ status: p.status, fraction: p.fraction, bones: p.pose ? skeleton(p.pose.landmarks, viewport) : [] });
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
          <Skeleton bones={progress.bones} ink={ink} />
        ) : (
          <View style={styles.guide}>
            <View style={[styles.guideHead, { borderColor: ink }]} />
            <View style={[styles.guideBody, { borderColor: ink }]} />
          </View>
        )
      }>
      <View style={styles.bottom} pointerEvents="box-none">
        {result ? (
          <View style={styles.panel} testID="scan-result">
            <View style={styles.row}>
              <View style={[styles.swatch, { backgroundColor: result.swatch }]} />
              <View style={styles.fill}>
                <T variant="kicker">Your outfit colour</T>
                <T variant="strong">{qualityHint(result.quality).text}</T>
                <View style={styles.meter} accessible accessibilityLabel={`Scan quality ${qualityBars(result.quality)} of 4`}>
                  {QUALITY_STEPS.map((n) => (
                    <View key={n} style={[styles.step, n <= qualityBars(result.quality) && { backgroundColor: qualityHint(result.quality).good ? color.accent : color.warn }]} />
                  ))}
                </View>
              </View>
            </View>
            <View style={styles.row}>
              <Button
                label="Save"
                icon="check"
                variant="primary"
                style={styles.fill}
                testID="scan-save"
                onPress={() => {
                  if (app.saveOutfit(result)) leave();
                }}
              />
              <Button label="Rescan" icon="shirt" style={styles.fill} testID="scan-again" onPress={() => setResult(null)} />
            </View>
          </View>
        ) : (
          <View style={styles.panel} testID="scan-progress">
            <LiveText variant="heading">{calibrationPrompt(progress.status)}</LiveText>
            <View
              style={styles.track}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Scan progress"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.fraction * 100) }}>
              <View style={[styles.trackFill, { width: `${Math.round(progress.fraction * 100)}%`, backgroundColor: ink }]} />
            </View>
            <T variant="note">
              {facing === 'user'
                ? 'Prop the phone up 2–3 m away so your top and trousers are in view.'
                : 'Let a friend point this camera at you from 2–3 m away.'}
            </T>
          </View>
        )}
      </View>
    </ArStage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  bottom: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-start' },
  panel: { width: 300, gap: 10, backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: radius.lg, padding: 14 },
  swatch: { width: 52, height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.line3 },
  meter: { flexDirection: 'row', gap: 4, marginTop: 6 },
  step: { width: 20, height: 4, borderRadius: 2, backgroundColor: color.line3 },
  track: { height: 6, borderRadius: 3, backgroundColor: color.line3, overflow: 'hidden' },
  trackFill: { height: 6 },
  guide: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, opacity: 0.7 },
  guideHead: { width: 64, height: 72, borderRadius: 36, borderWidth: 1.5, borderStyle: 'dashed' },
  guideBody: { width: 150, height: 170, borderRadius: 30, borderWidth: 1.5, borderStyle: 'dashed' },
});
