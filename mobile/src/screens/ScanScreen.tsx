// Outfit scan (SPEC §5.8): the web app's ScanGuide asks for front, side, back and other side and joins the pictures. The player stands 2 to
// 3 m away, so there is one instruction in very large letters, and a sound for each finished side: from behind nobody sees the phone.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import { useArSession } from '../app/useArSession';
import {
  ScanGuide as Guide,
  Steady,
  Viewport,
  decodeOutfit,
  outfitColours,
  qualityBars,
  qualityHint,
  scanInstruction,
  type ScanState,
  type SignatureResult,
} from '../logic';
import { color, font } from '../theme/tokens';
import { ArStage } from '../ui/ArStage';
import { OutfitStrip, ScanGuide, ScanSides } from '../ui/ScanGuide';
import { Skeleton } from '../ui/Skeleton';
import { Button, LiveText, MAX_FONT_SCALE, T } from '../ui/components';
import { Appear, Flash } from '../ui/motion';
import { skeleton, type Bone } from '../ui/poseOverlay';

const QUALITY_STEPS = [1, 2, 3, 4];
/** Another instruction has to hold this long (ms) before it is shown: one bad picture is no reason to confuse the player. */
const HOLD_MS = 300;
/** A frame around the picture: this side is done. */
const FLASH_MS = 900;

interface Progress {
  state: ScanState;
  say: string;
  bones: Bone[];
}
interface Finished {
  scan: SignatureResult;
  allSides: boolean;
}
const begin = (state: ScanState): Progress => ({ state, say: scanInstruction(state), bones: [] });

const ink = ({ problem, turned }: ScanState): string => (problem ? color.warn : turned ? color.ok : color.accent);

export function ScanScreen() {
  const app = useApp();
  const { camera, vision, sfx, settings } = app.services;
  const session = useArSession(app.services, 'user');
  // Kept while the camera pauses; another camera sees other colours, so it begins a new scan.
  const [guide] = useState(() => new Guide());
  const [progress, setProgress] = useState<Progress>(() => begin(guide.state));
  const [result, setResult] = useState<Finished | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const [picture, setPicture] = useState({ w: 0, h: 0 });
  const layout = usePanel();
  const scanning = session.running && !result;

  const restart = useCallback((): void => {
    guide.reset();
    setResult(null);
    setProgress(begin(guide.state));
  }, [guide]);

  /** All sides are done, or the player does not want to turn any further. */
  const finish = useCallback((): void => {
    const scan = guide.result();
    // Pictures without any colour (should not happen).
    if (!scan) return restart();
    // Nothing left to analyse while the player decides.
    vision.stop();
    sfx.play('scan_done');
    setResult({ scan, allSides: guide.state.complete });
  }, [guide, restart, vision, sfx]);

  useEffect(() => {
    if (!scanning) return;
    const viewport = new Viewport();
    const say = new Steady(scanInstruction(guide.state), HOLD_MS);
    const off = vision.onFrame((f) => {
      const { w, h } = size.current;
      // The frame size can change with the way the phone is held.
      viewport.configure({ screenW: w, screenH: h, videoW: f.videoWidth, videoH: f.videoHeight, zoom: 1, mirror: camera.facing === 'user' });
      const before = guide.state.sides;
      const state = guide.add(f);
      if (state.done) return finish();
      const next = state.sides !== before;
      if (state.sides > before) sfx.play('ui_join');
      setProgress({ state, say: say.offer(scanInstruction(state), f.captureTime, next), bones: state.pose ? skeleton(state.pose.landmarks, viewport) : [] });
    });
    vision.start();
    return off;
  }, [camera, guide, vision, sfx, scanning, finish]);

  // The host has started the match, which takes this screen away.
  useEffect(() => () => {
    if (app.route.name === 'match') app.keepScan(guide);
  }, [app, guide]);

  const onSize = useCallback((w: number, h: number) => {
    size.current = { w, h };
    setPicture({ w, h });
  }, []);
  const { state, bones, say } = progress;
  const { sides } = state;

  return (
    <ArStage
      session={{
        ...session,
        flip: () => {
          restart();
          session.flip();
        },
      }}
      title="Outfit scan"
      onBack={() => app.back()}
      onSize={onSize}
      testID="screen-scan"
      overlay={
        result ? null : (
          <>
            {bones.length > 0 ? <Skeleton bones={bones} ink={ink(state)} /> : <ScanGuide w={picture.w} h={picture.h} ink={ink(state)} />}
            {sides > 0 ? <Flash key={sides} ms={FLASH_MS} style={styles.flash} /> : null}
          </>
        )
      }>
      <View style={styles.place} pointerEvents="box-none">
        {result ? (
          <Result
            {...result}
            {...layout}
            onSave={() => {
              if (app.saveOutfit(result.scan)) app.back();
            }}
            onAgain={restart}
          />
        ) : (
          <View style={[styles.panel, layout.panel]} testID="scan-progress">
            <LiveText maxFontSizeMultiplier={1} style={[styles.instruction, layout.text, state.problem !== null && state.problem !== 'hold_still' && { color: color.warn }]} testID="scan-instruction">
              {say}
            </LiveText>
            <ScanSides taken={state.taken} step={state.step} />
            <T variant="note" maxFontSizeMultiplier={layout.low ? 1.1 : MAX_FONT_SCALE} style={styles.hint}>
              {state.canFinish
                ? settings.muted
                  ? 'The frame lights up when to turn again.'
                  : 'A sound tells you when to turn again.'
                : session.facing === 'user'
                  ? 'Prop the phone up 2–3 m away, so that you are in view down to the knees.'
                  : 'Let a friend point this camera at you from 2–3 m away, down to the knees.'}
            </T>
            {state.canFinish ? <Button label="Finish now" accessibilityLabel="Finish now, without the other sides" icon="check" variant="accent" onPress={finish} testID="scan-finish" /> : null}
          </View>
        )}
      </View>
    </ArStage>
  );
}

