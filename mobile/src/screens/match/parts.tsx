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
  formatPing,
  healthColorCss,
  isLowAmmo,
  pingLevel,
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
import { color, font, radius } from '../../theme/tokens';
import { LiveText, T } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import type { Rect } from './layout';
import { WeaponPicture } from './WeaponPicture';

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
  // Two lines: one is too long for the smallest phones.
  const score = useView(hud, '', ({ practice: p }) => (p ? `HITS ${p.hits}   KILLS ${p.kills}` : ''));
  const accuracy = useView(hud, '', ({ practice: p }) => (p ? `ACCURACY ${formatAccuracy(p.shots, p.hits)}` : ''));
  const bonus = useView(hud, '', bonusLine);
  return (
    <Panel rect={rect} testID="hud-practice">
      <View style={styles.row}>
        <H style={[styles.kicker, { color: color.accent }]}>PRACTICE</H>
        <H style={[styles.small, { color: color.warn }]}>{bonus}</H>
      </View>
      <H style={styles.numbers}>{score}</H>
      <H style={styles.small}>{accuracy}</H>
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
  const mine = useView(hud, null, (v) => v.myTeam);
  const lost = useView(hud, false, (v) => v.connectionLost);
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
          <H style={[styles.numbers, { color: TEAM_COLORS[0] }, mine === 0 && styles.mine]}>{`${TEAM_NAMES[0].toUpperCase()} ${a}`}</H>
          <H style={[styles.numbers, { color: TEAM_COLORS[1] }, mine === 1 && styles.mine]}>{`${b} ${TEAM_NAMES[1].toUpperCase()}`}</H>
        </View>
      ) : null}
      {lost ? (
        <View style={[styles.panel, styles.pill]} testID="hud-lost">
          <LiveText maxFontSizeMultiplier={MAX_SCALE} variant="kicker" style={{ color: color.warn }}>
            Reconnecting…
          </LiveText>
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
      <View style={styles.picture}>
        <WeaponPicture weapon={weapon} width={78} height={32} />
      </View>
      <H style={[styles.name, special && { color: color.warn }]}>{weaponTitle(weapon)}</H>
      <H style={styles.tiny}>{pips || weaponCaption(weapon).toUpperCase()}</H>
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
      <Icon name="hudFire" size={26} ink={idle ? color.text3 : color.text} />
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
        <Icon name="hudScope" size={20} ink={scoped ? color.accent : color.button} />
        <H style={styles.tiny}>{scopeLabel(zoom, scopeZoom)}</H>
      </Control>
      <Control rect={reload} label="Reload" selected={reloading} disabled={dead} onActivate={() => actions.press('reload')} testID="hud-reload">
        <Icon name="hudReload" size={20} ink={reloading ? color.accent : color.button} />
        <H style={styles.tiny}>RELOAD</H>
      </Control>
      <Control
        rect={change}
        label={`Switch to ${weaponName(next)}${badge ? `, bonus weapon ${badge}` : ''}`}
        disabled={dead}
        onActivate={() => actions.press('switch')}
        testID="hud-switch">
        <Icon name="hudSwap" size={20} ink={badge ? color.warn : color.button} />
        <H style={[styles.tiny, badge !== '' && { color: color.warn }]}>{badge || weaponShortName(next)}</H>
      </Control>
    </>
  );
}

export function MenuButton({ rect, onActivate }: { rect: Rect; onActivate(): void }) {
  return (
    <Control rect={rect} label="Menu" onActivate={onActivate} testID="hud-menu">
      <Icon name="hudMenu" size={20} ink={color.iconStrong} />
    </Control>
  );
}

const PING_INK = { none: color.text4, good: color.text3, ok: color.warn, bad: color.danger } as const;

