// What the lobby shows in sheets: settings or rules, invitation, one player, own character, movement of this phone.

import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LobbyPictures } from '../../draw/lobbyPictures';
import {
  KICK_SURE_MS,
  MAX_PLAYERS,
  MOTION_WHY,
  SETTINGS_OPTIONS,
  TEAM_NAMES,
  durationLabel,
  matchRule,
  modeLabel,
  placeLabel,
  placeRule,
  playerFacts,
  settingsFacts,
  type GameSettings,
  type MotionStatus,
  type StagePlayer,
} from '../../logic';
import { color, font, radius } from '../../theme/tokens';
import { Button, MAX_FONT_SCALE, Segmented, T } from '../../ui/components';
import { Icon } from '../../ui/Icon';
import { OutfitSwatch } from '../../ui/OutfitSwatch';
import { Sheet } from '../../ui/Sheet';
import { BarButton } from './bars';
import { Figure, Heads } from './Figure';
import { QrCode } from './QrCode';

const useNarrow = (): boolean => useWindowDimensions().width < 700;

// --- settings ------------------------------------------------------------------------------------------------------------

type Key = keyof GameSettings;
interface Setting<K extends Key> {
  key: K;
  label: string;
  text(v: GameSettings[K]): string;
}
const setting = <K extends Key>(key: K, label: string, text: (v: GameSettings[K]) => string): Setting<K> => ({ key, label, text });
const SETTINGS = [
  setting('durationSec', 'Match length', durationLabel),
  setting('place', 'Place', placeLabel),
  setting('mode', 'Mode', modeLabel),
  setting('killLimit', 'Kill limit', (v) => (v === 0 ? 'None' : String(v))),
  setting('maxHealth', 'Health', String),
  setting('respawnSec', 'Respawn', (v) => `${v} s`),
  setting('bonuses', 'Bonus targets', (v) => (v ? 'On' : 'Off')),
] as unknown as ReadonlyArray<Setting<Key>>;

interface SettingsSheetProps {
  settings: GameSettings;
  host: boolean;
  hostName: string;
  online: boolean;
  onChange<K extends Key>(key: K, value: GameSettings[K]): void;
  onClose(): void;
}

export function SettingsSheet({ settings, host, hostName, online, onChange, onClose }: SettingsSheetProps) {
  const { fontScale, width } = useWindowDimensions();
  const narrow = width < 700 * Math.min(MAX_FONT_SCALE, Math.max(1, fontScale));
  const notes = (
    <>
      <T variant="note" testID="lobby-rule-note">
        {matchRule(settings, settings.mode === 'teams')}
      </T>
      <T variant="note" testID="lobby-place-note">
        {placeRule(settings.place)}
      </T>
    </>
  );
  return (
    <Sheet
      title={host ? 'Match settings' : 'Match rules'}
      sub={host ? 'Changes apply at once for everyone' : `Only ${hostName}, the host, can change them`}
      maxWidth={1000}
      done="Done"
      onClose={onClose}
      testID="lobby-settings">
      {host ? (
        <View style={styles.grid}>
          {SETTINGS.map((s) => (
            <View key={s.key} style={narrow ? styles.half : styles.third}>
              <T variant="aside" style={styles.settingLabel}>
                {s.label}
              </T>
              <Segmented
                label={s.label}
                options={(SETTINGS_OPTIONS[s.key] as readonly GameSettings[Key][]).map((v) => ({ value: String(v), label: s.text(v) }))}
                value={String(settings[s.key])}
                disabled={!online}
                fit
                onChange={(text) => {
                  const value = (SETTINGS_OPTIONS[s.key] as readonly GameSettings[Key][]).find((v) => String(v) === text);
                  if (value !== undefined) onChange(s.key, value);
                }}
                testID={`lobby-setting-${s.key}`}
              />
            </View>
          ))}
          <View style={[styles.notes, narrow ? styles.notesNarrow : styles.notesWide]}>{notes}</View>
        </View>
      ) : (
        <>
          <View style={styles.facts}>
            {settingsFacts(settings).map((f) => (
              <View key={f.label} style={styles.fact} accessible accessibilityLabel={`${f.label}: ${f.value}`}>
                <T variant="aside">{f.label}</T>
                <T variant="strong" style={styles.factValue}>
                  {f.value}
                </T>
              </View>
            ))}
          </View>
          <View style={[styles.notes, styles.notesBelow]}>{notes}</View>
        </>
      )}
    </Sheet>
  );
}

// --- invitation ----------------------------------------------------------------------------------------------------------

interface InviteSheetProps {
  pictures: LobbyPictures | null;
  code: string;
  link: string;
  players: number;
  onCopyCode(): void;
  onCopyLink(): void;
  onShare(): void;
  onClose(): void;
}

