// Room code, share, players, ready / start, match length, own outfit and team.

import { useEffect, useRef, useState } from 'react';
import { Pressable, Share, StyleSheet, View } from 'react-native';
import { useApp } from '../app/AppContext';
import {
  MAX_PLAYERS,
  SETTINGS_OPTIONS,
  TEAM_COLORS,
  TEAM_NAMES,
  durationLabel,
  inviteUrl,
  outfitScanMatters,
  settingsSummary,
  startBlockReason,
  unscannedWarning,
  withPendingSettings,
  type PendingSettings,
  type PlayerState,
  type RoomSnapshot,
  type TeamId,
} from '../logic';
import { color, radius } from '../theme/tokens';
import { Button, Card, Columns, Page, Segmented, T, TARGET, Tag } from '../ui/components';

/** A second tap on Start would only earn an error. */
const START_LOCK_MS = 2000;
/** The host's tap is shown this long while the room's answer is on the way. */
const SETTING_PENDING_MS = 2500;
const LENGTHS = SETTINGS_OPTIONS.durationSec.map((value) => ({ value, label: durationLabel(value) }));
const TEAMS: ReadonlyArray<{ value: TeamId; label: string }> = [
  { value: 0, label: TEAM_NAMES[0] },
  { value: 1, label: TEAM_NAMES[1] },
];

export function LobbyScreen() {
  const { room } = useApp().services.store;
  // Left a moment ago: the controller is already going home.
  return room ? <Lobby room={room} /> : null;
}

function Lobby({ room }: { room: RoomSnapshot }) {
  const app = useApp();
  const { store, conn, server } = app.services;
  const me = store.me();
  const host = store.isHost();
  const online = conn.status === 'open';
  const [starting, setStarting] = useState(false);
  const [pending] = useState<PendingSettings>({});
  const [, renderAgain] = useState(0);
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => {
    const list = timers.current;
    return () => list.forEach(clearTimeout);
  }, []);
  const later = (cb: () => void, ms: number): void => {
    timers.current.push(setTimeout(cb, ms));
  };

  const settings = withPendingSettings(room.settings, pending, Date.now());
  const setLength = (durationSec: number): void => {
    if (!app.send({ t: 'settings', settings: { durationSec } })) return;
    pending.durationSec = { value: durationSec, until: Date.now() + SETTING_PENDING_MS };
    renderAgain((n) => n + 1);
    later(() => renderAgain((n) => n + 1), SETTING_PENDING_MS + 50);
  };
  const start = (): void => {
    if (!app.send({ t: 'start' })) return;
    setStarting(true);
    later(() => setStarting(false), START_LOCK_MS);
  };
  const share = (): void => {
    const link = inviteUrl(server, room.code);
    Share.share({ title: 'NeonTag AR', message: `Join my NeonTag AR laser-tag room ${room.code}: ${link}` }).catch(() =>
      app.showToast(`Could not share — the code is ${room.code}`, 'error'),
    );
  };

  const ready = room.players.filter((p) => p.ready).length;
  const block = startBlockReason(room);
  const warning = unscannedWarning(room.players);
  const teams = room.settings.mode === 'teams';

  return (
    <Page title="Lobby" back={{ label: 'Leave', onPress: () => app.askLeave() }} tag={host ? 'You host' : undefined} testID="screen-lobby">
      <Columns
        left={
          <>
            <Card>
              <View style={styles.row}>
                <Pressable
                  onPress={share}
                  accessibilityRole="button"
                  accessibilityLabel={`Room code ${room.code.split('').join(' ')}. Share the invitation.`}
                  style={styles.codeBox}
                  testID="lobby-code">
                  <T variant="kicker">Room code</T>
                  <T style={styles.code} numberOfLines={1} adjustsFontSizeToFit>{room.code}</T>
                </Pressable>
                <Button label="Share" variant="accent" onPress={share} testID="lobby-share" />
              </View>
            </Card>
            {host ? (
              <Button
                label="Start match"
                aside={!online ? 'Reconnecting…' : (block ?? `${room.players.length} players · ${ready} ready`)}
                variant="primary"
                disabled={!online || block !== null || starting}
                onPress={start}
                testID="lobby-start"
              />
            ) : (
              <Button
                label={me?.ready ? 'Ready!' : 'I’m ready'}
                aside={me?.ready ? 'Tap to cancel' : 'Tap when you are set'}
                variant={me?.ready ? 'accent' : 'primary'}
                selected={me?.ready ?? false}
                disabled={!online || !me}
                onPress={() => app.send({ t: 'ready', ready: !me?.ready })}
                testID="lobby-ready"
              />
            )}
            <T variant="note" style={styles.preview} testID="lobby-preview-note">
              This app cannot play a match yet: when it starts you stay in the room and see the clock and the result. To play today, join from the browser.
            </T>
            <T variant="note">{settingsSummary(settings).join(' · ')}</T>
          </>
        }
        right={
          <>
            <Card>
              <View style={styles.between}>
                <T variant="kicker">Match length</T>
                {host ? null : <T variant="note">Set by the host</T>}
              </View>
              {host ? (
                <Segmented label="Match length" options={LENGTHS} value={settings.durationSec} disabled={!online} onChange={setLength} testID="lobby-length" />
              ) : (
                <T variant="heading" accessibilityLiveRegion="polite" testID="lobby-length-value">
                  {durationLabel(settings.durationSec)}
                </T>
              )}
            </Card>
            <View style={styles.between}>
              <T variant="kicker" accessibilityRole="header">
                Players
              </T>
              <T variant="note" testID="lobby-count">{`${room.players.length} / ${MAX_PLAYERS} · ${ready} ready`}</T>
            </View>
            <Card style={styles.list} testID="lobby-players">
              {room.players.map((p, i) => (
                <PlayerRow key={p.id} player={p} first={i === 0} isMe={p.id === store.myId} isHost={p.id === room.hostId} scanMatters={outfitScanMatters(room.players.length)} />
              ))}
            </Card>
            {warning ? (
              <T variant="note" style={{ color: color.warn }} testID="lobby-scan-warning">
                {warning}
              </T>
            ) : null}
            <Button
              label={me?.signature ? 'Rescan my outfit' : 'Scan my outfit'}
              variant={me?.signature ? 'ghost' : 'accent'}
              onPress={() => app.navigate({ name: 'scan', returnTo: 'lobby' })}
              testID="lobby-scan"
            />
            {teams ? (
              <Segmented label="Your team" options={TEAMS} value={me?.team ?? null} disabled={!online} onChange={(team) => app.send({ t: 'team', team })} testID="lobby-team" />
            ) : null}
          </>
        }
      />
    </Page>
  );
}

