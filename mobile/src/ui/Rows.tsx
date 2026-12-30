// Rows of a list: a switch, a way to somewhere else, and a card that opens.

import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { color } from '../theme/tokens';
import { Card, T } from './components';
import { Icon, type IconName } from './Icon';
import { Appear } from './motion';

interface RowProps {
  icon: IconName;
  label: string;
  hint?: string;
  /** The last row of its card has no line below. */
  last?: boolean;
  testID?: string;
}

interface ToggleRowProps extends RowProps {
  checked: boolean;
  onChange(on: boolean): void;
}

export function ToggleRow({ icon, label, hint, checked, onChange, last, testID }: ToggleRowProps) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      accessibilityState={{ checked }}
      onPress={() => onChange(!checked)}
      testID={testID}
      style={({ pressed }) => [styles.row, last && styles.last, pressed && styles.pressed]}>
      <Icon name={icon} size={20} ink={checked ? color.icon : color.text4} />
      <Words label={label} hint={hint} />
      <Switch on={checked} />
    </Pressable>
  );
}

export function LinkRow({ icon, label, hint, onPress, last, testID }: RowProps & { onPress(): void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={hint ? `${label}. ${hint}` : label} onPress={onPress} testID={testID} style={({ pressed }) => [styles.row, last && styles.last, pressed && styles.pressed]}>
      <Icon name={icon} size={20} />
      <Words label={label} hint={hint} />
      <Icon name="forward" size={16} ink={color.text4} />
    </Pressable>
  );
}

function Words({ label, hint }: { label: string; hint?: string }) {
  return (
    <View style={styles.words}>
      <T variant="button" style={styles.label}>
        {label}
      </T>
      {hint ? <T variant="note">{hint}</T> : null}
    </View>
  );
}

/** Only how it looks: the row is the button. */
export function Switch({ on }: { on: boolean }) {
  const [v] = useState(() => new Animated.Value(on ? 1 : 0));
  useEffect(() => {
    // A knob that slides 16 dp stays, also with less motion: it is what tells on from off.
    Animated.timing(v, { toValue: on ? 1 : 0, duration: 140, useNativeDriver: true }).start();
  }, [v, on]);
  return (
    <View style={[styles.track, on && styles.trackOn]}>
      <Animated.View style={[styles.knob, on && styles.knobOn, { transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [0, 16] }) }] }]} />
    </View>
  );
}

/** A card of one line that shows more when it is tapped. */
export function Fold({ icon, label, children, testID }: { icon: IconName; label: string; children: ReactNode; testID?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card style={styles.fold}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        testID={testID}
        style={({ pressed }) => [styles.foldHead, pressed && styles.pressed]}>
        <Icon name={icon} ink={color.text3} />
        <T variant="strong" style={styles.foldLabel}>
          {label}
        </T>
        <View style={open ? styles.up : styles.down}>
          <Icon name="forward" size={16} ink={color.text3} />
        </View>
      </Pressable>
      {open ? <Appear style={styles.foldBody}>{children}</Appear> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: color.line },
  last: { borderBottomWidth: 0 },
  pressed: { backgroundColor: color.raise },
  words: { flex: 1, gap: 1 },
  label: { fontSize: 14, lineHeight: 19 },
  track: { width: 40, height: 24, borderRadius: 12, padding: 3, backgroundColor: color.line2 },
  trackOn: { backgroundColor: color.accent },
  knob: { width: 18, height: 18, borderRadius: 9, backgroundColor: color.text3 },
  knobOn: { backgroundColor: color.onAccent },
  fold: { padding: 0, gap: 0, overflow: 'hidden' },
  foldHead: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  foldLabel: { flex: 1, fontSize: 13, color: color.text2 },
  down: { transform: [{ rotate: '90deg' }] },
  up: { transform: [{ rotate: '-90deg' }] },
  foldBody: { paddingHorizontal: 14, paddingBottom: 14, gap: 10 },
});

/** For a Card that holds only rows. */
export const listCard = StyleSheet.create({ card: { padding: 0, gap: 0, overflow: 'hidden' } }).card;