export function InviteSheet({ pictures, code, link, players, onCopyCode, onCopyLink, onShare, onClose }: InviteSheetProps) {
  const { width, height } = useWindowDimensions();
  const { bottom, top } = useSafeAreaInsets();
  const size = Math.min(width * 0.42, height - top - bottom - 92, 420);
  const big = Math.min(92, Math.max(44, width * 0.1));
  return (
    <Sheet title="Invite players" sub={`${players} of ${MAX_PLAYERS} here`} maxWidth={900} onClose={onClose} bodyStyle={styles.invite} testID="lobby-invite-sheet">
      <QrCode pictures={pictures} text={link} size={size} label={`QR code to join room ${code}`} />
      <View style={styles.inviteText}>
        <BarButton label={`Room code ${code.split('').join(' ')}. Tap to copy.`} onPress={onCopyCode} testID="lobby-invite-code" style={styles.bigCode}>
          <T maxFontSizeMultiplier={1} numberOfLines={1} adjustsFontSizeToFit style={[styles.bigCodeText, { fontSize: big, lineHeight: big * 1.15, letterSpacing: big * 0.09 }]}>
            {code}
          </T>
          <View style={styles.copy}>
            <Icon name="copy" ink={color.text3} />
            <T variant="aside">Copy</T>
          </View>
        </BarButton>
        <View style={styles.actions}>
          <Button label="Share link" icon="share" variant="primary" onPress={onShare} testID="lobby-invite-share" style={styles.action} />
          <Button label="Copy link" icon="link" onPress={onCopyLink} testID="lobby-invite-copy" style={styles.action} />
        </View>
        <T variant="note">Wear different coloured tops so the game can tell you apart. Play in an open, well-lit space.</T>
      </View>
    </Sheet>
  );
}

// --- one player ----------------------------------------------------------------------------------------------------------

interface PlayerSheetProps {
  pictures: LobbyPictures | null;
  p: StagePlayer;
  /** The colours of the scan. */
  outfit: string | null | undefined;
  /** Names of the players who look like them. */
  alike: readonly string[];
  canKick: boolean;
  online: boolean;
  onKick(): void;
  onClose(): void;
}

const PERSON_GLOW = { at: 0.45, rx: 64, ry: 84, from: '#2b353b', to: '#11141700' };

export function PlayerSheet({ pictures, p, outfit, alike, canKick, online, onKick, onClose }: PlayerSheetProps) {
  const state = [p.team === null ? '' : TEAM_NAMES[p.team], p.host ? 'Host' : p.offline ? 'Offline' : p.ready ? 'Ready' : 'Not ready'].filter(Boolean).join(' · ');
  return (
    <Sheet
      title={p.name}
      sub={state}
      maxWidth={560}
      onClose={onClose}
      asideWidth={142}
      aside={
        <View style={styles.person}>
          <Figure pictures={pictures} look={p.look} scanned={p.scanned} pose={p.ready && !p.host && !p.offline ? 'ready' : 'idle'} swatch={p.swatch} offline={p.offline} glow={PERSON_GLOW} below={6} />
          {p.scanned ? <OutfitSwatch swatch={p.swatch} outfit={outfit} style={styles.personColours} testID="lobby-player-colours" /> : null}
        </View>
      }
      bodyStyle={styles.personBody}
      testID="lobby-player-sheet">
      <View style={styles.personFacts}>
        {playerFacts(p, alike).map((f) => (
          <T key={f.title} style={styles.personFact}>
            <T style={[styles.personFact, styles.personTitle]}>{f.title}</T>
            {` ${f.text}`}
          </T>
        ))}
      </View>
      {canKick ? <KickButton name={p.name} online={online} onKick={onKick} /> : null}
    </Sheet>
  );
}

/** Who was removed cannot come back into the room: it takes a second tap. */
function KickButton({ name, online, onKick }: { name: string; online: boolean; onKick(): void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const timer = setTimeout(() => setSure(false), KICK_SURE_MS);
    return () => clearTimeout(timer);
  }, [sure]);
  return (
    <Button
      label={sure ? 'Tap again to remove' : 'Remove from room'}
      accessibilityLabel={sure ? `Tap again to remove ${name} from the room` : `Remove ${name} from the room`}
      icon="kick"
      variant="danger"
      disabled={!online}
      onPress={() => (sure ? onKick() : setSure(true))}
      testID="lobby-kick"
      style={[styles.kick, sure && styles.kickSure]}
    />
  );
}

// --- own character -------------------------------------------------------------------------------------------------------

const LOOK_GLOW = { at: 0.42, rx: 190, ry: 210, from: '#38444b', to: '#14191c' };

