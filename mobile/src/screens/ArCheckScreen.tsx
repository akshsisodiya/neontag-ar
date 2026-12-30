// For testers, under Settings > Advanced. Shows what the phone sees: the camera, everybody it follows, and how fast the detection runs. The drawing test puts about the load of a
// match on top, to measure the drawing library on real phones (ADR-0048).

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { useArSession } from '../app/useArSession';
import { FrameStats, type FrameSummary } from '../draw/frameStats';
import { GameCanvas } from '../draw/GameCanvas';
import { GraphicsNote } from '../draw/GraphicsNote';
import { createTestLoad } from '../draw/testLoad';
import { PhoneMotion, Tracker, Viewport, type MotionReading, type VisionStats } from '../logic';
import { color, radius } from '../theme/tokens';
import { ArStage } from '../ui/ArStage';
import { Skeleton } from '../ui/Skeleton';
import { Button, T } from '../ui/components';
import { personOverlays, type PersonOverlay } from '../ui/poseOverlay';

const STATS_MS = 500;
const MOTION_MS = 200;
const NOBODY: PersonOverlay[] = [];

export function ArCheckScreen() {
  const app = useApp();
  const { camera, vision, settings } = app.services;
  const session = useArSession(app.services, 'environment');
  const [people, setPeople] = useState<PersonOverlay[]>(NOBODY);
  const [stats, setStats] = useState<VisionStats | null>(null);
  const size = useRef({ w: 0, h: 0 });
  const [drawing, setDrawing] = useState(false);
  const [drawError, setDrawError] = useState(false);
  const [drawn, setDrawn] = useState<FrameSummary | null>(null);
  const [frames] = useState(() => new FrameStats());

  const { facing, running } = session;
  useEffect(() => {
    const tracker = new Tracker();
    const viewport = new Viewport();
    const off = vision.onFrame((frame) => {
      tracker.update(frame);
      const { w, h } = size.current;
      if (w === 0 || h === 0) return;
      viewport.configure({ screenW: w, screenH: h, videoW: frame.videoWidth, videoH: frame.videoHeight, zoom: 1, mirror: camera.facing === 'user' });
      setPeople(personOverlays(tracker.tracks(performance.now()), viewport));
    });
    return () => {
      off();
      setPeople(NOBODY);
    };
    // A new camera or a pause is a new scene.
  }, [camera, vision, facing, running]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setStats({ ...vision.stats }), STATS_MS);
    return () => {
      clearInterval(timer);
      setStats(null);
    };
  }, [vision, running]);

  useEffect(() => {
    if (!running || !drawing) return;
    frames.reset();
    const timer = setInterval(() => setDrawn(frames.take()), STATS_MS);
    return () => {
      clearInterval(timer);
      setDrawn(null);
      // The next canvas tries again.
      setDrawError(false);
    };
  }, [frames, running, drawing]);

  const onDrawError = useCallback((e: unknown) => {
    console.warn('Drawing test failed', e);
    setDrawError(true);
  }, []);

  const onSize = useCallback((w: number, h: number) => {
    size.current = { w, h };
  }, []);

  return (
    <ArStage
      session={session}
      title="AR check"
      onBack={() => app.back()}
      onSize={onSize}
      testID="screen-archeck"
      overlay={
        <>
          {people.map((p) => (
            <Person key={p.id} person={p} />
          ))}
          {drawing ? <GameCanvas createPainter={createTestLoad} stats={frames} onError={onDrawError} testID="ar-drawing" /> : null}
        </>
      }>
      <View style={styles.bottom} pointerEvents="box-none">
        <View style={styles.panel} pointerEvents="none" testID="ar-stats">
          <T variant="strong">{people.length === 0 ? 'Nobody in view' : people.length === 1 ? '1 person in view' : `${people.length} people in view`}</T>
          <T variant="note" style={styles.numbers}>
            {stats
              ? `${stats.fps.toFixed(0)} fps · ${stats.latencyMs.toFixed(0)} ms behind · detection ${stats.inferenceMs.toFixed(0)} ms · ${settings.model === 'full' ? 'Full' : 'Lite'} model`
              : 'Measuring…'}
          </T>
          <MotionLine />
          <GraphicsNote />
          {drawing ? (
            <T variant="note" style={styles.numbers} testID="ar-drawing-stats">
              {drawError
                ? 'Drawing does not work on this phone'
                : drawn
                  ? `Drawing ${drawn.fps.toFixed(0)} fps · slowest ${drawn.worstGapMs.toFixed(0)} ms · ${drawn.recordMs.toFixed(1)} ms per frame`
                  : 'Measuring the drawing…'}
            </T>
          ) : null}
        </View>
        <Button label="Drawing test" variant="panel" selected={drawing} onPress={() => setDrawing((on) => !on)} testID="ar-drawing-toggle" />
      </View>
    </ArStage>
  );
}

/** Turn, tilt and roll of the phone, to check the directions on real phones: turning to the right has to raise the turn. Nothing is sent. */
function MotionLine() {
  const { motion } = useApp().services;
  const [text, setText] = useState('Motion: waiting…');
  useEffect(() => {
    const phone = new PhoneMotion(motion);
    const off = phone.listen(motion);
    motion.start();
    const timer = setInterval(() => {
      const { state } = motion;
      const r = state === 'active' ? phone.read(performance.now()) : null;
      setText(r ? motionText(r) : state === 'unavailable' ? 'No motion sensor' : 'Motion: waiting…');
    }, MOTION_MS);
    return () => {
      clearInterval(timer);
      off();
      motion.stop();
    };
  }, [motion]);
  return (
    <T variant="note" style={styles.numbers} testID="ar-motion">
      {text}
    </T>
  );
}

const turn = (deg: number): string => `${(Math.round(deg) + 360) % 360}°`;

function motionText(r: MotionReading): string {
  return `Turn ${turn(r.yaw)} · tilt ${r.pitch.toFixed(0)}° · roll ${r.roll.toFixed(0)}° · ${r.heading === null ? 'no compass' : `compass ${turn(r.heading)}`}`;
}

function Person({ person: p }: { person: PersonOverlay }) {
  return (
    <>
      <Skeleton bones={p.bones} ink={color.accent} opacity={p.alpha} />
      <View style={[styles.box, { left: p.box.x, top: p.box.y, width: p.box.w, height: p.box.h, opacity: p.alpha }]} testID="ar-person">
        <View style={styles.label}>
          <View style={[styles.swatch, p.swatch ? { backgroundColor: p.swatch } : null]} />
          <T variant="note" style={styles.labelText}>{`Person ${p.id}`}</T>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  bottom: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'flex-end', alignContent: 'flex-end' },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 2 },
  numbers: { fontVariant: ['tabular-nums'], color: color.text2 },
  box: { position: 'absolute', borderWidth: 1, borderColor: color.accent, borderRadius: radius.sm },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: color.hudPanel, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
  labelText: { color: color.text },
  swatch: { width: 10, height: 10, borderRadius: 3, borderWidth: 1, borderColor: color.line3 },
});
