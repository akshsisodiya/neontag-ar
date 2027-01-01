// The parts of the match HUD: the web app's (client/src/game/Hud.ts, ui/game.css; change both together). They show; fingers are the
// TouchPad's business. Screen readers activate a button themselves, without a touch.

import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import { useHud, type HudStore } from '../../app/hudStore';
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
  hintText,
  healthLevel,
  isLowAmmo,
  pingLevel,
  scopeLabel,
  shieldText,
  specialBadge,
  timerText,
  weaponCaption,
  weaponDef,
  weaponName,
  weaponShortName,
  weaponTitle,
  whoLabel,
  type AnyWeaponId,
  type HudView,
  type NoticeRow,
  type WhoChoice,
} from '../../logic';
import { color, font } from '../../theme/tokens';
import { LiveText, T } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { Appear, Bump, Count } from '../../ui/motion';
import { CLOCK_GAP, FEED, FIRE, isLow, type ButtonId, type ListId, type Rect } from './layout';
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

interface ControlProps {
  hud: HudStore;
  id: ButtonId | 'fire';
  rect: Rect;
  label: string;
  onActivate(): void;
  selected?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID: string;
}

function Control({ hud, id, rect, label, onActivate, selected, disabled = false, style, children, testID }: ControlProps) {
  const pressed = useHud(hud, (s) => s.pressed === id) && !disabled;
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
      style={[at(rect), styles.control, style, (selected || pressed) && styles.controlOn, pressed && styles.pressed, disabled && styles.off]}>
      {children}
    </View>
  );
}
const ACTIVATE = [{ name: 'activate' }];

/** Practice: how well it goes. Else health, shield and score. */
export function Status({ hud, rect, practice }: { hud: HudStore; rect: Rect; practice: Rect }) {
  return useView(hud, false, (v) => v.practice !== null) ? <PracticeStats hud={hud} rect={practice} /> : <Vitals hud={hud} rect={rect} />;
}

/** "HITS 3": a quiet word and a number that counts. */
function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <H style={styles.stat}>
      {`${label} `}
      <H style={styles.statValue}>{value}</H>
    </H>
  );
}

const bonusPoints = (v: HudView): string => (v.bonusPoints != null ? formatBonusPoints(v.bonusPoints) : '');
const bonusShield = (v: HudView): string => (v.alive && v.shield ? shieldText(v.shield.msLeft) : '');

