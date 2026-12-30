// The outfit scan's pictures: where to stand, where the colour is read, and how far the scan is. As on the web (CalibrateScreen.ts), in
// plain views.

import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { color, font } from '../theme/tokens';
import { T } from './components';
import { bone, type Bone, type Frame } from './poseOverlay';
import { Skeleton } from './Skeleton';

const DASH = 9;
const STEP = 16;

/** A dashed person, about as large as somebody 2.5 m away. */
function guide(w: number, h: number): { dashes: Bone[]; frame: Frame } {
  const unit = Math.min(w * 0.55, h * 0.32);
  const cx = w / 2;
  const top = h * 0.16;
  const headR = unit * 0.16;
  const shoulderY = top + headR * 2 + unit * 0.12;
  const shoulder = unit * 0.36;
  const hipY = shoulderY + unit * 0.95;
  const hip = unit * 0.26;
  const footY = Math.min(h * 0.86, hipY + unit * 1.25);
  const dashes: Bone[] = [];
  const line = (x0: number, y0: number, x1: number, y1: number): void => {
    const length = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.round(length / STEP));
    const at = (d: number) => ({ x: x0 + ((x1 - x0) * d) / length, y: y0 + ((y1 - y0) * d) / length });
    for (let i = 0; i < n; i++) {
      const start = (i * length) / n + (length / n - DASH) / 2;
      dashes.push(bone(dashes.length, at(start), at(start + DASH)));
    }
  };
  const round = Math.max(8, Math.round((2 * Math.PI * headR) / STEP));
  for (let i = 0; i < round; i++) {
    const on = (a: number) => ({ x: cx + headR * Math.cos(a), y: top + headR + headR * Math.sin(a) });
    const a = (2 * Math.PI * i) / round;
    dashes.push(bone(dashes.length, on(a), on(a + DASH / headR)));
  }
  line(cx - shoulder, shoulderY, cx + shoulder, shoulderY);
  line(cx + shoulder, shoulderY, cx + hip, hipY);
  line(cx + hip, hipY, cx - hip, hipY);
  line(cx - hip, hipY, cx - shoulder, shoulderY);
  for (const side of [-1, 1]) {
    line(cx + side * hip * 0.8, hipY, cx + side * hip * 0.9, footY);
    line(cx + side * shoulder, shoulderY, cx + side * (shoulder + unit * 0.08), hipY);
  }
  const fw = shoulder * 1.1;
  return { dashes, frame: { x: cx - fw / 2, y: shoulderY + (hipY - shoulderY) * 0.18, w: fw, h: (hipY - shoulderY) * 0.5 } };
}

export const ScanGuide = memo(function ScanGuide({ w, h, ink }: { w: number; h: number; ink: string }) {
  if (w === 0 || h === 0) return null;
  const { dashes, frame } = guide(w, h);
  return (
    <View style={StyleSheet.absoluteFill} testID="scan-guide">
      {/* The dark line under it keeps it visible on a bright wall. */}
      <Skeleton bones={dashes} ink="#0c0e10" opacity={0.35} thickness={3.5} />
      <Skeleton bones={dashes} ink={ink} opacity={0.95} thickness={2.5} />
      <SampleFrame frame={frame} label />
    </View>
  );
});

/** White, with the corners in the accent colour. */
export function SampleFrame({ frame: { x, y, w, h }, label = false }: { frame: Frame; label?: boolean }) {
  const arm = Math.min(14, w / 3, h / 3);
  const corner = { width: arm, height: arm };
  return (
    <View style={[styles.frame, { left: x, top: y, width: w, height: h }]}>
      <View style={styles.dark} />
      <View style={styles.white} />
      <View style={[styles.corner, styles.topLeft, corner]} />
      <View style={[styles.corner, styles.topRight, corner]} />
      <View style={[styles.corner, styles.bottomLeft, corner]} />
      <View style={[styles.corner, styles.bottomRight, corner]} />
      {label ? <T style={styles.label}>SAMPLE</T> : null}
    </View>
  );
}

const TICKS = 28;

/** Per cent of the scan in a ring of ticks. */
export function ScanRing({ fraction, ink, size }: { fraction: number; ink: string; size: number }) {
  const percent = Math.round(fraction * 100);
  return (
    <View
      style={[styles.ring, { width: size, height: size }]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Scan progress"
      accessibilityValue={{ min: 0, max: 100, now: percent }}>
      {Array.from({ length: TICKS }, (_, i) => (
        <View
          key={i}
          style={[
            styles.tick,
            {
              left: size / 2 - 1.25,
              top: size / 2 - 3,
              backgroundColor: i < fraction * TICKS ? ink : 'rgba(255, 255, 255, 0.16)',
              transform: [{ rotate: `${(360 * i) / TICKS}deg` }, { translateY: 3 - size / 2 }],
            },
          ]}
        />
      ))}
      <T maxFontSizeMultiplier={1} style={styles.percent}>{`${percent}%`}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute' },
  dark: { ...StyleSheet.absoluteFill, borderRadius: 6, borderWidth: 3, borderColor: 'rgba(12, 14, 16, 0.32)' },
  white: { ...StyleSheet.absoluteFill, margin: 1, borderRadius: 5, borderWidth: 1, borderColor: 'rgba(241, 243, 244, 0.9)' },
  corner: { position: 'absolute', borderColor: color.accent },
  topLeft: { left: 0, top: 0, borderLeftWidth: 2, borderTopWidth: 2, borderTopLeftRadius: 6 },
  topRight: { right: 0, top: 0, borderRightWidth: 2, borderTopWidth: 2, borderTopRightRadius: 6 },
  bottomLeft: { left: 0, bottom: 0, borderLeftWidth: 2, borderBottomWidth: 2, borderBottomLeftRadius: 6 },
  bottomRight: { right: 0, bottom: 0, borderRightWidth: 2, borderBottomWidth: 2, borderBottomRightRadius: 6 },
  label: { position: 'absolute', left: -30, right: -30, top: '100%', marginTop: 5, textAlign: 'center', color: color.text, fontFamily: font.semibold, fontSize: 10, lineHeight: 13, letterSpacing: 1.4, textShadowColor: 'rgba(12, 14, 16, 0.7)', textShadowRadius: 3 },
  ring: { alignItems: 'center', justifyContent: 'center' },
  tick: { position: 'absolute', width: 2.5, height: 6, borderRadius: 1.25 },
  percent: { color: color.text, fontFamily: font.display, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'] },
});
