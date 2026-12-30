import { useState } from 'react';
import { Linking, StyleSheet, TextInput, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { GraphicsNote } from '../draw/GraphicsNote';
import { MOTION_WHY, type ModelVariant } from '../logic';
import { DEFAULT_SERVER, PRIVACY_URL, SUPPORT_URL, parseServer } from '../platform/server';
import { color, font, radius } from '../theme/tokens';
import { Button, Card, Columns, Kicker, LiveText, Page, Segmented, T, TARGET } from '../ui/components';

const MODELS: ReadonlyArray<{ value: ModelVariant; label: string }> = [
  { value: 'lite', label: 'Lite' },
  { value: 'full', label: 'Full' },
];

const MOVEMENT: ReadonlyArray<{ value: 'granted' | 'denied'; label: string }> = [
  { value: 'granted', label: 'Allow' },
  { value: 'denied', label: 'Don’t allow' },
];

const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

const ADDRESS_HINT = __DEV__
  ? 'Enter an address like https://game.example.com or http://192.168.1.20:8787'
  : 'Enter a secure address like https://game.example.com';

export function SettingsScreen() {
  const app = useApp();
  const { settings, server, version, motionAnswer } = app.services;
  const [address, setAddress] = useState(server);
  const parsed = parseServer(address, __DEV__);
  const open = (url: string) => void Linking.openURL(url).catch(() => app.showToast(`Open ${url} in your browser`));
  const invalid = address.trim() !== '' && !parsed;

  const movement = motionAnswer.value;

  return (
    <Page title="Settings" back={{ label: 'Back', onPress: () => app.back() }} testID="screen-settings">
      <Columns
        left={
          <>
            <Card>
              <Kicker icon="skeleton" label="Detection quality" />
              <Segmented label="Detection quality" options={MODELS} value={settings.model} onChange={(m) => app.setModel(m)} testID="settings-model" />
              <T variant="note">Lite is fast. Full finds people further away and needs a fast phone. AR check on the start screen shows the difference.</T>
            </Card>
            <Card>
              <Kicker icon="phone" label="Share movement in a public place" />
              <Segmented
                label="Share movement"
                options={MOVEMENT}
                value={movement === 'unknown' ? null : movement}
                onChange={(v) => app.setMovement(v === 'granted')}
                testID="settings-movement"
              />
              <T variant="note">{MOTION_WHY}</T>
            </Card>
            <Card>
              <Kicker icon="sound" label="Sound" />
              <Segmented label="Sound" options={ON_OFF} value={settings.muted ? 'off' : 'on'} onChange={(v) => app.setMuted(v === 'off')} testID="settings-sound" />
              <Kicker icon="vibrate" label="Vibration" />
              <Segmented label="Vibration" options={ON_OFF} value={settings.haptics ? 'on' : 'off'} onChange={(v) => app.setHaptics(v === 'on')} testID="settings-haptics" />
            </Card>
            <Card>
              {version ? (
                <T variant="note" testID="settings-version">
                  {`App version ${version.versionName}`}
                </T>
              ) : null}
              <GraphicsNote />
              <View style={styles.row}>
                <Button label="Privacy" icon="info" onPress={() => open(PRIVACY_URL)} testID="settings-privacy" />
                <Button label="Support" icon="hand" onPress={() => open(SUPPORT_URL)} testID="settings-support" />
              </View>
            </Card>
          </>
        }
        right={
          <Card>
            <Kicker icon="link" label="Game server" />
            <TextInput
              style={[styles.input, invalid && styles.invalid]}
              value={address}
              onChangeText={setAddress}
              placeholder={DEFAULT_SERVER}
              placeholderTextColor={color.text4}
              accessibilityLabel="Game server address"
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              spellCheck={false}
              keyboardType="url"
              returnKeyType="done"
              maxFontSizeMultiplier={1.4}
              testID="settings-server"
            />
            <LiveText variant="note" style={invalid && styles.error} spoken={invalid ? ADDRESS_HINT : null} testID="settings-server-note">
              {invalid ? ADDRESS_HINT : 'Everybody in a room must use the same server. Change this only for your own server.'}
            </LiveText>
            <View style={styles.row}>
              <Button
                label="Use this server"
                variant="accent"
                disabled={!parsed || parsed === server}
                onPress={() => {
                  if (parsed) app.changeServer(parsed);
                }}
                testID="settings-server-save"
                style={styles.fill}
              />
              <Button label="Default" disabled={server === DEFAULT_SERVER} onPress={() => app.changeServer(DEFAULT_SERVER)} testID="settings-server-default" />
            </View>
          </Card>
        }
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  input: { minHeight: TARGET, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.md, borderWidth: 1, borderColor: color.line2, backgroundColor: color.field, color: color.text, fontFamily: font.medium, fontSize: 14 },
  invalid: { borderColor: color.danger },
  error: { color: color.danger },
});