interface PlayerRowProps {
  player: PlayerState;
  first: boolean;
  isMe: boolean;
  isHost: boolean;
  scanMatters: boolean;
}

function PlayerRow({ player: p, first, isMe, isHost, scanMatters }: PlayerRowProps) {
  const state = !p.connected ? 'Offline' : isHost ? 'Host' : p.ready ? 'Ready' : 'Not ready';
  const outfit = p.signature ? 'Outfit scanned' : scanMatters ? 'Scan needed' : 'Not scanned';
  const team = p.team === null ? null : TEAM_NAMES[p.team];
  return (
    <View
      style={[styles.player, !first && styles.divider, !p.connected && styles.offline]}
      accessible
      accessibilityLabel={[p.name, isMe ? 'you' : null, team ? `${team} team` : null, state, outfit].filter(Boolean).join(', ')}
      testID="lobby-player">
      <View style={[styles.avatar, { borderColor: p.team === null ? p.color : TEAM_COLORS[p.team] }]}>
        <T variant="strong" maxFontSizeMultiplier={1} style={{ color: p.color }}>
          {Array.from(p.name.trim()).slice(0, 2).join('').toUpperCase() || '?'}
        </T>
      </View>
      <View style={styles.fill}>
        <View style={styles.nameLine}>
          <T variant="strong" numberOfLines={1} style={styles.name}>
            {p.name}
          </T>
          {isMe ? <Tag label="You" tone="accent" /> : null}
          {team ? <Tag label={team} /> : null}
        </View>
        <View style={styles.nameLine}>
          {p.swatch ? <View style={[styles.swatch, { backgroundColor: p.swatch }]} /> : null}
          <T variant="note" numberOfLines={1} style={!p.signature && scanMatters ? { color: color.warn } : null}>
            {outfit}
          </T>
        </View>
      </View>
      <T variant="note" style={p.ready && p.connected && !isHost ? { color: color.accent } : null}>
        {state}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  codeBox: { flex: 1, minHeight: TARGET },
  code: { color: color.text, fontSize: 32, lineHeight: 40, fontWeight: '600', letterSpacing: 5 },
  preview: { color: color.warn },
  list: { padding: 0, gap: 0 },
  player: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 8, minHeight: TARGET + 8 },
  divider: { borderTopWidth: 1, borderTopColor: color.line },
  offline: { opacity: 0.55 },
  avatar: { width: 34, height: 34, borderRadius: 17, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flexShrink: 1 },
  swatch: { width: 10, height: 10, borderRadius: radius.sm / 2 },
});
