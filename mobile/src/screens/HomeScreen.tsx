// Name, create a room, join one with a code, outfit scan, AR check, settings.

import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH, clampName, isValidRoomCode, loadSavedSignature } from '../logic';
import { color, radius } from '../theme/tokens';
import { Button, Card, Columns, LiveText, Page, T, TARGET } from '../ui/components';

export function HomeScreen() {
  const app = useApp();
  const { store, conn, settings, storage } = app.services;
  const [name, setName] = useState(settings.name);
  const [scan] = useState(() => loadSavedSignature(storage));

  const waiting = store.busy ? app.requestKind : null;
  const waitingText = conn.status === 'open' ? 'Contacting server…' : 'Connecting…';

  return (
    <Page
      title="Light Ops"
      testID="screen-home"
      end={<Button label="Settings" onPress={() => app.navigate({ name: 'settings' })} testID="home-settings" />}>
      <Columns
        left={
          <View style={styles.hero}>
            <T variant="kicker">Open World Laser Tag</T>
            <T variant="title">The world is your arena.</T>
            <T>Point your phone at friends and tag them out. Two to eight players, one room code.</T>
            <View style={styles.field}>
              <T variant="kicker">Callsign</T>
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
              aside={waiting === 'create' ? undefined : 'You host'}
              variant="primary"
              busy={waiting === 'create'}
              disabled={!app.canRequest}
              onPress={() => app.create()}
              testID="home-create"
            />
            <T variant="note" style={styles.or}>
              or join with a code
            </T>
            <View style={styles.row}>
              <TextInput
                style={[styles.input, styles.code]}
                value={app.joinCode}
                onChangeText={(raw) => app.setJoinCode(raw)}
                onSubmitEditing={() => app.join()}
                placeholder="CODE"
                placeholderTextColor={color.text4}
                accessibilityLabel={`Room code, ${ROOM_CODE_LENGTH} characters`}
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect={false}
                spellCheck={false}
                returnKeyType="go"
                maxFontSizeMultiplier={1.4}
                testID="home-code"
              />
              <Button
                label={waiting === 'join' ? waitingText : 'Join'}
                variant="accent"
                busy={waiting === 'join'}
                disabled={!app.canRequest || !isValidRoomCode(app.joinCode)}
                onPress={() => app.join()}
                testID="home-join"
                style={styles.fill}
              />
            </View>
            <Button
              label="Practice"
              aside="No room needed"
              onPress={() => app.navigate({ name: 'practice' })}
              testID="home-practice"
            />
            <View style={[styles.row, styles.wrap]}>
              <Button
                label={scan ? 'Rescan outfit' : 'Scan outfit'}
                onPress={() => app.navigate({ name: 'scan', returnTo: 'home' })}
                testID="home-scan"
                style={styles.grow}
              />
              <Button label="AR check" onPress={() => app.navigate({ name: 'archeck' })} testID="home-archeck" style={styles.grow} />
            </View>
          </Card>
        }
      />
    </Page>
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
  hero: { gap: 8 },
  field: { gap: 4, marginTop: 4 },
  input: {
    minHeight: TARGET,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line2,
    backgroundColor: color.field,
    color: color.text,
    fontSize: 16,
  },
  code: { flex: 1, minWidth: 0, textAlign: 'center', fontSize: 20, fontWeight: '600', letterSpacing: 6 },
  or: { textAlign: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