interface PanelLayout {
  panel: ViewStyle;
  text: TextStyle;
  /** Little height: the panel must not reach the button that goes back. */
  low: boolean;
}

/** Beside the person when the phone lies on its side, below when it stands upright. The letters are as large as the place allows. */
function usePanel(): PanelLayout {
  const { width, height } = useWindowDimensions();
  const { left, right, top, bottom } = useSafeAreaInsets();
  const upright = height > width;
  // The person in the middle takes about half the height.
  const w = upright ? width - 32 - left - right : Math.max(184, Math.min(330, width / 2 - Math.max(16, left) - height * 0.24));
  const free = height - top - bottom;
  const low = !upright && free < 350;
  // Sideways the longest one takes three lines ("back to the", "until your"), above about 200 of sides, hint, button and top bar.
  const fontSize = Math.round(upright ? Math.min(46, w / 8.5) : Math.min(46, (w - 28) / 5.6, (free - 206) / 3.3));
  const lineHeight = Math.round(fontSize * 1.1);
  // Always room for the longest one, so that nothing jumps.
  return { low, panel: { width: w, ...(low ? { gap: 8, paddingVertical: 9 } : null) }, text: { fontSize, lineHeight, minHeight: lineHeight * (upright ? 2 : 3) } };
}

function Result({ scan, allSides, panel, low, onSave, onAgain }: Finished & PanelLayout & { onSave(): void; onAgain(): void }) {
  const colours = useMemo(() => {
    const outfit = scan.outfit === null ? null : decodeOutfit(scan.outfit);
    const c = outfit && outfitColours(outfit);
    return c && c.top.length > 0 ? c : { top: [{ colour: scan.swatch, share: 1 }], legs: [] };
  }, [scan]);
  const button = low ? styles.buttonLow : styles.button;
  const hint = qualityHint(scan);
  const tone = hint.good ? color.accent : color.warn;
  return (
    <Appear way="pop" style={[styles.panel, panel]} testID="scan-result">
      <View style={styles.head}>
        <LiveText style={[styles.status, !hint.good && { color: color.warn }]}>{hint.text}</LiveText>
        <View style={styles.meter} accessible accessibilityLabel={`Scan quality ${qualityBars(scan.quality)} of 4`}>
          {QUALITY_STEPS.map((n) => (
            <View key={n} style={[styles.step, n <= qualityBars(scan.quality) && { backgroundColor: tone }]} />
          ))}
        </View>
      </View>
      <OutfitStrip label="Top" colours={colours.top} />
      <OutfitStrip label="Legs" colours={colours.legs} />
      {allSides ? null : (
        <T variant="note" maxFontSizeMultiplier={low ? 1.1 : MAX_FONT_SCALE} style={styles.hint} testID="scan-not-all">
          Not all sides are scanned. All four work better.
        </T>
      )}
      <View style={styles.buttons}>
        <Button label="Save" icon={low ? undefined : 'check'} variant="primary" style={button} testID="scan-save" onPress={onSave} />
        <Button label="Rescan" icon={low ? undefined : 'hudReload'} style={[styles.again, button]} testID="scan-again" onPress={onAgain} />
      </View>
    </Appear>
  );
}

const styles = StyleSheet.create({
  flash: { ...StyleSheet.absoluteFill, borderWidth: 8, borderColor: color.ok },
  place: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-start' },
  panel: { gap: 12, backgroundColor: 'rgba(12, 14, 16, 0.8)', borderColor: color.hudBorder, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12 },
  instruction: { color: color.text, fontFamily: font.display },
  hint: { lineHeight: 16 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  status: { flexShrink: 1, color: color.text, fontFamily: font.display, fontSize: 15, lineHeight: 19 },
  meter: { flexDirection: 'row', gap: 3 },
  step: { width: 16, height: 3, borderRadius: 2, backgroundColor: 'rgba(255, 255, 255, 0.14)' },
  /** One under the other where both do not fit. */
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { flexGrow: 1, flexBasis: 110 },
  buttonLow: { flexGrow: 1, flexBasis: 60, paddingHorizontal: 6 },
  again: { borderColor: 'rgba(255, 255, 255, 0.18)' },
});
