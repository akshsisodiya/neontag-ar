// Name, create a room, join one with a code, outfit scan, AR check, settings.

import { useState } from 'react';
import { StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { useApp } from '../app/AppContext';
import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH, clampName, isValidRoomCode, loadSavedSignature } from '../logic';
import { color, font, radius } from '../theme/tokens';
import { Button, Card, Columns, IconButton, LiveText, Page, T } from '../ui/components';

export function HomeScreen() {
  const app = useApp();
  const { height } = useWindowDimensions();
  const { store, conn, settings, storage } = app.services;
  const [name, setName] = useState(settings.name);
  const [scan] = useState(() => loadSavedSignature(storage));

  const waiting = store.busy ? app.requestKind : null;
  const waitingText = conn.status === 'open' ? 'Contacting server…' : 'Connecting…';

  return (
    <Page
      title="Light Ops"
      brand
      testID="screen-home"
      end={<IconButton icon="settings" label="Settings" onPress={() => app.navigate({ name: 'settings' })} testID="home-settings" />}>
      <Columns
        left={
          <View style={styles.hero}>
            <T variant="kicker">Open World Laser Tag</T>
            <T variant="title">The world is your arena.</T>
            {height > 340 ? <T>Point your phone at friends and tag them out. Two to eight players, one room code.</T> : null}
            <View style={styles.field}>
              <T variant="kicker">Callsign</T>
              <View>
              <TextInput
                style={styles.input}
                value={name}
                onChangeText={(raw) => {
                  const v = clampName(raw);
                  setName(v);
                  app.saveName(v);
                }}
                placeholder="Your callsign"
                placeholderTextColor={color.text4}
                accessibilityLabel={`Callsign, up to ${MAX_NAME_LENGTH} characters`}
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="done"
                maxFontSizeMultiplier={1.4}
                testID="home-name"
              />
                <T variant="aside" style={styles.count} accessible={false}>{`${name.length}/${MAX_NAME_LENGTH}`}</T>
              </View>
            </View>
          </View>
        }
        right={
          <Card>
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
            <View style={[styles.row, styles.wrap]}>
              <Button
                label="Practice"
                icon="crosshair"
                accessibilityLabel="Practice, no room needed"
                onPress={() => app.navigate({ name: 'practice' })}
                testID="home-practice"
                style={styles.grow}
              />
              <Button
                icon="shirt"
                label={scan ? 'Rescan outfit' : 'Scan outfit'}
                onPress={() => app.navigate({ name: 'scan', returnTo: 'home' })}
                testID="home-scan"
                style={styles.grow}
              />
              <Button label="AR check" icon="skeleton" onPress={() => app.navigate({ name: 'archeck' })} testID="home-archeck" style={styles.grow} />
            </View>
          </Card>
        }
      />
    </Page>
  );
}

/** One cell per character over one text field. */
function CodeField({ value, onChange, onSubmit }: { value: string; onChange(raw: string): void; onSubmit(): void }) {
  const [focused, setFocused] = useState(false);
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
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        caretHidden
        accessibilityLabel={`Room code, ${ROOM_CODE_LENGTH} characters`}
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect={false}
        spellCheck={false}
        returnKeyType="go"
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
  grow: { flexGrow: 1 },
  wrap: { flexWrap: 'wrap' },
  row: { flexDirection: 'row', gap: 10 },
  hero: { flex: 1, justifyContent: 'center', gap: 10 },
  field: { gap: 8, marginTop: 6 },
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
  count: { position: 'absolute', right: 14, top: 16 },
  or: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rule: { flex: 1, height: 1, backgroundColor: color.line },
  join: { minHeight: 48, minWidth: 96 },
  cells: { flex: 1, flexDirection: 'row', gap: 8 },
  cell: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: color.line2, backgroundColor: color.field },
  cellNext: { borderColor: color.accent },
  cellDone: { borderColor: color.accentLine },
  letter: { fontFamily: font.display, fontSize: 20, lineHeight: 26, color: color.text },
  hint: { width: 4, height: 4, borderRadius: 2, backgroundColor: color.line3 },
  caret: { width: 1.5, height: 22, backgroundColor: color.accent },
  // The field itself is not seen, the cells show what is in it. Not opacity 0: iOS gives such a view no touches.
  hidden: { position: 'absolute', left: 0, right: 0, top: 0, minHeight: 48, padding: 0, opacity: 0.02, color: 'transparent', fontSize: 16 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
