// The parts of the match HUD (Graphite, like client/src/game/Hud.ts and ui/game.css). They show; fingers are the TouchPad's business.
// Screen readers activate a button themselves, without a touch.

import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import { useHud, type HudState, type HudStore } from '../../app/hudStore';
import {
  TEAM_COLORS,
  TEAM_NAMES,
  ammoCells,
  chargePips,
  clamp01,
  fireLabel,
  formatAccuracy,
  formatBonusPoints,
  healthColorCss,
  isLowAmmo,
  scopeLabel,
  shieldText,
  specialBadge,
  timerText,
  weaponCaption,
  weaponName,
  weaponShortName,
  weaponTitle,
  type AnyWeaponId,
  type HudView,
} from '../../logic';
import { color, radius } from '../../theme/tokens';
import { LiveText, T } from '../../ui/components';
import type { Rect } from './layout';

/** The HUD's places are fixed, so its text grows only a little with the system's text size. */
const MAX_SCALE = 1.15;

const at = (r: Rect): ViewStyle => ({ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h });

function H({ style, ...rest }: TextProps) {
  return <T maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} {...rest} style={[styles.text, style]} />;
}

/** `pick` of the numbers the engine sent last, or `none` before the first frame. */
function useView<V extends string | number | boolean | null>(hud: HudStore, none: V, pick: (v: HudView) => V): V {
  return useHud(hud, ({ view }) => (view ? pick(view) : none));
}

function Panel({ rect, style, children, ...rest }: { rect: Rect; style?: StyleProp<ViewStyle>; children: ReactNode; accessibilityLabel?: string; testID?: string }) {
  return (
    <View accessible {...rest} style={[at(rect), styles.panel, style]}>
      {children}
    </View>
  );
}

interface ControlProps {
  rect: Rect;
  label: string;
  onActivate(): void;
  selected?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID: string;
}

function Control({ rect, label, onActivate, selected, disabled = false, style, children, testID }: ControlProps) {
  const activate = (): void => {
    if (!disabled) onActivate();
  };
  // iOS tells about a double tap with onAccessibilityTap, Android with the action "activate".
  const readers = Platform.OS === 'ios' ? { onAccessibilityTap: activate } : { accessibilityActions: ACTIVATE, onAccessibilityAction: activate };
  return (
    <View
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? { disabled } : { disabled, selected }}
      {...readers}
      testID={testID}
      style={[at(rect), styles.control, selected && styles.controlOn, disabled && styles.off, style]}>
      {children}
    </View>
  );
}
const ACTIVATE = [{ name: 'activate' }];

