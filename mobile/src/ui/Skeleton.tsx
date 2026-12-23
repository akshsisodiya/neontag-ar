import { StyleSheet, View } from 'react-native';
import type { Bone } from './poseOverlay';

const THICKNESS = 2;

/** Lines as plain views: no drawing library is needed for this. */
export function Skeleton({ bones, ink, opacity = 0.85 }: { bones: readonly Bone[]; ink: string; opacity?: number }) {
  return (
    <>
      {bones.map((b) => (
        <View
          key={b.key}
          style={[
            styles.line,
            {
              left: b.x - b.length / 2,
              top: b.y - THICKNESS / 2,
              width: b.length,
              backgroundColor: ink,
              opacity,
              transform: [{ rotate: `${b.angle}rad` }],
            },
          ]}
        />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  line: { position: 'absolute', height: THICKNESS, borderRadius: THICKNESS / 2 },
});
