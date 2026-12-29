// The Graphite building blocks (ADR-0035) of the native screens.

import { useEffect, type ComponentProps, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import type { Dialog, Toast } from '../app/controller';
import type { ConnectionStatus } from '../logic';
import { color, radius } from '../theme/tokens';

/** Smallest touch target (pt / dp). */
export const TARGET = 44;
/** Large system text still grows, but a 320 pt high screen stays usable. */
export const MAX_FONT_SCALE = 1.4;

type Variant = 'title' | 'heading' | 'body' | 'note' | 'kicker' | 'strong';

export function T({ variant = 'body', style, ...rest }: TextProps & { variant?: Variant }) {
  return <Text maxFontSizeMultiplier={MAX_FONT_SCALE} {...rest} style={[text[variant], style]} />;
}

/** Tells VoiceOver about a text that appeared or changed. Android reads `accessibilityLiveRegion` by itself, iOS does not. */
function useAnnounce(spoken: string | null, again?: unknown): void {
  useEffect(() => {
    if (Platform.OS === 'ios' && spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken, again]);
}

/** A text that screen readers read out when it appears or changes. */
export function LiveText({ children, spoken = children, ...rest }: Omit<ComponentProps<typeof T>, 'children'> & {
  children: string;
  /** What iOS reads out, when it is not the text itself; null: nothing. */
  spoken?: string | null;
}) {
  useAnnounce(spoken);
  return (
    <T accessibilityLiveRegion="polite" {...rest}>
      {children}
    </T>
  );
}

interface ButtonProps {
  label: string;
  onPress(): void;
  /** Second, quieter text at the end of the button. */
  aside?: string;
  variant?: 'primary' | 'accent' | 'ghost' | 'panel';
  disabled?: boolean;
  busy?: boolean;
  /** For a toggle. */
  selected?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({ label, onPress, aside, variant = 'ghost', disabled = false, busy = false, selected, accessibilityLabel, testID, style }: ButtonProps) {
  const ink = variant === 'primary' ? color.onAccent : variant === 'accent' ? color.accent : color.text2;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (aside ? `${label}, ${aside}` : label)}
      accessibilityState={{ disabled, busy, ...(selected === undefined ? null : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.button, buttonStyle[variant], disabled && styles.disabled, pressed && styles.pressed, style]}>
      {busy ? <ActivityIndicator size="small" color={ink} /> : null}
      <T variant="strong" numberOfLines={1} style={[styles.buttonText, { color: ink }]}>
        {label}
      </T>
      {aside ? (
        <T variant="note" style={[styles.aside, variant === 'primary' && { color: color.onAccent2 }]}>
          {aside}
        </T>
      ) : null}
    </Pressable>
  );
}

export function Card({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <View style={[styles.card, style]} testID={testID}>
      {children}
    </View>
  );
}

export function Tag({ label, tone = 'plain' }: { label: string; tone?: 'plain' | 'accent' | 'warn' }) {
  const ink = tone === 'accent' ? color.accent : tone === 'warn' ? color.warn : color.text3;
  const line = tone === 'accent' ? color.accentLine : tone === 'warn' ? color.warnLine : color.line2;
  return (
    <View style={[styles.tag, { borderColor: line }]}>
      <T variant="kicker" style={{ color: ink }}>
        {label}
      </T>
    </View>
  );
}

interface SegmentedProps<V extends string | number> {
  label: string;
  options: ReadonlyArray<{ value: V; label: string }>;
  value: V | null;
  disabled?: boolean;
  onChange(v: V): void;
  testID?: string;
}

export function Segmented<V extends string | number>({ label, options, value, disabled = false, onChange, testID }: SegmentedProps<V>) {
  return (
    <View style={styles.segments} accessibilityRole="radiogroup" accessibilityLabel={label} testID={testID}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={`${label}: ${o.label}`}
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={() => onChange(o.value)}
            testID={testID ? `${testID}-${o.value}` : undefined}
            style={[styles.segment, on && styles.segmentOn, disabled && styles.disabled]}>
            <T variant="strong" numberOfLines={1} style={{ color: on ? color.text : color.text3 }}>
              {o.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

const STATUS: Record<ConnectionStatus, { label: string; ink: string }> = {
  idle: { label: 'Offline', ink: color.text4 },
  connecting: { label: 'Connecting…', ink: color.warn },
  open: { label: 'Online', ink: color.accent },
  reconnecting: { label: 'Reconnecting…', ink: color.warn },
  closed: { label: 'Offline', ink: color.text4 },
};

export function ConnectionChip() {
  const { conn } = useApp().services;
  const s = STATUS[conn.status];
  return (
    <View style={styles.chip} accessible accessibilityLabel={`Game server: ${s.label}`} testID="connection-chip">
      <View style={[styles.dot, { backgroundColor: s.ink }]} />
      <T variant="note">{s.label}</T>
    </View>
  );
}

interface PageProps {
  title: string;
  /** Leading button: goes back or leaves. */
  back?: { label: string; onPress(): void };
  tag?: string;
  /** Extra element at the end of the header. */
  end?: ReactNode;
  children: ReactNode;
  testID?: string;
}

/** Header + scrolling content inside the safe area. The keyboard never covers a focused field. */
export function Page({ title, back, tag, end, children, testID }: PageProps) {
  return (
    <SafeAreaView style={styles.page} testID={testID}>
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <View style={styles.header}>
          {back ? <Button label={back.label} onPress={back.onPress} testID="back" /> : null}
          <T variant="heading" numberOfLines={1} accessibilityRole="header">
            {title}
          </T>
          {tag ? <Tag label={tag} tone="accent" /> : null}
          <View style={styles.fill} />
          <ConnectionChip />
          {end}
        </View>
        <ScrollView style={styles.fill} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/** Two columns side by side; the screens are landscape only and at least 568 wide. */
export function Columns({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <View style={styles.columns}>
      <View style={styles.leftColumn}>{left}</View>
      <View style={styles.rightColumn}>{right}</View>
    </View>
  );
}

export function ToastView({ toast }: { toast: Toast }) {
  // The same text in a new message is read again.
  useAnnounce(toast.text, toast.id);
  const line = toast.kind === 'error' ? color.dangerLine : toast.kind === 'success' ? color.accentLine : color.line3;
  return (
    <SafeAreaView style={styles.toastArea} pointerEvents="none">
      <View style={[styles.toast, { borderColor: line }]} accessibilityLiveRegion="polite" testID="toast">
        <T style={{ color: toast.kind === 'error' ? color.danger : color.text }}>{toast.text}</T>
      </View>
    </SafeAreaView>
  );
}

export function DialogView({ dialog, onOk, onCancel }: { dialog: Dialog; onOk(): void; onCancel(): void }) {
  return (
    <View style={styles.scrim} accessibilityViewIsModal testID="dialog">
      <Card style={styles.dialog}>
        <T variant="heading" accessibilityRole="header">
          {dialog.title}
        </T>
        <T>{dialog.text}</T>
        <View style={styles.row}>
          <Button label={dialog.cancelLabel} onPress={onCancel} testID="dialog-cancel" style={styles.fill} />
          <Button label={dialog.okLabel} variant="primary" onPress={onOk} testID="dialog-ok" style={styles.fill} />
        </View>
      </Card>
    </View>
  );
}

const text = StyleSheet.create({
  title: { color: color.text, fontSize: 28, lineHeight: 33, fontWeight: '600', letterSpacing: -0.4 },
  heading: { color: color.text, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { color: color.text2, fontSize: 14, lineHeight: 20 },
  strong: { color: color.text, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  note: { color: color.text3, fontSize: 12, lineHeight: 17 },
  kicker: { color: color.eyebrow, fontSize: 10.5, lineHeight: 14, fontWeight: '600', letterSpacing: 1.4, textTransform: 'uppercase' },
});

const buttonStyle = StyleSheet.create({
  primary: { backgroundColor: color.accentFill, borderColor: color.accentFill },
  accent: { backgroundColor: color.accentSoft, borderColor: color.accentLine },
  ghost: { borderColor: color.line2 },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder },
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', gap: 10 },
  page: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: TARGET + 16 },
  content: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 16 },
  columns: { flexDirection: 'row', gap: 14, flexGrow: 1 },
  leftColumn: { flex: 5, gap: 12 },
  rightColumn: { flex: 6, gap: 12 },
  button: {
    minHeight: TARGET,
    minWidth: TARGET,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: 'row',
    // On the narrowest phones the aside goes below the label.
    flexWrap: 'wrap',
    alignContent: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: 8,
  },
  buttonText: { flexShrink: 1 },
  aside: { flexShrink: 1, marginLeft: 'auto' },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  card: { backgroundColor: color.surface, borderColor: color.line, borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: 10 },
  tag: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  segments: { flexDirection: 'row', gap: 2, padding: 2, borderWidth: 1, borderColor: color.line2, borderRadius: radius.md, backgroundColor: color.field },
  segment: { flex: 1, minHeight: TARGET, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md - 3, borderWidth: 1, borderColor: 'transparent' },
  segmentOn: { backgroundColor: color.raise, borderColor: color.line3 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 30, paddingHorizontal: 12, borderRadius: 15, borderWidth: 1, borderColor: color.line },
  dot: { width: 6, height: 6, borderRadius: 3 },
  toastArea: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center' },
  toast: { marginTop: 8, marginHorizontal: 16, maxWidth: 520, paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.md, borderWidth: 1, backgroundColor: color.raise },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0, 0, 0, 0.6)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  dialog: { width: '100%', maxWidth: 460 },
});