function PracticeStats({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const hits = useView(hud, 0, (v) => v.practice?.hits ?? 0);
  const kills = useView(hud, 0, (v) => v.practice?.kills ?? 0);
  const accuracy = useView(hud, '', ({ practice: p }) => (p ? formatAccuracy(p.shots, p.hits) : ''));
  const points = useView(hud, '', bonusPoints);
  const shield = useView(hud, '', bonusShield);
  return (
    <View style={[styles.panel, styles.practice, { left: rect.x, top: rect.y, maxWidth: rect.w }]} accessible testID="hud-practice">
      <View style={styles.row}>
        <H style={[styles.caption, { color: color.accent }]}>PRACTICE</H>
        <H style={[styles.bonus, styles.end]}>{points}</H>
        {shield ? <H style={styles.shieldTag}>{shield}</H> : null}
      </View>
      <View style={[styles.baseline, styles.stats]}>
        <Stat label="HITS" value={hits} />
        <Stat label="KILLS" value={kills} />
        <Stat label="ACC" value={accuracy} />
      </View>
    </View>
  );
}

/** Health, rounds and waiting time. */
const BAR = '#e8ecee';
const HEALTH_INK = { high: BAR, mid: color.warn, low: color.danger } as const;

function Vitals({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const hp = useView(hud, 0, (v) => Math.max(0, Math.round(v.health)));
  const max = useView(hud, 100, (v) => v.maxHealth);
  const shield = useView(hud, 0, (v) => (v.alive && v.shield && v.maxHealth > 0 ? Math.round(100 * clamp01(v.shield.hp / v.maxHealth)) : 0));
  const shieldTime = useView(hud, '', bonusShield);
  const safe = useView(hud, '', (v) => (v.protectedMs > 0 && v.alive ? `SHIELD ${(v.protectedMs / 1000).toFixed(1)}s` : ''));
  const points = useView(hud, '', bonusPoints);
  const kills = useView(hud, 0, (v) => v.kills);
  const deaths = useView(hud, 0, (v) => v.deaths);
  const frac = max > 0 ? clamp01(hp / max) : 0;
  return (
    <>
      <View accessible style={[at(rect), styles.panel]} accessibilityLabel={`Health ${hp} of ${max}, ${kills} tags, tagged ${deaths} times`} testID="hud-vitals">
        <View style={[styles.baseline, styles.hpRow]}>
          <H style={styles.hp}>{hp}</H>
          <H style={styles.caption}>HP</H>
          <H style={[styles.shieldTag, styles.end]}>{shieldTime}</H>
        </View>
        <View style={styles.track}>
          <View style={[styles.bar, { width: `${frac * 100}%`, backgroundColor: HEALTH_INK[healthLevel(hp, max)] }]} testID="hud-health" />
        </View>
        <View style={styles.shieldTrack}>{shield > 0 ? <View style={[styles.bar, { width: `${shield}%`, backgroundColor: color.accent }]} /> : null}</View>
        <View style={styles.baseline}>
          <Kd label="K" value={kills} />
          <Kd label="D" value={deaths} />
          <H style={styles.bonus}>{points}</H>
        </View>
      </View>
      {safe ? (
        <View style={[styles.panel, styles.safeTag, { left: rect.x, top: rect.y + rect.h + 6 }]} testID="hud-safe">
          <H style={styles.safeText}>{safe}</H>
        </View>
      ) : null}
    </>
  );
}

function Kd({ label, value }: { label: string; value: number }) {
  return (
    <H style={styles.kd}>
      {`${label} `}
      <H style={styles.kdValue}>{value}</H>
    </H>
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
        <View style={[styles.panel, styles.timer, urgent && styles.urgent]} accessible accessibilityRole="timer" testID="hud-timer">
          <View style={[styles.dot, { backgroundColor: urgent ? color.danger : color.accent }]} />
          <H style={[styles.time, urgent && { color: color.danger }]}>{time}</H>
        </View>
      ) : null}
      {scores ? (
        <View style={[styles.panel, styles.teams]} accessible testID="hud-teams">
          <View style={[styles.baseline, styles.team, mine === 0 && { borderBottomColor: TEAM_COLORS[0] }]}>
            <H style={[styles.teamName, { color: TEAM_COLORS[0] }]}>{TEAM_NAMES[0].toUpperCase()}</H>
            <H style={[styles.teamScore, { color: TEAM_COLORS[0] }]}>{a}</H>
          </View>
          <View style={[styles.baseline, styles.team, mine === 1 && { borderBottomColor: TEAM_COLORS[1] }]}>
            <H style={[styles.teamScore, { color: TEAM_COLORS[1] }]}>{b}</H>
            <H style={[styles.teamName, { color: TEAM_COLORS[1] }]}>{TEAM_NAMES[1].toUpperCase()}</H>
          </View>
        </View>
      ) : null}
      {lost ? (
        <Appear style={[styles.panel, styles.lost]} testID="hud-lost">
          <View style={[styles.dot, { backgroundColor: color.danger }]} />
          <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} style={styles.lostText} spoken="Reconnecting…">
            RECONNECTING…
          </LiveText>
        </Appear>
      ) : null}
    </View>
  );
}

export function WeaponPanel({ hud, rect, low = false }: { hud: HudStore; rect: Rect; low?: boolean }) {
  const weapon = useView<AnyWeaponId>(hud, 'blaster', (v) => v.weapon);
  const ammo = useView(hud, 0, (v) => v.ammo);
  const magazine = useView(hud, 1, (v) => v.magazine);
  const pips = useView(hud, '', (v) => (v.special?.selected ? chargePips(v.special.charges, v.special.maxCharges) : ''));
  // In steps of 5 %: a bar that fills in a second needs no more.
  const reload = useView(hud, -1, ({ reload: r }) => (r ? Math.round(20 * clamp01(r.elapsedMs / r.durationMs)) * 5 : -1));
  const timeLeft = useView(hud, 0, ({ special: s }) => (s?.selected && s.totalMs > 0 ? Math.round(100 * clamp01(s.msLeft / s.totalMs)) : 0));
  const special = pips !== '';
  const reloading = reload >= 0;
  const few = !special && isLowAmmo(ammo, magazine);
  const m = ammoCells(ammo, magazine);
  const count = reloading ? color.text3 : special || !few ? color.text : ammo === 0 ? color.danger : color.warn;
  const ink = reloading ? color.accent : few ? color.warn : BAR;
  return (
    <View
      accessible
      style={[at(rect), styles.panel, low ? styles.weaponLow : styles.weapon, special && styles.bonusLine]}
      accessibilityLabel={`${weaponName(weapon)}, ${ammo} of ${magazine} rounds${reloading ? ', reloading' : ''}`}
      testID="hud-weapon">
      <View style={[styles.picture, low && styles.pictureLow]}>
        <WeaponPicture weapon={weapon} width={low ? 66 : 82} height={low ? 30 : 34} />
      </View>
      <View style={styles.row}>
        <View style={[styles.weaponDot, { backgroundColor: weaponDef(weapon).accent }]} />
        <H style={styles.weaponName}>{weaponTitle(weapon)}</H>
      </View>
      <H style={styles.weaponCaption}>{weaponCaption(weapon).toUpperCase()}</H>
      <View style={[styles.row, styles.ammoRow]}>
        <View style={styles.ammoCount}>
          <H style={[styles.ammo, { color: count }]}>{ammo}</H>
          <H style={styles.magazine}>{`/ ${magazine}`}</H>
        </View>
        {special ? (
          <View style={styles.special}>
            <H style={styles.pips}>{pips}</H>
            <View style={styles.track}>
              <View style={[styles.bar, { width: `${reloading ? reload : timeLeft}%`, backgroundColor: reloading ? color.accent : color.warn }]} testID="hud-ammo" />
            </View>
          </View>
        ) : (
          <Cells of={m.cells} lit={reloading ? (reload / 100) * m.cells : m.filled} ink={ink} />
        )}
      </View>
    </View>
  );
}

