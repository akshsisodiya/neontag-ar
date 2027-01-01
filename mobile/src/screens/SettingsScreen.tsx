import { useState } from 'react';
import { Linking, StyleSheet, TextInput, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { GraphicsNote } from '../draw/GraphicsNote';
import { MOTION_WHY, type ModelVariant } from '../logic';
import { DEFAULT_SERVER, PRIVACY_URL, SUPPORT_URL, parseServer } from '../platform/server';
import { color, font, radius } from '../theme/tokens';
import { Button, Card, Kicker, LiveText, Page, Segmented, T, TARGET } from '../ui/components';
import { Fold, LinkRow, ToggleRow, listCard } from '../ui/Rows';

const MODELS: ReadonlyArray<{ value: ModelVariant; label: string }> = [
  { value: 'lite', label: 'Lite · fast' },
  { value: 'full', label: 'Full · accurate' },
];

const ADDRESS_HINT = __DEV__
  ? 'Enter an address like https://game.example.com or http://192.168.1.20:8787'
  : 'Enter a secure address like https://game.example.com';

export function SettingsScreen() {
  const app = useApp();
  const { settings, server, version, motionAnswer, report } = app.services;
  const [address, setAddress] = useState(server);
  const parsed = parseServer(address, __DEV__);
  const open = (url: string) => void Linking.openURL(url).catch(() => app.showToast(`Open ${url} in your browser`));
  const invalid = address.trim() !== '' && !parsed;

  return (
    <Page title="Settings" back={{ label: 'Back', onPress: () => app.back() }} testID="screen-settings">
      <View style={styles.page}>
        <View style={styles.columns}>
          <View style={styles.column}>
            <Card style={listCard}>
              <ToggleRow icon="sound" label="Sound" checked={!settings.muted} onChange={(on) => app.setMuted(!on)} testID="settings-sound" />
              <ToggleRow icon="vibrate" label="Vibration" hint="On shots and hits" checked={settings.haptics} onChange={(on) => app.setHaptics(on)} testID="settings-haptics" />
              <ToggleRow icon="hand" label="Left-handed controls" hint="Fire button on the left" checked={settings.leftHanded} onChange={(on) => app.setLeftHanded(on)} testID="settings-hand" last />
            </Card>
            <Card style={listCard}>
              <ToggleRow
                icon="phone"
                label="Share movement in a public place"
                hint={MOTION_WHY}
                checked={motionAnswer.value === 'granted'}
                onChange={(on) => app.setMovement(on)}
                testID="settings-movement"
                last
              />
            </Card>
          </View>
          <View style={styles.column}>
            <Card style={styles.card}>
              <Kicker icon="skeleton" label="Detection quality" />
              <Segmented label="Detection quality" options={MODELS} value={settings.model} onChange={(m) => app.setModel(m)} testID="settings-model" />
              <T variant="note">Lite runs smoothly on most phones. Full spots people further away and in odd poses, but needs a fast phone.</T>
            </Card>
            <Card style={listCard}>
              <LinkRow icon="info" label="Privacy" onPress={() => open(PRIVACY_URL)} testID="settings-privacy" />
              <LinkRow icon="link" label="Support" onPress={() => open(SUPPORT_URL)} testID="settings-support" last />
            </Card>
          </View>
        </View>
        {/* Below both columns: open, it would leave one of them empty. */}
        <Fold icon="chip" label="Advanced" testID="settings-advanced">
          <View style={styles.columns}>
            <View style={styles.server}>
              <T variant="kicker">Game server</T>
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
                disableFullscreenUI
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
            </View>
            <View style={styles.tools}>
              <T variant="kicker">Tools</T>
              <Card style={[listCard, styles.inner]}>
                <LinkRow icon="skeleton" label="AR check" hint="What the phone recognises" onPress={() => app.navigate({ name: 'archeck' })} testID="settings-archeck" />
                <ToggleRow
                  icon="info"
                  label="Report for testers"
                  hint="Shows why people have a name. MISSED marks a player without one."
                  checked={report.on}
                  onChange={(on) => app.setTesterReport(on)}
                  testID="settings-report"
                  last={!report.on}
                />
                {report.on ? (
                  <LinkRow icon="share" label="Share the report" hint="The last 5 minutes: no pictures, no names" onPress={() => app.shareTesterReport()} testID="settings-report-share" last />
                ) : null}
              </Card>
              <GraphicsNote />
            </View>
          </View>
        </Fold>
        {version ? (
          <T variant="note" style={styles.version} testID="settings-version">
            {`App version ${version.versionName}`}
          </T>
        ) : null}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1 },
  page: { gap: 12 },
  columns: { flexDirection: 'row', gap: 12 },
  column: { flex: 1, gap: 12 },
  card: { padding: 14 },
  inner: { borderRadius: radius.md },
  server: { flex: 3, gap: 8 },
  tools: { flex: 2, gap: 8 },
  version: { textAlign: 'center', color: color.text4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  input: { minHeight: TARGET, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.md, borderWidth: 1, borderColor: color.line2, backgroundColor: color.field, color: color.text, fontFamily: font.medium, fontSize: 14 },
  invalid: { borderColor: color.danger },
  error: { color: color.danger },
});
