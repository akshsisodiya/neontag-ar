// The characters outside the stage: one in a sheet, and the heads to pick from.

import { useCallback, useState } from 'react';
import { PixelRatio, Pressable, StyleSheet, View } from 'react-native';
import type { Ctx, LobbyPictures } from '../../draw/lobbyPictures';
import { StillCanvas } from '../../draw/StillCanvas';
import { FIGURE_ASPECT, LOOKS, LOOK_COUNT, figureFor, type FigurePose } from '../../logic';
import { color } from '../../theme/tokens';
import { Icon } from '../../ui/Icon';

interface FigureProps {
  pictures: LobbyPictures | null;
  look: number;
  scanned: boolean;
  pose: FigurePose;
  swatch: string | null;
  offline?: boolean;
  /** Height of the picture as a part of the box, and how far its lower edge lies below the box's, in dp. */
  zoom?: number;
  below?: number;
  /** A light behind it: middle and radii as parts of the box, colours. */
  glow?: { at: number; rx: number; ry: number; from: string; to: string };
}

/** Fills the box around it. */
export function Figure({ pictures, look, scanned, pose, swatch, offline = false, zoom = 1, below = 0, glow }: FigureProps) {
  const paint = useCallback(
    (ctx: Ctx, w: number, h: number): boolean => {
      if (!pictures) return false;
      if (glow) {
        const { at, rx, ry, from, to } = glow;
        ctx.drawImage(pictures.spot(`glow${from}${to}`, [[0, from], [1, to]]), w / 2 - rx, h * at - ry, 2 * rx, 2 * ry);
      }
      const size = h * zoom;
      const image = pictures.figure(figureFor(look, scanned, pose, swatch), size * PixelRatio.get(), offline);
      ctx.imageSmoothingQuality = 'high';
      if (image) ctx.drawImage(image, (w - size * FIGURE_ASPECT) / 2, h + below - size, size * FIGURE_ASPECT, size);
      return false;
    },
    [pictures, look, scanned, pose, swatch, offline, zoom, below, glow],
  );
  return <StillCanvas pictures={pictures} paint={paint} />;
}

const COLUMNS = 5;

export function Heads({ pictures, look, swatch, small, onPick }: { pictures: LobbyPictures | null; look: number; swatch: string | null; small: boolean; onPick(look: number): void }) {
  const [width, setWidth] = useState(0);
  const gap = small ? 6 : 8;
  const cell = { w: (width - gap * (COLUMNS - 1)) / COLUMNS, h: small ? 76 : 94 };
  const rows = Math.ceil(LOOK_COUNT / COLUMNS);
  const paint = useCallback(
    (ctx: Ctx, w: number): boolean => {
      if (!pictures) return false;
      const cw = (w - gap * (COLUMNS - 1)) / COLUMNS;
      const size = small ? 122 : 148;
      for (let i = 0; i < LOOK_COUNT; i++) {
        const image = pictures.figure(figureFor(i, true, 'idle', swatch), size * PixelRatio.get());
        if (!image) continue;
        const x = (i % COLUMNS) * (cw + gap);
        const y = Math.floor(i / COLUMNS) * (cell.h + gap);
        ctx.save();
        // Inside the border of the button; the picture is dark at the lower corners.
        ctx.beginPath();
        ctx.rect(x + 1.5, y + 1.5, cw - 3, cell.h - 3);
        ctx.clip();
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, x + (cw - size * FIGURE_ASPECT) / 2, y + 2, size * FIGURE_ASPECT, size);
        ctx.restore();
      }
      return false;
    },
    [pictures, swatch, small, gap, cell.h],
  );
  return (
    <View
      style={{ height: rows * cell.h + (rows - 1) * gap }}
      onLayout={({ nativeEvent: { layout } }) => setWidth(layout.width)}
      accessibilityRole="radiogroup"
      accessibilityLabel="Character"
      testID="lobby-looks">
      {LOOKS.slice(0, LOOK_COUNT).map((l, i) => (
        <Pressable
          key={l.name}
          accessibilityRole="radio"
          accessibilityLabel={l.name}
          accessibilityState={{ checked: i === look }}
          onPress={() => onPick(i)}
          testID={`lobby-look-${i}`}
          style={({ pressed }) => [
            styles.head,
            { left: (i % COLUMNS) * (cell.w + gap), top: Math.floor(i / COLUMNS) * (cell.h + gap), width: Math.max(0, cell.w), height: cell.h },
            pressed && styles.pressed,
            i === look && styles.on,
          ]}
        />
      ))}
      <StillCanvas pictures={pictures} paint={paint} />
      {width > 0 ? (
        <View pointerEvents="none" style={[styles.check, { left: (look % COLUMNS) * (cell.w + gap) + cell.w - 25, top: Math.floor(look / COLUMNS) * (cell.h + gap) + 5 }]}>
          <Icon name="check" size={13} ink={color.onAccent} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { position: 'absolute', borderWidth: 1, borderColor: color.line2, borderRadius: 12, backgroundColor: '#1c2226' },
  pressed: { backgroundColor: '#262e33' },
  on: { borderWidth: 2, borderColor: color.accent, backgroundColor: '#243130' },
  check: { position: 'absolute', width: 20, height: 20, borderRadius: 10, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' },
});
