// The outfit scan's pictures: where to stand, which sides are done, and the colours that were read. Plain views.

import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import { DEFAULT_SCAN_OPTIONS, SCAN_STEPS, type OutfitColour, type ScanStep } from '../logic';
import { color, font } from '../theme/tokens';
import { T } from './components';
import { bone, type Bone } from './poseOverlay';
import { Skeleton } from './Skeleton';

const DASH = 9;
const STEP = 16;

/** A dashed person, about as large as somebody 2.5 m away. */
function guide(w: number, h: number): Bone[] {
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
  return dashes;
}

export const ScanGuide = memo(function ScanGuide({ w, h, ink }: { w: number; h: number; ink: string }) {
  if (w === 0 || h === 0) return null;
  const dashes = guide(w, h);
  return (
    <View style={StyleSheet.absoluteFill} testID="scan-guide">
      {/* The dark line under it keeps it visible on a bright wall. */}
      <Skeleton bones={dashes} ink="#0c0e10" opacity={0.35} thickness={3.5} />
      <Skeleton bones={dashes} ink={ink} opacity={0.95} thickness={2.5} />
    </View>
  );
});

const SIDES: Record<ScanStep, string> = { front: 'Front', side: 'Side', back: 'Back', other_side: 'Side' };

/** One bar for each side of the body. It fills with the pictures taken. */
export function ScanSides({ taken, step }: { taken: readonly number[]; step: ScanStep | null }) {
  const { perStep } = DEFAULT_SCAN_OPTIONS;
  const done = taken.filter((n) => n >= perStep).length;
  return (
    <View
      style={styles.sides}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`${done} of ${SCAN_STEPS.length} sides done`}
      accessibilityValue={{ min: 0, max: SCAN_STEPS.length, now: done }}
      testID="scan-sides">
      {SCAN_STEPS.map((s, i) => (
        <View key={s} style={styles.side}>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.round(Math.min(1, taken[i] / perStep) * 100)}%` }]} />
          </View>
          <T maxFontSizeMultiplier={1.1} numberOfLines={1} style={[styles.sideText, s === step && styles.sideNow, taken[i] >= perStep && styles.sideDone]}>
            {SIDES[s]}
          </T>
        </View>
      ))}
    </View>
  );
}

/** What was read of one part of the clothes: a strip with up to three colours, each as wide as its share. */
export function OutfitStrip({ label, colours }: { label: string; colours: readonly OutfitColour[] }) {
  if (colours.length === 0) return null;
  return (
    <View style={styles.part}>
      <T maxFontSizeMultiplier={1.1} style={styles.partText}>
        {label}
      </T>
      <View style={styles.strip} testID="scan-colours">
        {colours.map((c, i) => (
          <View key={i} style={{ flexGrow: c.share, flexBasis: 0, backgroundColor: c.colour }} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sides: { flexDirection: 'row', gap: 6 },
  side: { flex: 1, gap: 4 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: 'rgba(255, 255, 255, 0.16)' },
  fill: { height: 6, backgroundColor: color.accent },
  sideText: { textAlign: 'center', color: color.text3, fontFamily: font.medium, fontSize: 12, lineHeight: 15 },
  sideNow: { color: color.text, fontFamily: font.semibold },
  sideDone: { color: color.accent },
  part: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  partText: { width: 32, color: color.text3, fontFamily: font.medium, fontSize: 12, lineHeight: 15 },
  strip: { flex: 1, height: 22, flexDirection: 'row', borderRadius: 6, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.18)' },
});
