// The colours of a scan in a small field: the top above, the legs below, each with its colours side by side (as client/src/ui/lobby/swatch.ts).

import { memo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { decodeOutfit, outfitColours, type OutfitColour } from '../logic';

/** A colour narrower than this cannot be seen in a small field. */
const MIN_PART = 0.18;

interface OutfitSwatchProps {
  /** The one colour that every scan has; alone where there is no newer description. */
  swatch: string | null | undefined;
  outfit: string | null | undefined;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const OutfitSwatch = memo(function OutfitSwatch({ swatch, outfit, style, testID }: OutfitSwatchProps) {
  const bytes = decodeOutfit(outfit);
  const { top, legs } = bytes ? outfitColours(bytes) : { top: [], legs: [] };
  return (
    <View style={[styles.field, { backgroundColor: swatch ?? 'transparent' }, style]} pointerEvents="none" testID={testID}>
      {top.length > 0 ? (
        <>
          <Band colours={top} part={58} />
          {legs.length > 0 ? <Band colours={legs} part={42} /> : null}
        </>
      ) : null}
    </View>
  );
});

function Band({ colours, part }: { colours: readonly OutfitColour[]; part: number }) {
  return (
    <View style={[styles.band, { flexGrow: part }]}>
      {colours.map((c, i) => (
        <View key={i} style={{ flexGrow: Math.max(MIN_PART, c.share), flexBasis: 0, backgroundColor: c.colour }} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { overflow: 'hidden' },
  band: { flexBasis: 0, flexDirection: 'row' },
});
