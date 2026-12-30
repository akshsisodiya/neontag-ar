// The web app's line icons, as letters of the font LightOpsIcons (ADR-0054): sharp at every size, in every colour, no drawing library.

import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { GLYPHS, type IconName } from '../theme/iconGlyphs';
import { color, font } from '../theme/tokens';

export type { IconName };

/** Decoration: screen readers get the words of the button or row it is in. It keeps its size when the phone's text is larger. */
export function Icon({ name, size = 18, ink = color.icon, style }: { name: IconName; size?: number; ink?: string; style?: StyleProp<TextStyle> }) {
  return (
    <Text
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
      allowFontScaling={false}
      style={[styles.icon, { width: size, height: size, fontSize: size, lineHeight: size, color: ink }, style]}>
      {GLYPHS[name]}
    </Text>
  );
}

/** The brand mark: a crosshair in a circle. */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <View style={{ width: size, height: size }}>
      <Icon name="logoRing" size={size} ink={color.line3} style={styles.over} />
      <Icon name="logoMark" size={size} ink={color.accent} style={styles.over} />
    </View>
  );
}

const styles = StyleSheet.create({
  icon: { fontFamily: font.icons, textAlign: 'center', includeFontPadding: false },
  over: { position: 'absolute', left: 0, top: 0 },
});