/** Practice: how well it goes. Else health, shield and score. */
export function Status({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const practice = useView(hud, false, (v) => v.practice !== null);
  return practice ? <PracticeStats hud={hud} rect={rect} /> : <Vitals hud={hud} rect={rect} />;
}

const bonusLine = (v: HudView): string =>
  [v.bonusPoints != null ? formatBonusPoints(v.bonusPoints) : '', v.alive && v.shield ? shieldText(v.shield.msLeft) : ''].filter(Boolean).join('  ');

function PracticeStats({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const stats = useView(hud, '', ({ practice: p }) => (p ? `HITS ${p.hits}   KILLS ${p.kills}   ACC ${formatAccuracy(p.shots, p.hits)}` : ''));
  const bonus = useView(hud, '', bonusLine);
  return (
    <Panel rect={rect} testID="hud-practice">
      <View style={styles.row}>
        <H style={[styles.kicker, { color: color.accent }]}>PRACTICE</H>
        <H style={[styles.small, { color: color.warn }]}>{bonus}</H>
      </View>
      <H style={styles.numbers}>{stats}</H>
    </Panel>
  );
}

function Vitals({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const hp = useView(hud, 0, (v) => Math.max(0, Math.round(v.health)));
  const max = useView(hud, 100, (v) => v.maxHealth);
  const shield = useView(hud, 0, (v) => (v.alive && v.shield && v.maxHealth > 0 ? Math.round(100 * clamp01(v.shield.hp / v.maxHealth)) : 0));
  const tag = useView(hud, '', (v) => (v.protectedMs > 0 && v.alive ? `SHIELD ${(v.protectedMs / 1000).toFixed(1)}s` : bonusLine(v)));
  const kills = useView(hud, 0, (v) => v.kills);
  const deaths = useView(hud, 0, (v) => v.deaths);
  const frac = max > 0 ? clamp01(hp / max) : 0;
  return (
    <Panel rect={rect} accessibilityLabel={`Health ${hp} of ${max}, ${kills} tags, tagged ${deaths} times`} testID="hud-vitals">
      <View style={styles.row}>
        <H style={styles.big}>{hp}</H>
        <H style={styles.small}>HP</H>
        <H style={[styles.small, styles.end, { color: color.accent }]}>{tag}</H>
      </View>
      <View style={styles.track}>
        <View style={[styles.bar, { width: `${frac * 100}%`, backgroundColor: healthColorCss(frac) }]} testID="hud-health" />
        {shield > 0 ? <View style={[styles.bar, styles.shieldBar, { width: `${shield}%` }]} /> : null}
      </View>
      <H style={styles.small}>{`K ${kills}   D ${deaths}`}</H>
    </Panel>
  );
}

/** Time left, seconds of the bonus target, team scores. */
export function Clock({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const time = useView(hud, '', (v) => timerText(v.timerMs, v.bonusTimer ?? null));
  const urgent = useView(hud, false, (v) => v.timerMs !== null && v.timerMs <= 30_000);
  const scores = useView(hud, '', (v) => (v.teamPoints ?? v.teamScores ?? []).join(':'));
  const [a, b] = scores.split(':');
  return (
    <View style={[styles.clockColumn, { left: rect.x, top: rect.y, width: rect.w }]} pointerEvents="none">
      {time ? (
        <View style={[styles.panel, styles.pill]} accessible accessibilityRole="timer" testID="hud-timer">
          <H style={[styles.numbers, urgent && { color: color.danger }]}>{time}</H>
        </View>
      ) : null}
      {scores ? (
        <View style={[styles.panel, styles.pill, styles.row]} accessible testID="hud-teams">
          <H style={[styles.numbers, { color: TEAM_COLORS[0] }]}>{`${TEAM_NAMES[0].toUpperCase()} ${a}`}</H>
          <H style={[styles.numbers, { color: TEAM_COLORS[1] }]}>{`${b} ${TEAM_NAMES[1].toUpperCase()}`}</H>
        </View>
      ) : null}
    </View>
  );
}

export function WeaponPanel({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const weapon = useView<AnyWeaponId>(hud, 'blaster', (v) => v.weapon);
  const ammo = useView(hud, 0, (v) => v.ammo);
  const magazine = useView(hud, 1, (v) => v.magazine);
  const pips = useView(hud, '', (v) => (v.special?.selected ? chargePips(v.special.charges, v.special.maxCharges) : ''));
  // In steps of 5 %: a bar that fills in a second needs no more.
  const reload = useView(hud, -1, ({ reload: r }) => (r ? Math.round(20 * clamp01(r.elapsedMs / r.durationMs)) * 5 : -1));
  const timeLeft = useView(hud, 0, ({ special: s }) => (s?.selected && s.totalMs > 0 ? Math.round(100 * clamp01(s.msLeft / s.totalMs)) : 0));
  const special = pips !== '';
  const m = ammoCells(ammo, magazine);
  const low = !special && isLowAmmo(ammo, magazine);
  const fill = reload >= 0 ? reload : special ? timeLeft : (100 * m.filled) / m.cells;
  return (
    <Panel rect={rect} accessibilityLabel={`${weaponName(weapon)}, ${ammo} of ${magazine} rounds${reload >= 0 ? ', reloading' : ''}`} testID="hud-weapon">
      <H style={[styles.name, special && { color: color.warn }]}>{weaponTitle(weapon)}</H>
      <H style={styles.small}>{pips || weaponCaption(weapon)}</H>
      <View style={styles.row}>
        <H style={[styles.big, low && { color: color.danger }]}>{ammo}</H>
        <H style={styles.small}>{`/ ${magazine}`}</H>
        <View style={[styles.track, styles.ammo]}>
          <View style={[styles.bar, { width: `${fill}%`, backgroundColor: reload >= 0 ? color.accent : special ? color.warn : low ? color.danger : color.text2 }]} testID="hud-ammo" />
        </View>
      </View>
    </Panel>
  );
}

export interface Actions {
  /** A whole press: down and up. */
  fire(): void;
  press(id: 'reload' | 'switch' | 'scope'): void;
}

export function FireButton({ hud, rect, actions }: { hud: HudStore; rect: Rect; actions: Actions }) {
  const held = useHud(hud, (s) => s.fireHeld);
  const confirm = useView(hud, false, (v) => v.confirmReady === true);
  const state = useView(hud, 'ready', (v) => v.fireState);
  const label = fireLabel(state, confirm);
  const idle = state !== 'ready' && !confirm;
  return (
    <Control
      rect={rect}
      label={confirm ? 'Yes, this is the player' : 'Fire'}
      disabled={state === 'dead'}
      onActivate={actions.fire}
      style={[styles.fire, idle && styles.fireIdle, held && styles.fireHeld]}
      testID="hud-fire">
      <View style={[styles.fireRing, idle && styles.fireIdle]} />
      <H style={[styles.fireText, idle && { color: color.text3 }]}>{label}</H>
    </Control>
  );
}

export function ActionButtons({ hud, scope, reload, change, actions }: { hud: HudStore; scope: Rect; reload: Rect; change: Rect; actions: Actions }) {
  const dead = useView(hud, false, (v) => v.fireState === 'dead');
  const reloading = useView(hud, false, (v) => v.reload !== null);
  const zoom = useView(hud, 1, (v) => v.zoom);
  const scopeZoom = useView(hud, 1.5, (v) => v.scopeZoom);
  const next = useView<AnyWeaponId>(hud, 'rifle', (v) => v.nextWeapon);
  const badge = useView(hud, '', ({ special: s }) => (s && !s.selected ? specialBadge(s.weapon, s.msLeft) : ''));
  const scoped = zoom > 1.001;
  return (
    <>
      <Control rect={scope} label={scoped ? 'Scope off' : `Scope, ${scopeZoom} times`} selected={scoped} disabled={dead} onActivate={() => actions.press('scope')} testID="hud-scope">
        <H style={styles.action}>{scopeLabel(zoom, scopeZoom)}</H>
        <H style={styles.tiny}>SCOPE</H>
      </Control>
      <Control rect={reload} label="Reload" selected={reloading} disabled={dead} onActivate={() => actions.press('reload')} testID="hud-reload">
        <H style={styles.tiny}>RELOAD</H>
      </Control>
      <Control
        rect={change}
        label={`Switch to ${weaponName(next)}${badge ? `, bonus weapon ${badge}` : ''}`}
        disabled={dead}
        onActivate={() => actions.press('switch')}
        testID="hud-switch">
        <H style={styles.tiny}>SWITCH</H>
        <H style={[styles.tiny, { color: badge ? color.warn : color.text }]}>{badge || weaponShortName(next)}</H>
      </Control>
    </>
  );
}

export function MenuButton({ rect, onActivate }: { rect: Rect; onActivate(): void }) {
  return (
    <Control rect={rect} label="Menu" onActivate={onActivate} testID="hud-menu">
      <H style={styles.tiny}>MENU</H>
    </Control>
  );
}

/** Practice: what the player can do about the targets' place (ADR-0031). */
export function MotionChip({ hud, rect, onActivate }: { hud: HudStore; rect: Rect; onActivate(): void }) {
  const { chip, chipMuted } = useHud(hud, (s) => s.motion);
  if (!chip) return null;
  return (
    <Control rect={rect} label={chip.toLowerCase()} disabled={chipMuted} onActivate={onActivate} style={styles.chip} testID="hud-motion">
      <H numberOfLines={2} style={styles.tiny}>
        {chip}
      </H>
    </Control>
  );
}

/** Who hit you, and rewards. Newest at the bottom, on the weapon panel. */
export function Notices({ hud, rect, end }: { hud: HudStore; rect: Rect; end: boolean }) {
  const notices = useHud(hud, (s) => s.notices);
  return (
    <View style={[at(rect), styles.notices, end && styles.noticesEnd]} pointerEvents="none" testID="hud-notices">
      {notices.map((n) => (
        <View key={n.id} style={[styles.panel, styles.notice]}>
          <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} variant="strong" style={{ color: NOTICE_INK[n.kind] }}>
            {n.kind === 'hit' ? `HIT BY ${n.shooter} ${n.text}` : n.text}
          </LiveText>
        </View>
      ))}
    </View>
  );
}
const NOTICE_INK: Record<HudState['notices'][number]['kind'], string> = { hit: color.danger, reward: color.warn, shield: color.accent, end: color.text3 };

/** Countdown, "MATCH OVER", and who got you. The word ELIMINATED is part of the drawing. */
export function Banner({ hud }: { hud: HudStore }) {
  const countdown = useHud(hud, (s) => s.countdown);
  const message = useHud(hud, (s) => s.centerMessage);
  const killer = useHud(hud, (s) => s.death?.killerName ?? null);
  const back = useHud(hud, ({ death: d }) => (d && d.respawnInMs !== null ? Math.max(0, Math.ceil(d.respawnInMs / 1000)) : null));
  const dead = useHud(hud, (s) => s.death !== null);
  const text = message ?? countdown;
  if (!text && !dead) return null;
  return (
    <View style={styles.banner} pointerEvents="none" testID="hud-banner">
      {text ? (
        <LiveText maxFontSizeMultiplier={MAX_SCALE} variant="title" style={styles.bannerText}>
          {text}
        </LiveText>
      ) : (
        <View style={[styles.panel, styles.death]} accessible>
          {killer ? <H style={styles.name}>{`BY ${killer}`}</H> : null}
          {back !== null ? <H style={styles.small}>{`BACK IN ${back}`}</H> : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  text: { color: color.text, fontVariant: ['tabular-nums'] },
  small: { color: color.text3, fontSize: 10.5, lineHeight: 14, fontWeight: '600', letterSpacing: 0.4 },
  tiny: { color: color.text2, fontSize: 9.5, lineHeight: 13, fontWeight: '600', letterSpacing: 0.5 },
  kicker: { fontSize: 10.5, lineHeight: 14, fontWeight: '600', letterSpacing: 1.2 },
  name: { fontSize: 13, lineHeight: 17, fontWeight: '600' },
  numbers: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  big: { fontSize: 20, lineHeight: 24, fontWeight: '600' },
  action: { fontSize: 14, lineHeight: 18, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  end: { marginLeft: 'auto' },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, justifyContent: 'center', overflow: 'hidden' },
  track: { height: 4, borderRadius: 2, backgroundColor: color.line2, overflow: 'hidden' },
  ammo: { flex: 1 },
  bar: { height: '100%' },
  shieldBar: { position: 'absolute', left: 0, top: 0, backgroundColor: color.accent, opacity: 0.7 },
  clockColumn: { position: 'absolute', alignItems: 'center', gap: 4 },
  pill: { height: 32, borderRadius: 16 },
  control: { alignItems: 'center', justifyContent: 'center', borderRadius: 14, borderWidth: 1, borderColor: color.hudBorder, backgroundColor: color.hudPanel },
  controlOn: { borderColor: color.accent, backgroundColor: color.accentSoft },
  off: { opacity: 0.45 },
  fire: { borderRadius: 48, borderWidth: 1.5, borderColor: color.accent },
  fireRing: { position: 'absolute', left: 8, right: 8, top: 8, bottom: 8, borderRadius: 40, borderWidth: 1, borderColor: color.accentLine },
  fireIdle: { borderColor: color.line3 },
  fireHeld: { backgroundColor: 'rgba(143, 211, 202, 0.32)' },
  fireText: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: 1 },
  chip: { paddingHorizontal: 12, borderRadius: radius.md },
  notices: { justifyContent: 'flex-end', alignItems: 'flex-start', gap: 4, overflow: 'hidden' },
  noticesEnd: { alignItems: 'flex-end' },
  notice: { paddingVertical: 2 },
  banner: { position: 'absolute', left: 0, right: 0, top: '56%', alignItems: 'center' },
  bannerText: { textAlign: 'center' },
  death: { alignItems: 'center', paddingVertical: 6 },
});
