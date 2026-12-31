import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Ctx, LobbyPictures } from '../../draw/lobbyPictures';
import { StillCanvas } from '../../draw/StillCanvas';
import { qrGeometry } from '../../logic';

/** Dark on light with a quiet edge, whatever the theme: what cameras read best. */
export function QrCode({ pictures, text, size, label }: { pictures: LobbyPictures | null; text: string; size: number; label: string }) {
  const paint = useMemo(() => {
    const { size: modules, d } = qrGeometry(text);
    // "M3 2h7v1h-7z": the dark runs of each row.
    const runs = [...d.matchAll(/M(\d+) (\d+)h(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as const);
    return (ctx: Ctx, w: number): boolean => {
      const k = w / modules;
      ctx.fillStyle = '#0b0d0e';
      ctx.beginPath();
      // A little overlap: no light seams between the rows.
      for (const [x, y, n] of runs) ctx.rect(x * k, y * k, n * k, k + 0.15);
      ctx.fill();
      return false;
    };
  }, [text]);
  return (
    <View style={[styles.box, { width: size, height: size }]} accessible accessibilityRole="image" accessibilityLabel={label} testID="lobby-qr-code">
      <StillCanvas pictures={pictures} paint={paint} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { backgroundColor: '#e9ecee', borderRadius: 8, overflow: 'hidden' } });