/** The magazine: a cell per round, at most ten. `lit` can end inside a cell. */
function Cells({ of, lit, ink }: { of: number; lit: number; ink: string }) {
  return (
    <View style={styles.cells} testID="hud-ammo">
      {Array.from({ length: of }, (_, i) => (
        <View key={i} style={styles.cell}>
          <View style={[styles.bar, { width: `${Math.round(100 * clamp01(lit - i))}%`, backgroundColor: ink }]} />
        </View>
      ))}
    </View>
  );
}

export interface Actions {
  /** A whole press: down and up. */
  fire(): void;
  press(id: 'reload' | 'switch' | 'scope'): void;
}

export function FireButton({ hud, rect, actions }: { hud: HudStore; rect: Rect; actions: Actions }) {
  const held = useHud(hud, (s) => s.fireHeld);
  const state = useView(hud, 'ready', (v) => v.fireState);
  const busy = state === 'reloading' || state === 'switching';
  const off = state === 'locked' || state === 'dead';
  const ink = busy ? color.warn : off ? color.text3 : color.text;
  return (
    <Control
      hud={hud}
      id="fire"
      rect={rect}
      label="Fire"
      disabled={state === 'dead'}
      onActivate={actions.fire}
      style={[styles.fire, busy && styles.fireBusy, off && styles.fireOff, held && styles.fireHeld]}
      testID="hud-fire">
      <View style={[styles.fireRing, busy && styles.fireRingBusy, off && styles.fireRingOff]} />
      <Icon name="hudFire" size={26} ink={ink} />
      <H style={[styles.fireText, { color: ink }]}>{fireLabel(state)}</H>
    </Control>
  );
}

const ICON_INK = '#dde2e5';

/** @param scope null: the list behind WHO? covers it. */
export function ActionButtons({ hud, scope, reload, change, actions }: { hud: HudStore; scope: Rect | null; reload: Rect; change: Rect; actions: Actions }) {
  const dead = useView(hud, false, (v) => v.fireState === 'dead');
  const reloading = useView(hud, false, (v) => v.reload !== null);
  const zoom = useView(hud, 1, (v) => v.zoom);
  const scopeZoom = useView(hud, 1.5, (v) => v.scopeZoom);
  const next = useView<AnyWeaponId>(hud, 'rifle', (v) => v.nextWeapon);
  const badge = useView(hud, '', ({ special: s }) => (s && !s.selected ? specialBadge(s.weapon, s.msLeft) : ''));
  const scoped = zoom > 1.001;
  const on = (active: boolean) => active && { color: color.accent };
  return (
    <>
      {scope ? (
        <Control hud={hud} id="scope" rect={scope} label={scoped ? 'Scope off' : `Scope, ${scopeZoom} times`} selected={scoped} disabled={dead} onActivate={() => actions.press('scope')} style={styles.overGun} testID="hud-scope">
          <Icon name="hudScope" ink={scoped ? color.accent : ICON_INK} />
          <H style={[styles.action, on(scoped)]}>{scopeLabel(zoom, scopeZoom)}</H>
        </Control>
      ) : null}
      <Control hud={hud} id="reload" rect={reload} label="Reload" selected={reloading} disabled={dead} onActivate={() => actions.press('reload')} style={styles.overGun} testID="hud-reload">
        <Icon name="hudReload" ink={reloading ? color.accent : ICON_INK} />
        <H style={[styles.action, on(reloading)]}>RELOAD</H>
      </Control>
      <Control
        hud={hud}
        id="switch"
        rect={change}
        label={`Switch to ${weaponName(next)}${badge ? `, bonus weapon ${badge}` : ''}`}
        disabled={dead}
        onActivate={() => actions.press('switch')}
        style={badge !== '' && styles.bonusLine}
        testID="hud-switch">
        <Icon name="hudSwap" ink={badge ? color.warn : ICON_INK} />
        <H style={[styles.action, badge !== '' && styles.badge]}>{badge || weaponShortName(next)}</H>
      </Control>
    </>
  );
}

interface TopButtonProps {
  hud: HudStore;
  rect: Rect;
  onActivate(): void;
}

