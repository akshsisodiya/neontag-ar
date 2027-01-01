// The lobby (ADR-0056, ADR-0057): everybody stands together on one stage, the controls lie at the edges, everything else is in sheets. Places,
// words, characters and pictures are the web app's (client/src/ui/lobby/, client/src/ui/screens/LobbyScreen.ts).

import { useEffect, useMemo, useRef, useState } from 'react';
import { Share, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import { lobbyPictures } from '../draw/lobbyPictures';
import {
  LookAlikeFinder,
  MAX_PLAYERS,
  alikeNames,
  durationLabel,
  inviteUrl,
  isSmallStage,
  loadSavedSignature,
  lookAlikeNote,
  mainButton,
  motionButton,
  scanAge,
  scanButton,
  settingsLine,
  stagePlayers,
  wantsBetterScan,
  withPendingSettings,
  type GameSettings,
  type MotionStatus,
  type PendingSettings,
  type RoomSnapshot,
} from '../logic';
import { LobbyMovement } from '../motion';
import { copyText } from '../platform/clipboard';
import { color, radius } from '../theme/tokens';
import { LiveText, T } from '../ui/components';
import { Icon } from '../ui/Icon';
import { Appear } from '../ui/motion';
import { OutfitSwatch } from '../ui/OutfitSwatch';
import { BarButton, CodeBar, IconBar, L, LengthBar, OnlineBar, SettingsBar, TeamBar, TwoLines, styles as bar } from './lobby/bars';
import { QrCode } from './lobby/QrCode';
import { InviteSheet, LookSheet, MotionSheet, PlayerSheet, SettingsSheet } from './lobby/sheets';
import { Stage, useStageLayout } from './lobby/Stage';

/** A second tap on Start would only earn an error. */
const START_LOCK_MS = 2000;
/** A tap on a setting or a character is shown this long while the room's answer is on the way. */
const PENDING_MS = 2500;
/** How often the lobby looks whether the motion sensors deliver. */
const MOTION_LOOK_MS = 250;
/** The age of the scan on its button. */
const AGE_MS = 30_000;
/** Until then the host's phone may not have found out whether its sensors work (the host has no Ready). */
const HOST_SETTLED_MS = 4000;

type SheetState = { kind: 'settings' | 'invite' | 'look' | 'motion' } | { kind: 'player'; id: string };

export function LobbyScreen() {
  const { room } = useApp().services.store;
  // Left a moment ago: the controller is already going home.
  return room ? <Lobby room={room} /> : null;
}

function Lobby({ room }: { room: RoomSnapshot }) {
  const app = useApp();
  const { store, conn, server, motionAnswer, storage } = app.services;
  const me = store.me() ?? null;
  const host = store.isHost();
  const online = conn.status === 'open';
  const [pictures] = useState(lobbyPictures);

  const [starting, setStarting] = useState(false);
  const [pending] = useState<PendingSettings>({});
  const [lookTap, setLookTap] = useState<number | null>(null);
  const [, renderAgain] = useState(0);
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => {
    const list = timers.current;
    return () => list.forEach(clearTimeout);
  }, []);
  const later = (cb: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const t = setTimeout(cb, ms);
    timers.current.push(t);
    return t;
  };

  // --- settings, movement ------------------------------------------------------------------------------------------------

  const settings = withPendingSettings(room.settings, pending, Date.now());
  const setSetting = <K extends keyof GameSettings>(key: K, value: GameSettings[K]): void => {
    if (settings[key] === value || !app.send({ t: 'settings', settings: { [key]: value } })) return;
    pending[key] = { value, until: Date.now() + PENDING_MS } as PendingSettings[K];
    renderAgain((n) => n + 1);
    later(() => renderAgain((n) => n + 1), PENDING_MS + 50);
  };

  const [movement] = useState(() => new LobbyMovement(app.services));
  const [hostSettled, setHostSettled] = useState(false);
  useEffect(() => {
    const look = (): void => {
      if (movement.tick()) renderAgain((n) => n + 1);
    };
    look();
    const timer = setInterval(look, MOTION_LOOK_MS);
    const settled = setTimeout(() => setHostSettled(true), HOST_SETTLED_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(settled);
      movement.release();
    };
  }, [movement]);
  useEffect(() => {
    const timer = setInterval(() => renderAgain((n) => n + 1), AGE_MS);
    return () => clearInterval(timer);
  }, []);
  const answer = motionAnswer.value;
  const motionStatus: MotionStatus = answer === 'denied' ? 'refused' : answer === 'unknown' ? 'ask' : movement.works === false ? 'silent' : 'allowed';

  // --- sheets ------------------------------------------------------------------------------------------------------------

  const [sheet, setSheet] = useState<SheetState | null>(null);
  const close = (): void => setSheet(null);
  useEffect(() => {
    if (!sheet) return;
    app.onBack = close;
    return () => {
      app.onBack = null;
    };
  }, [app, sheet]);

  // After joining and after a match that came before the answer.
  useEffect(() => app.askAboutScan(), [app]);

  // --- what the buttons do -----------------------------------------------------------------------------------------------

  const setReady = (): void => {
    const ready = !store.me()?.ready;
    if (!movement.sendReady(ready)) app.showToast('Not connected — try again in a moment', 'error');
  };
  const start = (): void => {
    if (!app.send({ t: 'start' })) return;
    setStarting(true);
    later(() => setStarting(false), START_LOCK_MS);
  };
  const link = inviteUrl(server, room.code);
  const copy = (text: string, done: string): void => {
    if (copyText(text)) app.showToast(done, 'success');
    else app.showToast(`Could not copy — the code is ${room.code}`, 'error');
  };
  const copyCode = (): void => copy(room.code, 'Room code copied');
  const copyLink = (): void => copy(link, 'Invite link copied');
  const share = (): void => {
    Share.share({ title: 'Light Ops', message: `Join my Light Ops laser-tag room ${room.code}: ${link}` }).catch(() =>
      app.showToast(`Could not share — the code is ${room.code}`, 'error'),
    );
  };
  const lookTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickLook = (look: number): void => {
    if (!app.pickLook(look)) return;
    setLookTap(look);
    if (lookTimer.current) clearTimeout(lookTimer.current);
    lookTimer.current = later(() => setLookTap(null), PENDING_MS);
  };

  // --- places ------------------------------------------------------------------------------------------------------------

  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [size, setSize] = useState({ w: window.width, h: window.height });
  const small = isSmallStage(Math.max(12, insets.left), size.w - Math.max(12, insets.right));
  const pad = {
    top: insets.top + (small ? 6 : 10),
    bottom: Math.max(small ? 8 : 12, insets.bottom),
    left: small ? Math.max(12, insets.left) : Math.max(20, insets.left + 2),
    right: small ? Math.max(12, insets.right) : Math.max(20, insets.right + 2),
  };
  const barHeight = small ? 48 : 52;
  const [duties, setDuties] = useState(290);
  const [mainWidth, setMainWidth] = useState(small ? 200 : 244);

  const [finder] = useState(() => new LookAlikeFinder());
  const pairs = finder.find(room.players);
  const alike = lookAlikeNote(pairs, room.players, me?.id ?? null);
  const [alikeHeight, setAlikeHeight] = useState(small ? 24 : 29);
  const belowBar = pad.top + 44 + (small ? 4 : 6);

  const teams = room.settings.mode === 'teams';
  const players = stagePlayers(room, store.myId, hostSettled).map((p) => (p.me && lookTap !== null ? { ...p, look: lookTap } : p));
  const right = size.w - pad.right;
  const layout = useStageLayout(pictures, players, {
    width: size.w,
    height: size.h,
    left: pad.left,
    right,
    top: alike === null ? pad.top + 44 + 2 : belowBar + alikeHeight + 2,
    bottom: size.h - pad.bottom - barHeight,
    gap: teams ? null : { left: pad.left + duties, right: right - mainWidth },
  });

  // --- bars --------------------------------------------------------------------------------------------------------------

  const withPicker = host && !small;
  const main = mainButton(room, me, { online, locked: starting, small });
  const next = main.filled && !main.disabled;
  const scanned = me?.signature != null;
  const old = app.oldScan() !== null;
  const better = wantsBetterScan(me);
  // After a new scan, and after "Still wearing this? Yes", the room has other numbers.
  const scanKey = `${me?.swatch ?? ''} ${me?.outfit ?? ''}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `scanKey` stands for the scan in the storage.
  const saved = useMemo(() => loadSavedSignature(storage), [storage, scanKey]);
  const age = saved && saved.swatch === me?.swatch ? scanAge(saved.savedAt, Date.now()) : null;
  const scan = scanButton(scanned, small, old, { better, age });
  const motion = motionButton(motionStatus, small);
  const count = room.players.length;
  const myself = players.find((p) => p.me);
  const person = sheet?.kind === 'player' ? players.find((p) => p.id === sheet.id) : undefined;
  // The player of the open sheet has left.
  const personGone = sheet?.kind === 'player' && !person;
  useEffect(() => {
    if (personGone) close();
  }, [personGone]);
  const hidden = sheet !== null;
  const teamCounts = useMemo(() => [0, 1].map((t) => room.players.filter((p) => p.team === t).length) as [number, number], [room]);

  const gap = small ? 6 : 8;
  return (
    <View style={styles.root} onLayout={({ nativeEvent: { layout: l } }) => setSize((s) => (s.w === l.width && s.h === l.height ? s : { w: l.width, h: l.height }))} testID="screen-lobby">
      <Appear ms={220} style={StyleSheet.absoluteFill} accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
        <Stage
          pictures={pictures}
          players={players}
          layout={layout}
          screen={`${size.w}x${size.h}`}
          onPlayer={(id) => setSheet(id === me?.id && me.look !== undefined ? { kind: 'look' } : { kind: 'player', id })}
          onFree={() => setSheet({ kind: 'invite' })}
        />

        <View style={[styles.bar, { gap, top: pad.top, left: pad.left, right: pad.right }]} pointerEvents="box-none">
          <IconBar icon="exit" label="Leave the room" onPress={() => app.askLeave()} testID="back" />
          <CodeBar code={room.code} count={count} max={MAX_PLAYERS} small={small} onCopy={copyCode} onInvite={() => setSheet({ kind: 'invite' })} />
          {withPicker ? <LengthBar value={settings.durationSec} disabled={!online} onChange={(v) => setSetting('durationSec', v)} /> : null}
          <SettingsBar host={host} small={small} line={settingsLine(settings, !withPicker)} onPress={() => setSheet({ kind: 'settings' })} />
          {room.results ? <IconBar icon="trophy" label="Last match results" onPress={() => app.navigate({ name: 'results' })} testID="lobby-results" /> : null}
          <OnlineBar small={small} />
        </View>
        {/* Two outfits that the phones will mix up: said before the match. */}
        {alike === null ? null : (
          <View style={[styles.alikeRow, { top: belowBar, left: pad.left, right: pad.right }]} pointerEvents="none">
            <View style={[styles.alike, small && styles.alikeSmall]} onLayout={({ nativeEvent }) => setAlikeHeight(nativeEvent.layout.height)} testID="lobby-look-alike">
              <Icon name="shirt" size={small ? 14 : 16} ink={color.warn} />
              <LiveText maxFontSizeMultiplier={1.1} numberOfLines={2} style={[styles.alikeText, small && styles.alikeTextSmall]}>
                {alike}
              </LiveText>
            </View>
          </View>
        )}
        {/* Read out when the host changes it. */}
        {host ? null : (
          <T style={styles.spoken} accessibilityLiveRegion="polite" testID="lobby-length-value">
            {`Match length: ${durationLabel(settings.durationSec)}`}
          </T>
        )}

        {layout.qr ? (
          <View style={{ position: 'absolute', left: layout.qr.x, top: layout.qr.y, width: layout.qr.width }} pointerEvents="box-none">
            <BarButton label="Show the QR code large" onPress={() => setSheet({ kind: 'invite' })} testID="lobby-qr" style={[styles.qr, { height: layout.qr.height }]}>
              <QrCode pictures={pictures} text={link} size={layout.qr.height - (small ? 20 : 14)} label={`QR code to join room ${room.code}`} />
              <L style={[styles.qrText, small && styles.qrTextSmall]}>Scan to join</L>
            </BarButton>
            <View style={small ? styles.qrSide : styles.qrBelow}>
              <BarButton label="Share the invite link" onPress={share} next={count < 2 && scanned} testID="lobby-share" style={small ? [styles.qrSmall, styles.qrFirst] : styles.qrButton}>
                <Icon name="share" ink={count < 2 && scanned ? color.onAccent : color.text3} />
                {small ? null : <L style={[bar.strong, styles.qrLabel, count < 2 && scanned && { color: color.onAccent }]}>Share</L>}
              </BarButton>
              <BarButton label="Copy the invite link" onPress={copyLink} testID="lobby-copy" style={small ? [styles.qrSmall, styles.qrLast] : styles.qrButton}>
                <Icon name="link" ink={color.text3} />
                {small ? null : <L style={[bar.strong, styles.qrLabel]}>Copy</L>}
              </BarButton>
            </View>
          </View>
        ) : null}

        <View style={[styles.bar, { gap: small && teams ? 5 : gap, bottom: pad.bottom, left: pad.left, right: pad.right }]} pointerEvents="box-none">
          <View style={[styles.duties, { gap }]} pointerEvents="box-none" onLayout={({ nativeEvent }) => setDuties(nativeEvent.layout.width)}>
            <BarButton
              label={old ? 'Saved outfit scan: still wearing this?' : better ? 'Scan my outfit again for better recognition' : scanned ? `Rescan my outfit${age ? `, scanned ${age}` : ''}` : 'Scan my outfit'}
              onPress={() => (old ? app.askAboutScan({ again: true }) : app.navigate({ name: 'scan', returnTo: 'lobby' }))}
              next={!scanned}
              testID="lobby-scan"
              style={[styles.big, small && styles.bigSmall, { height: barHeight }, !scanned && !small && !teams && styles.scanNext, better && styles.scanBetter]}>
              {scanned ? <OutfitSwatch swatch={me?.swatch} outfit={me?.outfit} style={styles.swatch} testID="lobby-swatch" /> : <Icon name="shirt" ink={color.onAccent} />}
              <TwoLines label={scan.label} sub={scan.sub} big={!scanned && !small} ink={better ? color.accent : scanned ? undefined : color.onAccent} subInk={scanned ? undefined : color.onAccent2} />
              {!scanned && !small ? (
                <View style={styles.end}>
                  <Icon name="forward" size={16} ink={color.onAccent} />
                </View>
              ) : null}
            </BarButton>
            {room.settings.place === 'public' ? (
              <BarButton
                label={`Movement of this phone: ${motion.sub}`}
                onPress={() => setSheet({ kind: 'motion' })}
                testID="lobby-motion"
                style={[styles.big, small && styles.bigSmall, { height: barHeight }, motionStatus === 'allowed' && [styles.bare, small && styles.bareSmall]]}>
                {small || teams ? null : <Icon name="phone" ink={motionStatus === 'allowed' ? color.text3 : color.accent} />}
                <TwoLines label={motion.label} sub={motion.sub} shadow={motionStatus === 'allowed'} />
              </BarButton>
            ) : null}
          </View>
          <View style={styles.space} pointerEvents="none" />
          {teams ? <TeamBar team={me?.team ?? null} counts={teamCounts} small={small} disabled={!online} onChange={(team) => app.send({ t: 'team', team })} /> : null}
          {teams && !small ? <View style={styles.space} pointerEvents="none" /> : null}
          <BarButton
            label={`${main.label}. ${main.sub}`}
            onPress={() => {
              if (main.action === 'start') app.afterMovementQuestion(start);
              else if (main.action === 'cancel') setReady();
              else app.afterMovementQuestion(setReady);
            }}
            disabled={main.disabled}
            selected={host ? undefined : main.action === 'cancel'}
            next={next}
            onWidth={setMainWidth}
            testID={host ? 'lobby-start' : 'lobby-ready'}
            style={[
              styles.big,
              styles.main,
              small && styles.mainSmall,
              teams && styles.mainTeams,
              small && teams && styles.mainTight,
              { height: barHeight },
              main.action === 'cancel' && styles.mainOn,
            ]}>
            <Icon name={main.icon} ink={next ? color.onAccent : main.disabled ? color.text3 : color.accent} />
            <TwoLines
              label={main.label}
              sub={main.sub}
              big
              ink={next ? color.onAccent : main.disabled ? color.text3 : main.action === 'cancel' ? color.accent : undefined}
              subInk={next ? color.onAccent2 : main.disabled ? color.text2 : undefined}
            />
          </BarButton>
        </View>
      </Appear>

      {sheet?.kind === 'settings' ? <SettingsSheet settings={settings} host={host} hostName={store.player(room.hostId)?.name ?? 'the host'} online={online} onChange={setSetting} onClose={close} /> : null}
      {sheet?.kind === 'invite' ? <InviteSheet pictures={pictures} code={room.code} link={link} players={count} onCopyCode={copyCode} onCopyLink={copyLink} onShare={share} onClose={close} /> : null}
      {sheet?.kind === 'look' && myself ? <LookSheet pictures={pictures} p={myself} onPick={pickLook} onClose={close} /> : null}
      {sheet?.kind === 'motion' ? (
        <MotionSheet
          status={motionStatus}
          onAnswer={(shared) => {
            app.setMovement(shared);
            close();
          }}
          onClose={close}
        />
      ) : null}
      {person ? (
        <PlayerSheet
          pictures={pictures}
          p={person}
          outfit={store.player(person.id)?.outfit}
          alike={alikeNames(pairs, room.players, person.id)}
          canKick={host && !person.me}
          online={online}
          onKick={() => {
            app.send({ t: 'kick', playerId: person.id });
            close();
          }}
          onClose={close}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  /** The middle colour of the arena, until it is drawn. */
  root: { flex: 1, backgroundColor: '#32393d', overflow: 'hidden' },
  bar: { position: 'absolute', flexDirection: 'row', alignItems: 'center' },
  spoken: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  space: { flex: 1 },
  duties: { flexDirection: 'row', flexShrink: 1 },
  end: { marginLeft: 'auto' },
  big: { gap: 11, paddingHorizontal: 14 },
  bigSmall: { gap: 8, paddingHorizontal: 10 },
  scanNext: { minWidth: 268 },
  scanBetter: { borderColor: color.accentLine },
  alikeRow: { position: 'absolute', alignItems: 'center' },
  alike: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1, borderColor: 'rgba(226, 196, 143, 0.4)', borderRadius: radius.md, backgroundColor: 'rgba(15, 18, 21, 0.8)' },
  alikeSmall: { paddingHorizontal: 10, paddingVertical: 3 },
  alikeText: { flexShrink: 1, color: color.warn, fontFamily: bar.label.fontFamily, fontSize: 13, lineHeight: 17 },
  alikeTextSmall: { fontSize: 12, lineHeight: 16 },
  swatch: { width: 22, height: 22, borderRadius: radius.sm, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.42)' },
  /** Nothing to do there: no box around it. */
  bare: { paddingHorizontal: 10, borderColor: 'transparent', backgroundColor: 'transparent' },
  bareSmall: { paddingHorizontal: 6 },
  main: { minWidth: 244, gap: 14, paddingHorizontal: 20 },
  mainSmall: { minWidth: 200, gap: 12, paddingHorizontal: 14 },
  mainTeams: { minWidth: 0 },
  mainTight: { flexShrink: 1, gap: 8, paddingHorizontal: 10 },
  mainOn: { borderColor: color.accentLine },
  qr: { flexDirection: 'column', justifyContent: 'flex-start', gap: 0, paddingHorizontal: 0, borderWidth: 0, borderRadius: 12, backgroundColor: '#e9ecee' },
  qrText: { marginTop: -7, color: '#14181a', fontFamily: bar.strong.fontFamily },
  qrTextSmall: { marginTop: -4, fontSize: 12, lineHeight: 15 },
  qrBelow: { flexDirection: 'row', gap: 8, marginTop: 7 },
  qrButton: { flex: 1, justifyContent: 'center', gap: 8, paddingHorizontal: 0 },
  qrLabel: { fontSize: 14, lineHeight: 18 },
  /** Compact: the two buttons hang at the left edge of the card. */
  qrSide: { position: 'absolute', right: '100%', bottom: 12 },
  qrSmall: { width: 44, height: 46, justifyContent: 'center', paddingHorizontal: 0, borderRadius: 0, borderRightWidth: 0 },
  qrFirst: { borderTopLeftRadius: 10 },
  qrLast: { borderBottomLeftRadius: 10, borderTopWidth: 0 },
});
