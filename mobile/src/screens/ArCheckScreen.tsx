// Shows what the phone sees: the camera, everybody it follows, and how fast the detection runs.

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { useArSession } from '../app/useArSession';
import { Tracker, Viewport, type VisionStats } from '../logic';
import { color, radius } from '../theme/tokens';
import { ArStage } from '../ui/ArStage';
import { Skeleton } from '../ui/Skeleton';
import { T } from '../ui/components';
import { personOverlays, type PersonOverlay } from '../ui/poseOverlay';

const STATS_MS = 500;
const NOBODY: PersonOverlay[] = [];

export function ArCheckScreen() {
  const app = useApp();
  const { camera, vision, settings } = app.services;
  const session = useArSession(app.services, 'environment');
  const [people, setPeople] = useState<PersonOverlay[]>(NOBODY);
  const [stats, setStats] = useState<VisionStats | null>(null);
  const size = useRef({ w: 0, h: 0 });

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

  const onSize = useCallback((w: number, h: number) => {
    size.current = { w, h };
  }, []);

  return (
    <ArStage
      session={session}
      title="AR check"
      onBack={() => app.navigate({ name: 'home' })}
      onSize={onSize}
      testID="screen-archeck"
      overlay={people.map((p) => (
        <Person key={p.id} person={p} />
      ))}>
      <View style={styles.bottom} pointerEvents="none">
        <View style={styles.panel} testID="ar-stats">
          <T variant="strong">{people.length === 0 ? 'Nobody in view' : people.length === 1 ? '1 person in view' : `${people.length} people in view`}</T>
          <T variant="note" style={styles.numbers}>
            {stats
              ? `${stats.fps.toFixed(0)} fps · ${stats.latencyMs.toFixed(0)} ms behind · detection ${stats.inferenceMs.toFixed(0)} ms · ${settings.model === 'full' ? 'Full' : 'Lite'} model`
              : 'Measuring…'}
          </T>
        </View>
      </View>
    </ArStage>
  );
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
  bottom: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-start' },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 8 },
  numbers: { fontVariant: ['tabular-nums'] },
  box: { position: 'absolute', borderWidth: 1, borderColor: color.accent, borderRadius: radius.sm },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: color.hudPanel, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
  labelText: { color: color.text },
  swatch: { width: 10, height: 10, borderRadius: 3, borderWidth: 1, borderColor: color.line3 },
});