export function Ping({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const online = useView(hud, false, (v) => v.pingMs !== null);
  const text = useView(hud, '', (v) => formatPing(v.pingMs ?? 0));
  const level = useView(hud, 'none', (v) => pingLevel(v.pingMs ?? 0));
  if (!online) return null;
  return (
    <View style={[at(rect), styles.ping]} pointerEvents="none" testID="hud-ping">
      <H style={[styles.small, { color: PING_INK[level] }]}>{text}</H>
    </View>
  );
}

/** Who got whom, newest first. */
export function Feed({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const feed = useHud(hud, (s) => s.feed);
  return (
    <View style={[at(rect), styles.feed]} pointerEvents="none" accessibilityLiveRegion="polite" testID="hud-feed">
      {feed
        .slice(-FEED_ROWS)
        .reverse()
        .map(({ id, entry: { killer, victim, weapon, headshot, involvesMe } }) => (
          <View
            key={id}
            accessible
            accessibilityLabel={`${killer.name} tagged ${victim.name}`}
            style={[styles.panel, styles.feedRow, involvesMe && { borderColor: color.accentLine }]}>
            <H style={[styles.feedName, { color: killer.color }]}>{killer.name}</H>
            <Icon name="hudArrow" size={14} ink={color.text3} />
            <H style={[styles.feedName, { color: victim.color }]}>{victim.name}</H>
            <H style={styles.small}>{`${weaponShortName(weapon)}${headshot ? ' ◎' : ''}`}</H>
          </View>
        ))}
    </View>
  );
}
const FEED_ROWS = 3;

/** Public place, during the countdown: a movement by which the others recognise this phone. */
export function TiltHint({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const tilt = useHud(hud, (s) => s.tilt);
  if (!tilt) return null;
  return (
    <View style={[at(rect), styles.hint]} pointerEvents="none" testID="hud-tilt">
      <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} variant="note" style={styles.hintText}>
        Hold your phone up and tilt it for 2 seconds
      </LiveText>
    </View>
  );
}

/** Whose name is asked for, or could be taken back. */
export const askedName = (v: HudView): string => v.confirmName ?? v.undoName ?? '';

/** Public place: "Anna?" FIRE says yes, this button says no. After a yes it takes the name back. */
export function Ask({ hud, rect, no, onNo }: { hud: HudStore; rect: Rect; no: Rect; onNo(): void }) {
  const name = useView(hud, '', askedName);
  const open = useView(hud, false, (v) => !!v.confirmName);
  if (!name) return null;
  return (
    <>
      <Panel rect={rect} style={styles.ask} accessibilityLabel={open ? `Is this ${name}?` : name} testID="hud-ask">
        <H style={[styles.name, styles.askName, open && { color: color.accent }]}>{name}</H>
        {open ? <H style={[styles.name, { color: color.accent }]}>?</H> : null}
      </Panel>
      <Control rect={no} label={`Not ${name}`} onActivate={onNo} testID="hud-dismiss">
        <Icon name="hudClose" ink={color.iconStrong} />
      </Control>
    </>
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
  const text = message ?? (countdown === 'GO' ? 'GO!' : countdown);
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
  small: { color: color.text3, fontFamily: font.semibold, fontSize: 10.5, lineHeight: 14, letterSpacing: 0.4 },
  tiny: { color: color.text2, fontFamily: font.semibold, fontSize: 9.5, lineHeight: 13, letterSpacing: 0.76 },
  kicker: { fontFamily: font.semibold, fontSize: 10.5, lineHeight: 14, letterSpacing: 1.2 },
  name: { fontFamily: font.display, fontSize: 14, lineHeight: 18 },
  numbers: { fontFamily: font.display, fontSize: 13, lineHeight: 16 },
  picture: { position: 'absolute', right: 10, top: 6 },
  big: { fontFamily: font.display, fontSize: 21, lineHeight: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  end: { marginLeft: 'auto' },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, justifyContent: 'center', overflow: 'hidden' },
  track: { height: 4, borderRadius: 2, backgroundColor: color.line2, overflow: 'hidden' },
  ammo: { flex: 1 },
  bar: { height: '100%' },
  shieldBar: { position: 'absolute', left: 0, top: 0, backgroundColor: color.accent, opacity: 0.7 },
  mine: { textDecorationLine: 'underline' },
  ping: { alignItems: 'flex-end', justifyContent: 'center' },
  feed: { alignItems: 'flex-end', gap: 1, overflow: 'hidden' },
  feedRow: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 20, maxWidth: '100%', borderRadius: 10, paddingHorizontal: 8 },
  feedName: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, flexShrink: 1 },
  hint: { alignItems: 'center', justifyContent: 'center' },
  hintText: { color: color.text, backgroundColor: color.hudPanel, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 2, overflow: 'hidden' },
  ask: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 3 },
  askName: { flexShrink: 1 },
  clockColumn: { position: 'absolute', alignItems: 'center', gap: 4 },
  pill: { height: 32, borderRadius: 16 },
  control: { alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14, borderWidth: 1, borderColor: color.hudBorder, backgroundColor: color.hudPanel },
  controlOn: { borderColor: color.accent, backgroundColor: color.accentSoft },
  off: { opacity: 0.45 },
  fire: { borderRadius: 48, borderWidth: 1.5, borderColor: color.accent },
  fireRing: { position: 'absolute', left: 8, right: 8, top: 8, bottom: 8, borderRadius: 40, borderWidth: 1, borderColor: color.accentLine },
  fireIdle: { borderColor: color.line3 },
  fireHeld: { backgroundColor: 'rgba(143, 211, 202, 0.32)' },
  fireText: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 2 },
  chip: { paddingHorizontal: 12, borderRadius: radius.md },
  notices: { justifyContent: 'flex-end', alignItems: 'flex-start', gap: 4, overflow: 'hidden' },
  noticesEnd: { alignItems: 'flex-end' },
  notice: { paddingVertical: 2 },
  banner: { position: 'absolute', left: 0, right: 0, top: '50%', marginTop: 22, alignItems: 'center' },
  bannerText: { textAlign: 'center' },
  death: { alignItems: 'center', paddingVertical: 6 },
});