export function MenuButton({ hud, rect, onActivate }: TopButtonProps) {
  return (
    <Control hud={hud} id="menu" rect={rect} label="Menu" onActivate={onActivate} style={styles.topButton} testID="hud-menu">
      <Icon name="hudMenu" ink={color.text2} />
    </Control>
  );
}

/** Practice only: a match is left through the menu, with a question. */
export function ExitButton({ hud, rect, onActivate }: TopButtonProps) {
  return (
    <Control hud={hud} id="exit" rect={rect} label="Leave practice" onActivate={onActivate} style={styles.topButton} testID="hud-exit">
      <H style={styles.exit}>EXIT</H>
    </Control>
  );
}

/** Colour, and how many of the four bars are lit. */
const PING = {
  none: { ink: color.text2, bars: 3 },
  good: { ink: color.text2, bars: 4 },
  ok: { ink: color.warn, bars: 3 },
  bad: { ink: color.danger, bars: 2 },
} as const;
const PING_BARS = [3, 5, 7.5, 10];

export function Ping({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const online = useView(hud, false, (v) => v.pingMs !== null);
  const text = useView(hud, '', (v) => formatPing(v.pingMs ?? 0));
  const { ink, bars } = PING[useView(hud, 'none', (v) => pingLevel(v.pingMs ?? 0))];
  if (!online) return null;
  return (
    <View style={[at(rect), styles.pingPlace]} pointerEvents="none" testID="hud-ping">
      <View style={[styles.panel, styles.ping]}>
        <View style={styles.pingBars}>
          {PING_BARS.map((height, i) => (
            <View key={height} style={{ width: 2, height, backgroundColor: i < bars ? ink : 'rgba(255, 255, 255, 0.2)' }} />
          ))}
        </View>
        <H style={[styles.pingText, bars === 2 && { color: ink }]}>{text}</H>
      </View>
    </View>
  );
}

/** The list behind WHO? lies over these places. */
const listOpen = (v: HudView): boolean => !!v.who?.choices;

/** Who got whom, newest first. */
export function Feed({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const feed = useHud(hud, (s) => s.feed);
  const covered = useView(hud, false, listOpen);
  if (covered) return null;
  return (
    <View style={[at(rect), styles.feed]} pointerEvents="none" accessibilityLiveRegion="polite" testID="hud-feed">
      {feed
        .slice(-FEED.rows)
        .reverse()
        .map(({ id, entry: { killer, victim, weapon, headshot, involvesMe } }) => (
          <Appear
            key={id}
            way="right"
            accessible
            accessibilityLabel={`${killer.name} tagged ${victim.name}${headshot ? ', headshot' : ''}`}
            style={[styles.panel, styles.feedRow, involvesMe && styles.strongLine]}>
            <H style={[styles.feedName, { color: killer.color }]}>{killer.name.toUpperCase()}</H>
            <Icon name="hudArrow" size={14} ink={color.text3} />
            <H style={[styles.feedName, { color: victim.color }]}>{victim.name.toUpperCase()}</H>
            <H style={styles.feedWeapon}>{weaponShortName(weapon)}</H>
            {headshot ? <Icon name="crosshair" size={12} ink={color.warn} /> : null}
          </Appear>
        ))}
    </View>
  );
}

/** Corrects a name: WHO? for a person without a sure one, NOT ANNA takes hers away. The open list takes its place. */
export function WhoButton({ hud, rect, onActivate, end }: TopButtonProps & { end: boolean }) {
  const shown = useView(hud, false, (v) => !!v.who && v.who.choices === null);
  const not = useView(hud, false, (v) => v.who?.kind === 'not');
  const name = useView(hud, '', (v) => v.who?.name ?? '');
  if (!shown) return null;
  return (
    <Control hud={hud} id="who" rect={rect} label={not ? `This is not ${name}` : 'Who is this?'} onActivate={onActivate} style={[styles.whoPlace, end && styles.whoEnd]} testID="hud-who">
      <View style={[styles.panel, styles.who, !not && styles.whoAsk]}>
        <H style={[styles.whoText, !not && { color: color.accent }]}>{whoLabel({ kind: not ? 'not' : 'who', name })}</H>
      </View>
    </Control>
  );
}

interface WhoListProps {
  hud: HudStore;
  choices: readonly WhoChoice[];
  /** One per choice, and the last one closes the list. */
  cells: readonly Rect[];
  onActivate(id: ListId): void;
}

/** "Who is this?" The likeliest first. */
export function WhoList({ hud, choices, cells, onActivate }: WhoListProps) {
  const cell = [styles.choice, cells[0].w < 90 && styles.choiceNarrow];
  return (
    <>
      {choices.map(({ playerId, name, color: ink }, i) => (
        <Control key={playerId} hud={hud} id={`pick:${playerId}`} rect={cells[i]} label={`This is ${name}`} onActivate={() => onActivate(`pick:${playerId}`)} style={cell} testID={`hud-pick-${playerId}`}>
          <View style={[styles.choiceMark, { backgroundColor: ink }]} />
          <H style={styles.choiceName}>{name}</H>
        </Control>
      ))}
      <Control hud={hud} id="close" rect={cells[choices.length]} label="Close the list" onActivate={() => onActivate('close')} style={cell} testID="hud-who-close">
        <Icon name="hudClose" size={14} ink={color.text2} />
        <H style={[styles.choiceName, { color: color.text2 }]}>Close</H>
      </Control>
    </>
  );
}

/** What helps when somebody gets no name. */
export function Hint({ hud, rect }: { hud: HudStore; rect: Rect }) {
  const hint = useView(hud, null, (v) => v.hint ?? null);
  const dead = useHud(hud, (s) => s.death !== null);
  if (!hint || dead) return null;
  return (
    <View style={[at(rect), styles.hintPlace]} pointerEvents="none" testID="hud-hint">
      <Appear way="up" style={[styles.panel, styles.hint]}>
        <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={2} style={styles.hintText}>
          {hintText(hint)}
        </LiveText>
      </Appear>
    </View>
  );
}

/** For testers: what the naming knows about everybody in view, and the button for "there is a player in front of me without a name". */
export function ReportPanel({ hud, rect, button, onMissed }: { hud: HudStore; rect: Rect; button: Rect; onMissed(): void }) {
  const report = useHud(hud, (s) => s.report);
  const covered = useView(hud, false, listOpen);
  if (!report) return null;
  return (
    <>
      <View style={[at(rect), styles.report]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID="hud-report">
        <T allowFontScaling={false} style={styles.reportText}>
          {covered ? '' : report.lines || 'nobody found'}
        </T>
      </View>
      <Control hud={hud} id="missed" rect={button} label="Missed: a player in front of me has no name" onActivate={onMissed} testID="hud-missed">
        <H style={styles.exit}>MISSED</H>
        {report.missed > 0 ? <H style={styles.missedCount}>{report.missed}</H> : null}
      </Control>
    </>
  );
}

/** Practice: what the player can do about the targets' place (ADR-0031). */
export function MotionChip({ hud, rect, onActivate }: { hud: HudStore; rect: Rect; onActivate(): void }) {
  const { chip, chipMuted } = useHud(hud, (s) => s.motion);
  if (!chip) return null;
  return (
    <Control hud={hud} id="motion" rect={rect} label={chip.toLowerCase()} disabled={chipMuted} onActivate={onActivate} style={styles.chipPlace} testID="hud-motion">
      <View style={[styles.panel, styles.chip, chipMuted && styles.chipMuted]}>
        <H numberOfLines={2} style={[styles.chipText, chipMuted && { color: color.text2 }]}>
          {chip}
        </H>
      </View>
    </Control>
  );
}

/** Who hit you, and rewards. Newest at the bottom, on the weapon panel. */
export function Notices({ hud, rect, end }: { hud: HudStore; rect: Rect; end: boolean }) {
  const notices = useHud(hud, (s) => s.notices);
  // The panel in the middle says who it was, and there is no room beside it.
  const dead = useHud(hud, (s) => s.death !== null);
  const covered = useView(hud, false, listOpen) && end;
  return (
    <View style={[at(rect), styles.notices, end && styles.noticesEnd]} pointerEvents="none" testID="hud-notices">
      {dead || covered ? null : notices.map((n) => <Notice key={n.id} n={n} end={end} />)}
    </View>
  );
}

const NOTICE = {
  hit: { ink: color.text, line: 'rgba(229, 134, 122, 0.4)' },
  reward: { ink: color.warn, line: 'rgba(226, 196, 143, 0.4)' },
  shield: { ink: color.accent, line: 'rgba(143, 211, 202, 0.4)' },
  end: { ink: color.text3, line: color.hudBorder },
} as const;

function Notice({ n, end }: { n: NoticeRow; end: boolean }) {
  const { ink, line } = n.kind === 'hit' && n.shielded > 0 ? { ink: color.text, line: NOTICE.shield.line } : NOTICE[n.kind];
  return (
    <Appear way="pop" style={styles.noticeRow}>
      <Bump of={n.text} from={end ? 'right' : 'left'}>
        <View style={[styles.panel, styles.notice, { borderColor: line }]}>
          {n.kind === 'hit' ? (
            <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1} spoken={`Hit by ${n.shooter} ${n.text}`} style={styles.noticeText}>
              {'HIT BY '}
              <H style={[styles.noticeText, { color: n.color }]}>{n.shooter.toUpperCase()}</H>
              <H style={[styles.noticeAmount, n.shielded > 0 && { color: color.accent }]}>{`  ${n.text}`}</H>
            </LiveText>
          ) : (
            <LiveText maxFontSizeMultiplier={MAX_SCALE} numberOfLines={2} style={[styles.noticeText, { color: ink }]}>
              {n.text}
            </LiveText>
          )}
        </View>
      </Bump>
    </Appear>
  );
}

/** Countdown, "MATCH OVER", and who got you. The word ELIMINATED is part of the drawing. */
export function Banner({ hud, w, h }: { hud: HudStore; w: number; h: number }) {
  const countdown = useHud(hud, (s) => s.countdown);
  const message = useHud(hud, (s) => s.centerMessage);
  const dead = useHud(hud, (s) => s.death !== null);
  if (message) {
    return (
      <View style={[styles.middle, { top: h * 0.38 - 27 }]} pointerEvents="none" testID="hud-banner">
        <Appear way="pop" style={[styles.panel, styles.message]}>
          <LiveText maxFontSizeMultiplier={MAX_SCALE} style={styles.messageText}>
            {message}
          </LiveText>
        </Appear>
      </View>
    );
  }
  if (countdown) return <Countdown hud={hud} text={countdown} w={w} h={h} />;
  return dead ? <Death hud={hud} h={h} /> : null;
}

function Countdown({ hud, text, w, h }: { hud: HudStore; text: string; w: number; h: number }) {
  // The others recognise this phone by a movement.
  const tilt = useHud(hud, (s) => s.tilt);
  const go = text === 'GO';
  const size = Math.min(w * 0.3, h * 0.3, 150);
  return (
    <View style={[styles.countdown, { paddingBottom: h * 0.44 }]} pointerEvents="none" testID="hud-banner">
      <Count key={text}>
        <LiveText allowFontScaling={false} style={[styles.count, { fontSize: size, lineHeight: size }, go && { color: color.accent }]}>
          {go ? 'GO!' : text}
        </LiveText>
      </Count>
      {tilt ? (
        <LiveText maxFontSizeMultiplier={MAX_SCALE} style={styles.countHint} testID="hud-tilt">
          Hold your phone up and tilt it for 2 seconds
        </LiveText>
      ) : (
        <H style={styles.countSub}>{go ? 'FIGHT' : 'GET READY'}</H>
      )}
    </View>
  );
}

function Death({ hud, h }: { hud: HudStore; h: number }) {
  const killer = useHud(hud, (s) => s.death?.killerName ?? null);
  const ink = useHud(hud, (s) => s.death?.killerColor ?? color.text);
  const back = useHud(hud, ({ death: d }) => (d && d.respawnInMs !== null ? Math.max(0, Math.ceil(d.respawnInMs / 1000)) : null));
  const done = useHud(hud, ({ death: d }) => (d && d.respawnInMs !== null ? Math.round(50 * (1 - clamp01(d.respawnInMs / Math.max(1, d.respawnTotalMs)))) * 2 : 0));
  return (
    <View style={[styles.middle, { top: h * 0.36 + (isLow(h) ? 50 : 40) }]} pointerEvents="none" testID="hud-banner">
      <Appear way="up" style={[styles.panel, styles.death, isLow(h) && styles.deathLow]} accessible>
        {killer ? (
          <H style={styles.deathBy}>
            {'BY '}
            <H style={[styles.deathKiller, { color: ink }]}>{killer.toUpperCase()}</H>
          </H>
        ) : null}
        <H style={styles.deathTimer}>{back === null ? 'WAITING TO RESPAWN' : `RESPAWN IN ${back}`}</H>
        <View style={[styles.track, styles.deathTrack]}>
          <View style={[styles.bar, { width: `${done}%`, backgroundColor: BAR }]} />
        </View>
      </Appear>
    </View>
  );
}

const STRONG = 'rgba(255, 255, 255, 0.18)';
const TRACK = 'rgba(255, 255, 255, 0.14)';

const styles = StyleSheet.create({
  text: { color: color.text, fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  baseline: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  end: { marginLeft: 'auto' },
  panel: { backgroundColor: color.hudPanel, borderColor: color.hudBorder, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, justifyContent: 'center', overflow: 'hidden' },
  strongLine: { borderColor: STRONG },
  bonusLine: { borderColor: 'rgba(226, 196, 143, 0.5)' },
  track: { height: 4, borderRadius: 2, backgroundColor: TRACK, overflow: 'hidden' },
  bar: { height: '100%' },
  dot: { width: 5, height: 5, borderRadius: 2.5 },

  caption: { color: color.text2, fontFamily: font.semibold, fontSize: 10, lineHeight: 13, letterSpacing: 1.2 },
  hpRow: { gap: 5, marginBottom: 4 },
  hp: { fontFamily: font.display, fontSize: 22, lineHeight: 25 },
  shieldTrack: { height: 2, marginTop: 2, marginBottom: 2, borderRadius: 1, overflow: 'hidden' },
  shieldTag: { color: '#a9ddd6', fontFamily: font.semibold, fontSize: 11, lineHeight: 14 },
  kd: { color: color.text2, fontFamily: font.medium, fontSize: 12, lineHeight: 16 },
  kdValue: { color: color.text, fontFamily: font.semibold, fontSize: 12.5, lineHeight: 16 },
  bonus: { color: color.warn, fontFamily: font.semibold, fontSize: 12, lineHeight: 16 },
  safeTag: { position: 'absolute', height: 24, borderColor: color.accentLine },
  safeText: { color: color.accent, fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 0.88 },
  practice: { position: 'absolute', paddingTop: 7, paddingBottom: 6 },
  stats: { gap: 9, marginTop: 2 },
  stat: { color: color.text2, fontFamily: font.medium, fontSize: 11, lineHeight: 20, letterSpacing: 0.44 },
  statValue: { fontFamily: font.display, fontSize: 15, lineHeight: 20, letterSpacing: 0 },

  clockColumn: { position: 'absolute', alignItems: 'center', gap: CLOCK_GAP },
  timer: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 32, minWidth: 80, borderRadius: 16, paddingHorizontal: 14 },
  time: { fontFamily: font.display, fontSize: 15, lineHeight: 18, letterSpacing: 0.3 },
  urgent: { borderColor: 'rgba(229, 134, 122, 0.45)' },
  teams: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 28, borderRadius: 14 },
  team: { gap: 5, borderBottomWidth: 1, borderBottomColor: 'transparent' },
  teamName: { fontFamily: font.semibold, fontSize: 11, lineHeight: 18, letterSpacing: 0.88 },
  teamScore: { fontFamily: font.display, fontSize: 14, lineHeight: 18 },
  lost: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 28, borderRadius: 14, borderColor: 'rgba(229, 134, 122, 0.5)', backgroundColor: 'rgba(12, 14, 16, 0.86)' },
  lostText: { color: color.text, fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 1.1 },

  weapon: { paddingHorizontal: 14, borderRadius: 14 },
  weaponLow: { borderRadius: 14 },
  picture: { position: 'absolute', top: 8, right: 12 },
  pictureLow: { top: 6, right: 9 },
  weaponDot: { width: 6, height: 6, borderRadius: 3 },
  weaponName: { fontFamily: font.display, fontSize: 14, lineHeight: 17, flexShrink: 1 },
  weaponCaption: { color: color.text2, fontFamily: font.semibold, fontSize: 9.5, lineHeight: 13, letterSpacing: 1.14, marginTop: 2 },
  ammoRow: { gap: 12, marginTop: 4 },
  ammoCount: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  ammo: { fontFamily: font.display, fontSize: 20, lineHeight: 23 },
  magazine: { color: color.text2, fontFamily: font.medium, fontSize: 12, lineHeight: 15 },
  cells: { flex: 1, flexDirection: 'row', gap: 3, height: 8 },
  cell: { flex: 1, backgroundColor: TRACK },
  special: { flex: 1, gap: 3 },
  pips: { color: color.warn, fontFamily: font.regular, fontSize: 9, lineHeight: 11, letterSpacing: 0.36 },

  control: { alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14, borderWidth: 1, borderColor: STRONG, backgroundColor: color.hudPanel },
  // Large guns reach under these two on small phones.
  overGun: { backgroundColor: 'rgba(12, 14, 16, 0.84)' },
  controlOn: { borderColor: color.accent },
  pressed: { transform: [{ scale: 0.95 }] },
  off: { opacity: 0.4 },
  action: { color: color.text2, fontFamily: font.semibold, fontSize: 9.5, lineHeight: 12, letterSpacing: 0.95 },
  badge: { color: color.warn, letterSpacing: 0.4 },
  topButton: { borderRadius: 12, borderColor: color.hudBorder },
  exit: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 1.32 },

  fire: { borderRadius: FIRE / 2, borderWidth: 1.5, borderColor: color.accent, gap: 6 },
  fireRing: { position: 'absolute', left: 7, right: 7, top: 7, bottom: 7, borderRadius: FIRE / 2, borderWidth: 1, borderColor: 'rgba(143, 211, 202, 0.25)' },
  fireRingBusy: { borderColor: 'rgba(226, 196, 143, 0.25)' },
  fireRingOff: { borderColor: color.hudBorder },
  fireBusy: { borderColor: color.warn },
  fireOff: { borderColor: color.line3, opacity: 0.7 },
  // The dark panel with a third of the accent in it: readable in front of a bright wall too.
  fireHeld: { backgroundColor: 'rgba(54, 77, 76, 0.9)', transform: [{ scale: 0.95 }] },
  // The space after the last letter would push the word to the left.
  fireText: { fontFamily: font.semibold, fontSize: 11, lineHeight: 13, letterSpacing: 1.98, paddingLeft: 2 },

  pingPlace: { alignItems: 'flex-end', justifyContent: 'center' },
  ping: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 26, borderRadius: 13, paddingHorizontal: 10 },
  pingBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 10 },
  pingText: { color: color.text2, fontFamily: font.medium, fontSize: 11, lineHeight: 14 },

  feed: { alignItems: 'flex-end', gap: FEED.gap, overflow: 'hidden' },
  feedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, height: FEED.h, maxWidth: '100%', borderRadius: 6, paddingHorizontal: 9 },
  feedName: { fontFamily: font.semibold, fontSize: 11, lineHeight: 14, flexShrink: 1 },
  feedWeapon: { color: color.text2, fontFamily: font.semibold, fontSize: 9.5, lineHeight: 13, letterSpacing: 0.95 },

  whoPlace: { alignItems: 'flex-start', backgroundColor: 'transparent', borderColor: 'transparent' },
  whoEnd: { alignItems: 'flex-end' },
  who: { height: 36, minWidth: 64, maxWidth: '100%', alignItems: 'center', borderRadius: 18, borderColor: STRONG, backgroundColor: 'rgba(12, 14, 16, 0.84)' },
  whoAsk: { borderColor: color.accent },
  whoText: { fontFamily: font.semibold, fontSize: 12, lineHeight: 16, letterSpacing: 0.6 },
  choice: { flexDirection: 'row', justifyContent: 'flex-start', gap: 8, paddingHorizontal: 10, borderRadius: 10, backgroundColor: 'rgba(12, 14, 16, 0.92)' },
  choiceNarrow: { gap: 5, paddingHorizontal: 6 },
  choiceMark: { width: 4, height: 18, borderRadius: 2 },
  choiceName: { fontFamily: font.semibold, fontSize: 13, lineHeight: 18, flexShrink: 1 },
  hintPlace: { alignItems: 'center', justifyContent: 'center' },
  hint: { minHeight: 32, maxWidth: '100%', paddingVertical: 4, borderRadius: 10, borderColor: STRONG, backgroundColor: 'rgba(12, 14, 16, 0.86)' },
  hintText: { color: color.text, fontFamily: font.medium, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  report: { overflow: 'hidden' },
  reportText: { alignSelf: 'flex-start', paddingHorizontal: 4, color: color.text, backgroundColor: 'rgba(12, 14, 16, 0.6)', fontFamily: font.medium, fontSize: 8.5, lineHeight: 11 },
  missedCount: { position: 'absolute', right: 6, top: 3, color: color.warn, fontFamily: font.semibold, fontSize: 10, lineHeight: 12 },

  chipPlace: { alignItems: 'flex-start', backgroundColor: 'transparent', borderColor: 'transparent' },
  chip: { minHeight: 36, maxWidth: '100%', borderRadius: 18, borderColor: 'rgba(226, 196, 143, 0.35)' },
  chipMuted: { borderColor: color.hudBorder },
  chipText: { color: color.warn, fontFamily: font.semibold, fontSize: 11, lineHeight: 14, letterSpacing: 0.6 },

  notices: { justifyContent: 'flex-end', alignItems: 'flex-start', gap: 4, overflow: 'hidden' },
  noticesEnd: { alignItems: 'flex-end' },
  noticeRow: { maxWidth: '100%' },
  notice: { minHeight: 28, borderRadius: 6, paddingVertical: 4 },
  noticeText: { color: color.text, fontFamily: font.semibold, fontSize: 12, lineHeight: 18, letterSpacing: 0.72 },
  noticeAmount: { color: color.danger, fontFamily: font.display, fontSize: 14, lineHeight: 18, letterSpacing: 0 },

  countdown: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(13, 15, 17, 0.62)' },
  count: { color: color.text, fontFamily: font.display, letterSpacing: -2, textAlign: 'center' },
  countSub: { color: color.text2, fontFamily: font.semibold, fontSize: 12, lineHeight: 16, letterSpacing: 3.6, marginTop: 6, paddingLeft: 3.6 },
  countHint: { color: color.text, fontFamily: font.semibold, fontSize: 15, lineHeight: 20, marginTop: 6, paddingHorizontal: 24, textAlign: 'center' },
  middle: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  message: { borderRadius: 16, borderColor: STRONG, backgroundColor: 'rgba(12, 14, 16, 0.86)', paddingHorizontal: 24, paddingVertical: 12 },
  messageText: { color: color.text, fontFamily: font.display, fontSize: 22, lineHeight: 28, letterSpacing: 2.64 },
  death: { width: '78%', maxWidth: 300, alignItems: 'center', gap: 5, paddingHorizontal: 14, paddingTop: 7, paddingBottom: 11 },
  // Beside the buttons.
  deathLow: { maxWidth: 224 },
  deathBy: { color: color.text2, fontFamily: font.semibold, fontSize: 11, lineHeight: 19, letterSpacing: 1.54 },
  deathKiller: { fontFamily: font.display, fontSize: 15, lineHeight: 19, letterSpacing: 1.2 },
  deathTimer: { color: color.text2, fontFamily: font.medium, fontSize: 12, lineHeight: 16, letterSpacing: 1.44 },
  deathTrack: { alignSelf: 'stretch', marginTop: 2 },
});
