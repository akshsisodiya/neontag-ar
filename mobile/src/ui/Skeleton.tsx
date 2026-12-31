import { StyleSheet, View } from 'react-native';
import type { Bone } from './poseOverlay';

interface SkeletonProps {
  bones: readonly Bone[];
  ink: string;
  opacity?: number;
  thickness?: number;
}

/** Lines as plain views: no drawing library is needed for this. */
export function Skeleton({ bones, ink, opacity = 0.85, thickness = 2 }: SkeletonProps) {
  return (
    <>
      {bones.map((b) => (
        <View
          key={b.key}
          style={[
            styles.line,
            {
              left: b.x - b.length / 2,
              top: b.y - thickness / 2,
              width: b.length,
              height: thickness,
              borderRadius: thickness / 2,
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
  line: { position: 'absolute' },
});
