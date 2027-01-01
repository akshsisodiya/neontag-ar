// The Graphite building blocks (ADR-0035) of the native screens.

import { memo, useEffect, type ComponentProps, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type TextProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import type { Dialog, Toast } from '../app/controller';
import type { ConnectionStatus } from '../logic';
import { color, font, radius } from '../theme/tokens';
import { Icon, Logo, type IconName } from './Icon';
import { Appear, usePressScale } from './motion';
import { OutfitSwatch } from './OutfitSwatch';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Smallest touch target (pt / dp). */
export const TARGET = 44;
/** Large system text still grows, but a 320 pt high screen stays usable. */
export const MAX_FONT_SCALE = 1.4;
/** Wider screens keep a margin, as in the web app. */
const PAGE_MAX_W = 792;

type Variant = keyof typeof text;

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
export function LiveText({ children, spoken = typeof children === 'string' ? children : null, ...rest }: ComponentProps<typeof T> & {
  /** What iOS reads out, when it is not the text itself; null: nothing. A text made of parts has to say it here. */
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
  icon?: IconName;
  /** The icon after the label: "Join →". */
  iconEnd?: IconName;
  /** Second, quieter text at the end of the button. */
  aside?: string;
  variant?: 'primary' | 'accent' | 'ghost' | 'danger' | 'panel';
  disabled?: boolean;
  busy?: boolean;
  /** For a toggle. */
  selected?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const INK: Record<NonNullable<ButtonProps['variant']>, { label: string; icon: string }> = {
  primary: { label: color.onAccent, icon: color.onAccent },
  accent: { label: color.buttonStrong, icon: color.accent },
  ghost: { label: color.button, icon: color.icon },
  danger: { label: color.danger, icon: color.danger },
  panel: { label: color.button, icon: color.icon },
};
const INK_OFF = { label: color.text4, icon: color.text4 };

/** The most important action of a screen is `primary`: filled. All others are outlined. */
export function Button({ label, onPress, icon, iconEnd, aside, variant = 'ghost', disabled = false, busy = false, selected, accessibilityLabel, testID, style }: ButtonProps) {
  const primary = variant === 'primary';
  const off = disabled && primary && !busy;
  const ink = off ? INK_OFF : selected ? { label: color.accent, icon: color.accent } : INK[variant];
  const { pressed, style: give, ...press } = usePressScale();
  return (
    <AnimatedPressable
      {...press}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (aside ? `${label}, ${aside}` : label)}
      accessibilityState={{ disabled, busy, ...(selected === undefined ? null : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        styles.button,
        buttonStyle[variant],
        selected && (variant === 'panel' ? styles.selectedPanel : styles.selected),
        off ? styles.primaryOff : disabled && !primary && styles.disabled,
        pressed && (primary ? styles.primaryPressed : styles.pressed),
        style,
        give,
      ]}>
      {busy ? <ActivityIndicator size="small" color={ink.icon} /> : icon ? <Icon name={icon} ink={ink.icon} /> : null}
      <View style={[styles.buttonText, aside !== undefined && styles.withAside]}>
        <T variant={variant === 'ghost' || variant === 'panel' ? 'button' : 'strong'} numberOfLines={1} style={{ color: ink.label }}>
          {label}
        </T>
        {aside ? (
          <T variant="aside" style={primary && !off && { color: color.onAccent2 }}>
            {aside}
          </T>
        ) : null}
      </View>
      {iconEnd && !busy ? <Icon name={iconEnd} ink={ink.icon} /> : null}
    </AnimatedPressable>
  );
}

interface IconButtonProps {
  icon: IconName;
  /** For screen readers. */
  label: string;
  onPress(): void;
  /** `panel`: on the camera picture. */
  variant?: 'ghost' | 'panel';
  disabled?: boolean;
  testID?: string;
}

export function IconButton({ icon, label, onPress, variant = 'ghost', disabled = false, testID }: IconButtonProps) {
  const { pressed, style: give, ...press } = usePressScale(0.94);
  return (
    <AnimatedPressable
      {...press}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[styles.iconButton, variant === 'panel' && buttonStyle.panel, disabled && styles.disabled, pressed && styles.pressed, give]}>
      <Icon name={icon} size={20} ink={color.iconStrong} />
    </AnimatedPressable>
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
      <T variant="tag" style={{ color: ink }}>
        {label}
      </T>
    </View>
  );
}

/** The head of a card or a section: a small title, and a quiet note at the end. */
export function Kicker({ label, icon, note, noteTestID }: { label: string; icon?: IconName; note?: string; noteTestID?: string }) {
  return (
    <View style={styles.kicker}>
      {icon ? <Icon name={icon} size={16} ink={color.eyebrow} /> : null}
      <T variant="kicker" accessibilityRole="header" style={styles.fill}>
        {label}
      </T>
      {note ? (
        <T variant="note" testID={noteTestID}>
          {note}
        </T>
      ) : null}
    </View>
  );
}

interface SegmentedProps<V extends string | number> {
  label: string;
  options: ReadonlyArray<{ value: V; label: string }>;
  value: V | null;
  disabled?: boolean;
  /** Longer words get more of the width. */
  fit?: boolean;
  onChange(v: V): void;
  testID?: string;
}

export function Segmented<V extends string | number>({ label, options, value, disabled = false, fit = false, onChange, testID }: SegmentedProps<V>) {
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
            style={[styles.segment, fit ? styles.segmentFit : styles.segmentSame, on && styles.segmentOn, disabled && styles.disabled]}>
            <T variant="button" numberOfLines={1} style={[styles.segmentText, { color: on ? color.text : color.text3 }]}>
              {o.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

export const CONNECTION: Record<ConnectionStatus, { label: string; dot: string; ink: string; line: string }> = {
  idle: { label: 'Offline', dot: color.text4, ink: color.text3, line: color.controlLine },
  connecting: { label: 'Connecting…', dot: color.warn, ink: color.warn, line: color.warnLine },
  open: { label: 'Online', dot: color.accent, ink: color.pill, line: color.controlLine },
  reconnecting: { label: 'Reconnecting…', dot: color.warn, ink: color.warn, line: color.warnLine },
  closed: { label: 'Offline', dot: color.danger, ink: color.danger, line: color.dangerLine },
};

export function ConnectionChip() {
  const { conn } = useApp().services;
  const s = CONNECTION[conn.status];
  return (
    <View style={[styles.chip, { borderColor: s.line }]} accessible accessibilityLabel={`Game server: ${s.label}`} testID="connection-chip">
      <View style={[styles.dot, { backgroundColor: s.dot }]} />
      <T variant="aside" style={{ color: s.ink }}>
        {s.label}
      </T>
    </View>
  );
}

/** The faint grid behind the screens. */
const Backdrop = memo(function Backdrop() {
  const { width, height } = useWindowDimensions();
  const line = (n: number, at: 'left' | 'top') => <View key={`${at}${n}`} style={[at === 'left' ? styles.gridX : styles.gridY, { [at]: n * GRID + (at === 'left' ? 22 : 10) }]} />;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {Array.from({ length: Math.ceil(width / GRID) }, (_, n) => line(n, 'left'))}
      {Array.from({ length: Math.ceil(height / GRID) }, (_, n) => line(n, 'top'))}
    </View>
  );
});
const GRID = 32;

interface PageProps {
  title: string;
  /** The start screen: the brand instead of a title. */
  brand?: boolean;
  /** Leading button: goes back, or leaves (`exit`). */
  back?: { label: string; exit?: boolean; onPress(): void };
  tag?: string;
  /** Extra element at the end of the header. */
  end?: ReactNode;
  children: ReactNode;
  testID?: string;
}

const PAGE_EDGES = ['top', 'left', 'right'] as const;

/** Header + scrolling content inside the safe area. The keyboard never covers a focused field. */
export function Page({ title, brand = false, back, tag, end, children, testID }: PageProps) {
  // The content scrolls out at the edge of the screen, not above an empty strip.
  const { bottom } = useSafeAreaInsets();
  return (
    <View style={styles.page}>
      <Backdrop />
      <SafeAreaView edges={PAGE_EDGES} style={styles.fill} testID={testID}>
        <KeyboardAvoidingView behavior="padding" style={styles.fill}>
          <View style={styles.header}>
            {back ? <IconButton icon={back.exit ? 'exit' : 'back'} label={back.label} onPress={back.onPress} testID="back" /> : null}
            {brand ? <Logo /> : null}
            <T variant={brand ? 'brand' : 'heading'} numberOfLines={1} accessibilityRole="header">
              {title}
            </T>
            {tag ? <Tag label={tag} tone="accent" /> : null}
            <View style={styles.fill} />
            <ConnectionChip />
            {end}
          </View>
          <Appear way="up" style={styles.fill}>
            <ScrollView style={styles.fill} contentContainerStyle={[styles.content, { paddingBottom: 16 + bottom }]} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          </Appear>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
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
  const tone = toast.kind === 'error' ? color.danger : toast.kind === 'success' ? color.accent : color.text3;
  return (
    <SafeAreaView style={styles.toastArea} pointerEvents="none">
      <Appear key={toast.id} way="pop" style={styles.toast} accessibilityLiveRegion="polite" testID="toast">
        <View style={[styles.toastTone, { backgroundColor: tone }]} />
        <Icon name={toast.kind === 'success' ? 'check' : 'info'} ink={tone} />
        <T variant="button" style={styles.toastText}>
          {toast.text}
        </T>
      </Appear>
    </SafeAreaView>
  );
}

export function DialogView({ dialog, onOk, onCancel }: { dialog: Dialog; onOk(): void; onCancel(): void }) {
  return (
    <Appear style={styles.scrim} accessibilityViewIsModal testID="dialog">
      <Appear way="up" style={styles.dialogPlace}>
        <Card style={styles.dialog}>
          <T variant="heading" accessibilityRole="header">
            {dialog.title}
          </T>
          {dialog.scan ? (
            <View style={styles.dialogSwatch}>
              <OutfitSwatch {...dialog.scan} style={styles.swatch} testID="dialog-swatch" />
              <T style={styles.fill}>{dialog.text}</T>
            </View>
          ) : (
            <T>{dialog.text}</T>
          )}
          <View style={styles.row}>
            <Button label={dialog.cancelLabel} onPress={onCancel} testID="dialog-cancel" style={styles.fill} />
            <Button label={dialog.okLabel} variant="primary" onPress={onOk} testID="dialog-ok" style={styles.fill} />
          </View>
        </Card>
      </Appear>
    </Appear>
  );
}

const text = StyleSheet.create({
  brand: { color: color.text, fontFamily: font.display, fontSize: 19, lineHeight: 24, letterSpacing: 0.4 },
  title: { color: color.text, fontFamily: font.display, fontSize: 30, lineHeight: 34, letterSpacing: -0.45 },
  heading: { color: color.text, fontFamily: font.display, fontSize: 17, lineHeight: 22 },
  body: { color: color.text2, fontFamily: font.regular, fontSize: 13, lineHeight: 19 },
  strong: { color: color.text, fontFamily: font.semibold, fontSize: 14, lineHeight: 20 },
  button: { color: color.text, fontFamily: font.medium, fontSize: 13, lineHeight: 18 },
  note: { color: color.text3, fontFamily: font.regular, fontSize: 12, lineHeight: 17 },
  /** A note inside a button or chip. */
  aside: { color: color.text3, fontFamily: font.medium, fontSize: 11.5, lineHeight: 16 },
  kicker: { color: color.eyebrow, fontFamily: font.semibold, fontSize: 10.5, lineHeight: 14, letterSpacing: 1.47, textTransform: 'uppercase' },
  tag: { fontFamily: font.semibold, fontSize: 9.5, lineHeight: 12, letterSpacing: 1.14, textTransform: 'uppercase' },
});

const buttonStyle = StyleSheet.create({
  primary: { minHeight: 48, paddingHorizontal: 16, gap: 10, backgroundColor: color.accentFill, borderColor: color.accentFill },
  accent: { borderColor: color.strongLine },
  ghost: { borderColor: color.line2 },
  danger: { borderColor: color.dangerLine },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder },
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', gap: 10 },
  dialogSwatch: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  swatch: { width: 50, height: 50, borderRadius: 11, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.18)' },
  page: { flex: 1, backgroundColor: color.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: TARGET + 16, width: '100%', maxWidth: PAGE_MAX_W, alignSelf: 'center' },
  content: { flexGrow: 1, paddingHorizontal: 16, width: '100%', maxWidth: PAGE_MAX_W, alignSelf: 'center' },
  gridX: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: color.grid },
  gridY: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: color.grid },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: 8 },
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
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonText: { flexShrink: 1 },
  /** On the narrowest phones the aside goes below the label. */
  withAside: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  // Over the camera the dark ground stays.
  selectedPanel: { borderColor: color.accent },
  selected: { backgroundColor: color.accentSoft, borderColor: color.accentLine },
  disabled: { opacity: 0.45 },
  pressed: { backgroundColor: color.raise },
  primaryOff: { backgroundColor: color.raise, borderColor: color.line2 },
  primaryPressed: { backgroundColor: color.accentPressed, borderColor: color.accentPressed },
  iconButton: { width: TARGET, minHeight: TARGET, borderRadius: 12, borderWidth: 1, borderColor: color.controlLine, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: color.surface, borderColor: color.line, borderWidth: 1, borderRadius: radius.lg, padding: 16, gap: 12 },
  tag: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  segments: { flexDirection: 'row', gap: 2, padding: 3, borderWidth: 1, borderColor: color.line2, borderRadius: radius.md, backgroundColor: color.field },
  segment: { minHeight: TARGET, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md - 3, borderWidth: 1, borderColor: 'transparent' },
  segmentSame: { flex: 1 },
  // Not together with `flex`: with it React Native ignores the basis.
  segmentFit: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 36, paddingHorizontal: 4 },
  segmentText: { fontSize: 12.5 },
  segmentOn: { backgroundColor: color.segmentOn, borderColor: color.line3 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 30, paddingHorizontal: 12, borderRadius: 15, borderWidth: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  toastArea: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8, marginHorizontal: 16, maxWidth: 520, paddingLeft: 16, paddingRight: 18, paddingVertical: 12, borderRadius: radius.md, borderWidth: 1, borderColor: color.line2, backgroundColor: color.raise, overflow: 'hidden' },
  toastTone: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 2 },
  toastText: { flexShrink: 1 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(7, 8, 10, 0.72)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  dialogPlace: { width: '100%', maxWidth: 440 },
  dialog: { padding: 20, borderColor: color.line2 },
});
