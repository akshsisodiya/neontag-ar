// Name, create a room, join one with a code, practice, outfit scan, how to play (client/src/ui/screens/HomeScreen.ts).

import { useEffect, useRef, useState } from 'react';
import { Linking, PixelRatio, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { useApp } from '../app/AppContext';
import { warmLobbyPictures } from '../draw/lobbyPictures';
import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH, clampName, figureFor, isValidRoomCode, loadSavedSignature } from '../logic';
import { PRIVACY_URL, SUPPORT_URL } from '../platform/server';
import { color, font, radius } from '../theme/tokens';
import { Icon } from '../ui/Icon';
import { accountEntry } from './AccountSheet';
import { Button, Card, IconButton, LiveText, Page, T } from '../ui/components';
import { Fold } from '../ui/Rows';

const WARM_AFTER_MS = 300;
/** The word is small; its touch box reaches up over the empty space, not into the field. */
const ACCOUNT_SLOP = { top: 24, bottom: 6, left: 16, right: 10 };

export function HomeScreen() {
  const app = useApp();
  const { width, height } = useWindowDimensions();
  const { store, conn, settings, storage } = app.services;
  // Also what the account brings.
  const { name } = settings;
  const account = accountEntry(app.accountView);
  const [scan] = useState(() => loadSavedSignature(storage));

  // The lobby opens with its picture. Not at once: the first screen comes first.
  const look = settings.look;
  useEffect(() => {
    const timer = setTimeout(() => {
      const figures = [figureFor(look ?? 0, false, 'idle', null)];
      if (scan) figures.push(figureFor(look ?? 0, true, 'idle', scan.swatch));
      warmLobbyPictures(width, height, PixelRatio.get(), figures);
    }, WARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, [width, height, look, scan]);

  const [typing, setTyping] = useState(false);
  const open = (url: string) => void Linking.openURL(url).catch(() => app.showToast(`Open ${url} in your browser`));

  const waiting = store.busy ? app.requestKind : null;
  const waitingText = conn.status === 'open' ? 'Contacting server…' : 'Connecting…';

  return (
    <Page
      title="Light Ops"
      brand
      testID="screen-home"
      end={<IconButton icon="settings" label="Settings" onPress={() => app.navigate({ name: 'settings' })} testID="home-settings" />}>
      <View style={[styles.columns, width < 700 && styles.columnsTight]}>
        <View style={styles.hero}>
          <T variant="kicker">Open World Laser Tag</T>
          <T variant="title" style={styles.title}>
            {'The world is\nyour arena.'}
          </T>
          {height > 340 ? <T style={styles.tagline}>Point your phone at friends and tag them out. Two to eight players, one room code.</T> : null}
          <View style={styles.callsign}>
            <T variant="kicker">Callsign</T>
            {account ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${account.label}. ${account.detail}`}
                onPress={() => app.openAccount()}
                hitSlop={ACCOUNT_SLOP}
                testID="home-account"
                style={({ pressed }) => [styles.account, pressed && styles.accountPressed]}>
                <T variant="aside" style={styles.accountText}>
                  {account.label}
                </T>
                <Icon name="forward" size={14} ink={color.text3} />
              </Pressable>
            ) : null}
          </View>
          <View>
            <TextInput
              style={[styles.input, typing && styles.inputFocused]}
              value={name}
              onChangeText={(raw) => app.saveName(clampName(raw))}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
              placeholder="Your callsign"
              placeholderTextColor={color.text4}
              accessibilityLabel={`Callsign, up to ${MAX_NAME_LENGTH} characters`}
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="done"
              disableFullscreenUI
              maxFontSizeMultiplier={1.4}
              testID="home-name"
            />
            <T variant="aside" style={styles.count} accessible={false}>{`${name.length}/${MAX_NAME_LENGTH}`}</T>
          </View>
        </View>
        <Card style={styles.card}>
            {store.session && !store.room ? <Rejoin /> : null}
            {waiting && app.requestSlow && conn.status !== 'open' ? (
              <View style={styles.notice} testID="home-waking">
                <LiveText style={styles.fill}>The game server may be waking up. This can take a minute.</LiveText>
                <Button label="Cancel" onPress={() => app.cancelRequest()} testID="home-cancel" />
              </View>
            ) : null}
            <Button
              label={waiting === 'create' ? waitingText : 'Create room'}
              icon="plus"
              aside={waiting === 'create' ? undefined : 'You host'}
              variant="primary"
              busy={waiting === 'create'}
              disabled={!app.canRequest}
              onPress={() => app.create()}
              testID="home-create"
            />
            <View style={styles.or}>
              <View style={styles.rule} />
              <T variant="kicker">or join with a code</T>
              <View style={styles.rule} />
            </View>
            <View style={styles.row}>
              <CodeField value={app.joinCode} onChange={(raw) => app.setJoinCode(raw)} onSubmit={() => app.join()} />
              <Button
                label={waiting === 'join' ? waitingText : 'Join'}
                variant="accent"
                iconEnd="arrow"
                busy={waiting === 'join'}
                disabled={!app.canRequest || !isValidRoomCode(app.joinCode)}
                onPress={() => app.join()}
                testID="home-join"
                style={styles.join}
              />
            </View>
            <View style={styles.row}>
              <View style={styles.fill}>
                <Button
                  label="Practice"
                  icon="crosshair"
                  accessibilityLabel="Practice, no room needed"
                  onPress={() => app.navigate({ name: 'practice' })}
                  testID="home-practice"
                  style={styles.tool}
                />
              </View>
              <View style={styles.fill}>
                <Button
                  icon="shirt"
                  label={scan ? 'Rescan outfit' : 'Scan outfit'}
                  accessibilityLabel={scan ? 'Rescan outfit. One is saved on this phone' : undefined}
                  onPress={() => app.navigate({ name: 'scan', returnTo: 'home' })}
                  testID="home-scan"
                  style={styles.tool}
                />
                {scan ? <View style={[styles.swatch, { backgroundColor: scan.swatch }]} pointerEvents="none" /> : null}
              </View>
            </View>
        </Card>
      </View>
      <View style={styles.more}>
        <Fold icon="info" label="How to play" testID="home-howto">
          {STEPS.map(([title, text], i) => (
            <View key={title} style={styles.step} accessible>
              <View style={styles.stepNumber}>
                <T style={styles.stepDigit}>{i + 1}</T>
              </View>
              <T style={styles.stepText}>
                <T variant="strong" style={styles.stepTitle}>
                  {`${title} `}
                </T>
                {text}
              </T>
            </View>
          ))}
        </Fold>
        <View style={styles.foot}>
          <T variant="note" style={styles.footText}>
            The camera picture never leaves your phone.
          </T>
          <FootLink label="Privacy" onPress={() => open(PRIVACY_URL)} testID="home-privacy" />
          <FootLink label="Support" onPress={() => open(SUPPORT_URL)} testID="home-support" />
        </View>
      </View>
    </Page>
  );
}

/** The web app's, for a phone that shows no link or code to scan. */
const STEPS = [
  ['Gather.', 'One player taps Create room and shares the code. Everyone else joins with it.'],
  ['Dress apart.', 'Wear clearly different coloured tops, then scan your outfit so the game can recognise you.'],
  ['Hunt.', 'When the match starts, point your phone at other players: their name and health float above their heads.'],
  ['Fire.', 'Put the crosshair on a player and hold or tap FIRE. Headshots hit hardest; the scope helps at long range.'],
  ['Say who it is.', 'In a public place names appear only for players the game is sure about. If it asks “Anna?”, tap FIRE for yes or X for no.'],
  ['Play safe.', 'Pick an open space, keep an eye on your surroundings and never run while looking at the screen.'],
] as const;

function FootLink({ label, onPress, testID }: { label: string; onPress(): void; testID: string }) {
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={label} onPress={onPress} testID={testID} style={styles.footLink}>
      <T variant="aside">{label}</T>
    </Pressable>
  );
}

/**
 * One cell per character over one text field. The field's own cursor cannot be seen, so it never decides: a tap on a complete code starts a
 * new one (the old one comes back when nothing is typed), and typing goes on at the end.
 */
function CodeField({ value, onChange, onSubmit }: { value: string; onChange(raw: string): void; onSubmit(): void }) {
  const [focused, setFocused] = useState(false);
  const before = useRef('');
  const complete = value.length >= ROOM_CODE_LENGTH;
  return (
    <View style={styles.cells}>
      {Array.from({ length: ROOM_CODE_LENGTH }, (_, i) => {
        const next = focused && i === value.length;
        return (
          <View key={i} style={[styles.cell, complete && styles.cellDone, next && styles.cellNext]}>
            {value[i] ? (
              <T style={styles.letter} maxFontSizeMultiplier={1.2} accessible={false}>
                {value[i]}
              </T>
            ) : (
              <View style={next ? styles.caret : styles.hint} />
            )}
          </View>
        );
      })}
      <TextInput
        style={styles.hidden}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        selection={{ start: value.length, end: value.length }}
        onFocus={() => {
          setFocused(true);
          before.current = complete ? value : '';
          if (complete) onChange('');
        }}
        onBlur={() => {
          setFocused(false);
          if (value === '' && before.current !== '') onChange(before.current);
          before.current = '';
        }}
        caretHidden
        accessibilityLabel={`Room code, ${ROOM_CODE_LENGTH} characters`}
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="go"
        disableFullscreenUI
        testID="home-code"
      />
    </View>
  );
}

/** The app was closed or lost its connection while in a room: it goes back by itself (ADR-0039). */
function Rejoin() {
  const { store, conn } = useApp().services;
  const code = store.session?.code ?? '';
  const stuck = conn.status === 'open' && !store.resuming;
  return (
    <View style={styles.notice} testID="home-rejoin">
      <LiveText style={styles.fill}>{stuck ? `Could not rejoin room ${code}` : `Rejoining room ${code}…`}</LiveText>
      <Button label={stuck ? 'Forget' : 'Leave it'} onPress={() => store.leave()} testID="home-forget" />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tool: { paddingHorizontal: 8 },
  row: { flexDirection: 'row', gap: 10 },
  // As on the web: the headline beside the card, in the middle of its height.
  columns: { flexDirection: 'row', gap: 44 },
  columnsTight: { gap: 18 },
  hero: { flex: 1, justifyContent: 'center' },
  card: { flex: 1.15, padding: 14, gap: 12 },
  title: { marginTop: 8, fontSize: 26, lineHeight: 30 },
  tagline: { marginTop: 8, maxWidth: 340, fontSize: 12.5, lineHeight: 18, color: '#9ea7ae' },
  callsign: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, height: 14, marginTop: 14, marginBottom: 8 },
  // On the line of the label, so that nothing moves when it appears.
  account: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  accountPressed: { opacity: 0.6 },
  accountText: { fontSize: 12.5, lineHeight: 14, color: color.text2 },
  input: {
    minHeight: 48,
    paddingLeft: 16,
    paddingRight: 56,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line2,
    backgroundColor: color.field,
    color: color.text,
    fontFamily: font.display,
    fontSize: 16,
    letterSpacing: 0.3,
  },
  inputFocused: { borderColor: color.accentLine },
  count: { position: 'absolute', right: 14, top: 16 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rule: { flex: 1, height: 1, backgroundColor: color.line },
  join: { minHeight: 48, minWidth: 92, paddingHorizontal: 10 },
  cells: { flex: 1, flexDirection: 'row', gap: 6 },
  cell: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: color.line2, backgroundColor: color.field },
  cellNext: { borderColor: color.accent },
  cellDone: { borderColor: color.accentLine },
  letter: { fontFamily: font.display, fontSize: 20, lineHeight: 26, color: color.text },
  hint: { width: 4, height: 4, borderRadius: 2, backgroundColor: color.line3 },
  caret: { width: 1.5, height: 22, backgroundColor: color.accent },
  // The field itself is not seen, the cells show what is in it. Not opacity 0: iOS gives such a view no touches.
  hidden: { position: 'absolute', left: 0, right: 0, top: 0, minHeight: 48, padding: 0, opacity: 0.02, color: 'transparent', fontSize: 16 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  swatch: { position: 'absolute', right: 8, top: 14, width: 16, height: 16, borderRadius: 5, borderWidth: 1, borderColor: 'rgba(255, 255, 255, 0.2)' },
  more: { marginTop: 14, gap: 4 },
  step: { flexDirection: 'row', gap: 14 },
  stepNumber: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: color.accentLine },
  stepDigit: { color: color.accent, fontFamily: font.display, fontSize: 11, lineHeight: 14 },
  stepText: { flex: 1, color: color.text3, lineHeight: 20 },
  stepTitle: { fontSize: 13 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  footText: { color: color.text4, fontSize: 11.5 },
  footLink: { minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' },
});
