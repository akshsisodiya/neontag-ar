// The buttons at the edges of the lobby (client/src/ui/lobby/lobby.css): they lie on the stage, so they are nearly opaque.

import { useState, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import { useApp } from '../../app/AppContext';
import { SETTINGS_OPTIONS, TEAM_COLORS, TEAM_NAMES, durationLabel, type TeamId } from '../../logic';
import { color, font, radius } from '../../theme/tokens';
import { CONNECTION } from '../../ui/components';
import { Icon, type IconName } from '../../ui/Icon';
import { usePressScale } from '../../ui/motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** The bars have fixed heights; their text grows only a little with the phone's. Every button opens or repeats something in full size. */
const MAX_SCALE = 1.1;

export function L({ style, ...rest }: TextProps) {
  return <Text maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} {...rest} style={[styles.label, style]} />;
}

interface BarButtonProps {
  label: string;
  onPress(): void;
  disabled?: boolean;
  checked?: boolean;
  selected?: boolean;
  testID: string;
  style?: StyleProp<ViewStyle>;
  /** Filled: the next step. */
  next?: boolean;
  onWidth?(w: number): void;
  children: ReactNode;
}

export function BarButton({ label, onPress, disabled = false, checked, selected, testID, style, next = false, onWidth, children }: BarButtonProps) {
  const { pressed, style: give, ...press } = usePressScale(0.98);
  return (
    <AnimatedPressable
      {...press}
      accessibilityRole={checked === undefined ? 'button' : 'radio'}
      accessibilityLabel={label}
      accessibilityState={{ disabled, ...(checked === undefined ? null : { checked }), ...(selected === undefined ? null : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      onLayout={onWidth ? ({ nativeEvent }) => onWidth(nativeEvent.layout.width) : undefined}
      testID={testID}
      style={[styles.button, style, next && styles.next, pressed && (next ? styles.nextPressed : styles.pressed), give]}>
      {children}
    </AnimatedPressable>
  );
}

export function IconBar({ icon, label, onPress, testID }: { icon: IconName; label: string; onPress(): void; testID: string }) {
  return (
    <BarButton label={label} onPress={onPress} testID={testID} style={styles.square}>
      <Icon name={icon} ink={color.text3} />
    </BarButton>
  );
}

export function CodeBar({ code, count, max, small, onCopy, onInvite }: { code: string; count: number; max: number; small: boolean; onCopy(): void; onInvite(): void }) {
  const full = count >= max;
  return (
    <View style={[styles.button, styles.joined]}>
      <BarButton label={`Room code ${code.split('').join(' ')}. Tap to copy.`} onPress={onCopy} testID="lobby-code" style={[styles.part, small && styles.partSmall]}>
        <L style={[styles.code, small && styles.codeSmall]}>{code}</L>
        <Icon name="copy" ink={color.text3} />
      </BarButton>
      <View style={styles.rule} />
      <BarButton label={`Invite players, ${count} of ${max} here`} onPress={onInvite} testID="lobby-invite" style={[styles.part, small && styles.partSmall]}>
        {small && !full ? null : <Icon name="users" ink={color.accent} />}
        {full ? null : <L style={styles.strong}>Invite</L>}
        <L style={styles.quiet} testID="lobby-count">{`${count}/${max}`}</L>
      </BarButton>
    </View>
  );
}

/** The match length as one tap for the host: "5 min" on the chosen one, bare numbers beside it. */
export function LengthBar({ value, disabled, onChange }: { value: number; disabled: boolean; onChange(sec: number): void }) {
  return (
    <View style={[styles.button, styles.joined]} accessibilityRole="radiogroup" accessibilityLabel="Match length" testID="lobby-length">
      {SETTINGS_OPTIONS.durationSec.map((sec) => {
        const on = sec === value;
        const text = durationLabel(sec);
        return (
          <BarButton key={sec} label={`Match length: ${text}`} checked={on} disabled={disabled} onPress={() => onChange(sec)} testID={`lobby-length-${sec}`} style={[styles.length, on && styles.lengthOn]}>
            <L style={on ? styles.lengthTextOn : styles.lengthText}>{on ? text : text.replace(' min', '')}</L>
          </BarButton>
        );
      })}
    </View>
  );
}

/** What does not fit of `line` is left out as a whole: the sheet has all of it. */
export function SettingsBar({ host, small, line, onPress }: { host: boolean; small: boolean; line: readonly string[]; onPress(): void }) {
  const [width, setWidth] = useState(999);
  return (
    <BarButton
      label={`${host ? 'Match settings' : 'Match rules'}: ${line.join(', ')}`}
      onPress={onPress}
      testID="lobby-settings-edit"
      onWidth={setWidth}
      style={[styles.settings, small && styles.settingsSmall]}>
      {width < 176 ? null : <Icon name={host ? 'settings' : 'info'} ink={color.text3} />}
      <View style={styles.text}>
        <L style={styles.strong}>{!host ? 'Rules' : small || width < 132 ? 'Settings' : 'All settings'}</L>
        <View style={styles.parts} testID="lobby-settings-summary">
          {line.map((part, i) => (
            <L key={part} style={styles.sub}>
              {i ? `\u00a0· ${part}` : part}
            </L>
          ))}
        </View>
      </View>
      {width < 132 ? null : <Icon name="forward" size={16} ink={color.text3} />}
    </BarButton>
  );
}

export function OnlineBar({ small }: { small: boolean }) {
  const { conn } = useApp().services;
  const s = CONNECTION[conn.status];
  const open = conn.status === 'open';
  return (
    <View style={[styles.online, small && styles.onlineSmall]} accessible accessibilityLabel={`Game server: ${s.label}`} testID="connection-chip">
      <View style={[styles.dot, { backgroundColor: open ? color.ok : s.dot }]} />
      <L style={[styles.onlineText, !open && { color: s.ink }]}>{s.label}</L>
    </View>
  );
}

/** Label and second line of a button of the bottom bar. */
export function TwoLines({ label, sub, big, ink, subInk, shadow }: { label: string; sub: string; big?: boolean; ink?: string; subInk?: string; shadow?: boolean }) {
  return (
    <View style={styles.shrink}>
      <L style={[styles.strong, big && styles.big, shadow && styles.shadow, ink !== undefined && { color: ink }]}>{label}</L>
      <L style={[styles.sub, shadow && styles.shadow, subInk !== undefined && { color: subInk }]}>{sub}</L>
    </View>
  );
}

export function TeamBar({ team, counts, small, disabled, onChange }: { team: TeamId | null; counts: readonly [number, number]; small: boolean; disabled: boolean; onChange(t: TeamId): void }) {
  return (
    <View style={[styles.button, styles.team, small && styles.teamSmall]} accessibilityRole="radiogroup" accessibilityLabel="Your team" testID="lobby-team">
      {([0, 1] as const).map((t) => {
        const on = team === t;
        return (
          <BarButton
            key={t}
            label={`${TEAM_NAMES[t]} team, ${counts[t]} players`}
            checked={on}
            disabled={disabled}
            onPress={() => {
              if (!on) onChange(t);
            }}
            testID={`lobby-team-${t}`}
            style={[styles.teamButton, on && { backgroundColor: ON, borderColor: TEAM_COLORS[t] }]}>
            <L style={[styles.teamText, on && { color: TEAM_COLORS[t], fontFamily: font.semibold }]}>
              {`${TEAM_NAMES[t]} `}
              <Text style={{ color: color.text2 }}>{counts[t]}</Text>
            </L>
          </BarButton>
        );
      })}
    </View>
  );
}

const BAR = 'rgba(15, 18, 21, 0.8)';
const LINE = 'rgba(196, 214, 224, 0.17)';
const ON = 'rgba(54, 64, 71, 0.85)';

export const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  label: { color: color.text2, fontFamily: font.medium, fontSize: 13, lineHeight: 17, includeFontPadding: false },
  strong: { color: color.text, fontFamily: font.semibold },
  sub: { color: color.text3, fontSize: 12, lineHeight: 16 },
  quiet: { color: color.text3, fontVariant: ['tabular-nums'] },
  big: { fontSize: 15, lineHeight: 19 },
  /** Words that lie on the stage. */
  shadow: { textShadowColor: '#000', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 44, paddingHorizontal: 13, borderWidth: 1, borderColor: LINE, borderRadius: radius.md, backgroundColor: BAR },
  pressed: { backgroundColor: 'rgba(36, 43, 48, 0.9)' },
  next: { backgroundColor: color.accentFill, borderColor: color.accentFill },
  nextPressed: { backgroundColor: color.accentPressed },
  square: { width: 44, paddingHorizontal: 0, justifyContent: 'center' },
  joined: { gap: 0, paddingHorizontal: 0 },
  part: { height: 44, marginVertical: -1, borderWidth: 0, backgroundColor: 'transparent', gap: 8 },
  partSmall: { paddingHorizontal: 11 },
  rule: { width: 1, alignSelf: 'stretch', backgroundColor: LINE },
  code: { color: color.text, fontFamily: font.display, fontSize: 22, lineHeight: 26, letterSpacing: 2.64 },
  codeSmall: { fontSize: 19, lineHeight: 23, letterSpacing: 2.28 },
  length: { minWidth: 44, height: 44, marginVertical: -1, paddingHorizontal: 0, justifyContent: 'center', borderColor: 'transparent', backgroundColor: 'transparent' },
  lengthOn: { minWidth: 64, backgroundColor: ON, borderColor: color.line3 },
  lengthText: { color: color.text3, fontSize: 14 },
  lengthTextOn: { color: color.text, fontFamily: font.semibold, fontSize: 14 },
  settings: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, maxWidth: 460 },
  settingsSmall: { gap: 8, paddingLeft: 10, paddingRight: 8 },
  text: { flex: 1, minWidth: 0 },
  parts: { flexDirection: 'row', flexWrap: 'wrap', height: 16, overflow: 'hidden' },
  online: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, marginLeft: 'auto', paddingLeft: 8 },
  onlineSmall: { gap: 6, paddingLeft: 4 },
  onlineText: { fontSize: 12, lineHeight: 16 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  team: { width: 160, height: 52, gap: 2, paddingHorizontal: 3 },
  teamSmall: { width: 124, height: 48, paddingHorizontal: 1 },
  teamButton: { flex: 1, height: 44, paddingHorizontal: 0, justifyContent: 'center', borderColor: 'transparent', borderRadius: 7, backgroundColor: 'transparent' },
  teamText: { color: color.text3 },
});