export function LookSheet({ pictures, p, onPick, onClose }: { pictures: LobbyPictures | null; p: StagePlayer; onPick(look: number): void; onClose(): void }) {
  const narrow = useNarrow();
  return (
    <Sheet title="Your character" maxWidth={900} done="Done" onClose={onClose} bodyStyle={[styles.look, narrow && styles.lookNarrow]} testID="lobby-look-sheet">
      <View style={[styles.lookStage, { minHeight: narrow ? 200 : 236 }]}>
        <Figure pictures={pictures} look={p.look} scanned pose="idle" swatch={p.swatch} zoom={1.04} below={2} glow={LOOK_GLOW} />
      </View>
      <View style={styles.lookPick}>
        <T>{p.scanned ? 'Your top has the colour of your scan.' : 'Scan your outfit and the others see your character, with a top in your colour.'}</T>
        <Heads pictures={pictures} look={p.look} swatch={p.swatch} small={narrow} onPick={onPick} />
      </View>
    </Sheet>
  );
}

// --- movement of this phone ----------------------------------------------------------------------------------------------

export function MotionSheet({ status, onAnswer, onClose }: { status: MotionStatus; onAnswer(shared: boolean): void; onClose(): void }) {
  const text =
    status === 'refused'
      ? `This phone shares no movement: the others confirm you with a tap. You can play as usual. ${MOTION_WHY}`
      : status === 'silent'
        ? `No movement seen from this phone yet. Without it the others confirm you with a tap. ${MOTION_WHY}`
        : MOTION_WHY;
  const shared = status === 'allowed' || status === 'silent';
  const state = shared ? 'Shared in the match' : status === 'refused' ? 'Not shared' : 'Your choice';
  let answers: ReactNode;
  if (shared) answers = <Button label="Stop sharing" onPress={() => onAnswer(false)} testID="lobby-movement-deny" style={styles.action} />;
  else {
    answers = (
      <>
        {status === 'ask' ? <Button label="Don’t allow" onPress={() => onAnswer(false)} testID="lobby-movement-deny" style={styles.action} /> : null}
        <Button label="Allow" variant="primary" onPress={() => onAnswer(true)} testID="lobby-movement-allow" style={styles.action} />
      </>
    );
  }
  return (
    <Sheet title="Movement of this phone" sub={state} onClose={onClose} testID="lobby-motion-sheet">
      <T style={styles.why}>{text}</T>
      <View style={styles.actions}>{answers}</View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 12 },
  third: { width: '31%', flexGrow: 1, gap: 5 },
  half: { width: '47%', flexGrow: 1, gap: 4 },
  settingLabel: { color: color.text3, fontFamily: font.semibold, fontSize: 12 },
  notes: { gap: 4, justifyContent: 'center' },
  notesWide: { width: '64%', flexGrow: 1, paddingLeft: 14, borderLeftWidth: 1, borderLeftColor: color.line2 },
  notesNarrow: { width: '100%' },
  notesBelow: { paddingTop: 12, borderTopWidth: 1, borderTopColor: color.line2 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14, marginTop: 4, marginBottom: 16 },
  fact: { width: '25%', gap: 2, paddingRight: 8 },
  factValue: { fontSize: 15 },
  invite: { flexDirection: 'row', gap: 24 },
  inviteText: { flex: 1, gap: 12, justifyContent: 'space-between' },
  bigCode: { height: undefined, alignSelf: 'flex-start', maxWidth: '100%', marginVertical: 'auto', paddingHorizontal: 0, gap: 16, borderWidth: 0, backgroundColor: 'transparent' },
  bigCodeText: { flexShrink: 1, color: color.text, fontFamily: font.display },
  copy: { alignItems: 'center', gap: 4 },
  actions: { flexDirection: 'row', gap: 10 },
  action: { flex: 1, minHeight: 48 },
  person: { width: 146, height: 182 },
  personColours: { position: 'absolute', right: 10, bottom: 10, width: 34, height: 34, borderRadius: 9, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.42)' },
  personBody: { minHeight: 132, justifyContent: 'space-between' },
  personFacts: { gap: 10 },
  personFact: { fontSize: 14, lineHeight: 21 },
  personTitle: { color: color.text, fontFamily: font.semibold },
  kickSure: { backgroundColor: 'rgba(229, 134, 122, 0.16)' },
  kick: { marginTop: 14, alignSelf: 'flex-start', minWidth: 220, minHeight: 48 },
  look: { flexDirection: 'row', gap: 18 },
  lookNarrow: { gap: 12 },
  lookStage: { width: '27%', minWidth: 140, borderRadius: radius.lg, borderWidth: 1, borderColor: color.line2, backgroundColor: '#14191c', overflow: 'hidden' },
  lookPick: { flex: 1, gap: 12, justifyContent: 'center' },
  why: { fontSize: 14, lineHeight: 21, marginBottom: 16 },
});
