// A sheet from the lower edge of the screen, as on the web (.ui-sheet in client/src/ui/styles.css).

import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { color, radius } from '../theme/tokens';
import { Button, IconButton, T } from './components';
import { Appear } from './motion';

interface SheetProps {
  title: string;
  /** Beside the title, quieter. */
  sub?: string;
  maxWidth?: number;
  /** A word instead of the X, where something was chosen. */
  done?: string;
  onClose(): void;
  /** Beside the scrolling part, at the lower left corner; the text keeps `asideWidth` free. */
  aside?: ReactNode;
  asideWidth?: number;
  bodyStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID: string;
}

export function Sheet({ title, sub, maxWidth = 600, done, onClose, aside, asideWidth = 0, bodyStyle, children, testID }: SheetProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A sheet narrower than the screen is already clear of the notch.
  const beside = Math.max(0, (width - maxWidth) / 2);
  const left = Math.max(0, insets.left - beside);
  const right = Math.max(0, insets.right - beside);
  const pad = width < 700 ? 16 : 22;
  return (
    <Appear style={styles.scrim} accessibilityViewIsModal testID={testID}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} testID={`${testID}-backdrop`} />
      <Appear way="up" ms={200} style={[styles.place, { maxWidth }]}>
        <View style={[styles.panel, { maxHeight: height - insets.top - 8 }]}>
          <View style={styles.handle} />
          <View style={[styles.head, { paddingLeft: left + pad + asideWidth, paddingRight: right + pad }]}>
            <T variant="heading" numberOfLines={1} accessibilityRole="header" style={styles.title}>
              {title}
            </T>
            <T variant="aside" numberOfLines={1} style={styles.sub}>
              {sub ?? ''}
            </T>
            {done ? <Button label={done} onPress={onClose} testID={`${testID}-close`} /> : <IconButton icon="close" label="Close" onPress={onClose} testID={`${testID}-close`} />}
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={[{ paddingLeft: left + pad + asideWidth, paddingRight: right + pad, paddingBottom: insets.bottom + 14, paddingTop: 6 }, bodyStyle]}>
            {children}
          </ScrollView>
          {aside ? <View style={[styles.aside, { left: left + 14, bottom: insets.bottom + 6 }]}>{aside}</View> : null}
        </View>
      </Appear>
    </Appear>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(7, 8, 10, 0.72)', alignItems: 'center', justifyContent: 'flex-end' },
  place: { width: '100%' },
  panel: { paddingTop: 8, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderBottomWidth: 0, borderColor: color.line2, backgroundColor: color.surface, overflow: 'hidden' },
  handle: { width: 36, height: 4, borderRadius: 2, backgroundColor: color.line3, alignSelf: 'center', marginBottom: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flexShrink: 0, maxWidth: '60%' },
  sub: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  aside: { position: 'absolute', borderRadius: radius.lg },
});
