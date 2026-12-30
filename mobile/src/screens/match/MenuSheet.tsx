import { ScrollView, StyleSheet, View } from 'react-native';
import { useApp } from '../../app/AppContext';
import { Button, Card, Kicker, Segmented, T } from '../../ui/components';

const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;
const HANDS = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;

const SHARING = [
  { value: 'granted', label: 'Allow' },
  { value: 'denied', label: 'Don’t allow' },
] as const;

interface MenuSheetProps {
  title: string;
  /** A match with others: it goes on behind the menu. */
  online?: boolean;
  leaveLabel: string;
  onResume(): void;
  onLeave(): void;
  /** Shown when it would do something. */
  onRecenter?: () => void;
}

export function MenuSheet({ title, online = false, leaveLabel, onResume, onLeave, onRecenter }: MenuSheetProps) {
  const app = useApp();
  const { settings, store, conn, motionAnswer } = app.services;
  const movement = motionAnswer.value;
  return (
    <View style={styles.scrim} accessibilityViewIsModal testID="match-menu">
      <ScrollView style={styles.scroll} contentContainerStyle={styles.center}>
        <Card style={styles.card}>
          <T variant="heading" accessibilityRole="header">
            {title}
          </T>
          {online ? <T variant="note">The match goes on: the others can still tag you.</T> : null}
          <View style={styles.row}>
            <View style={styles.setting}>
              <Kicker icon="sound" label="Sound" />
              <Segmented label="Sound" options={ON_OFF} value={settings.muted ? 'off' : 'on'} onChange={(v) => app.setMuted(v === 'off')} testID="menu-sound" />
            </View>
            <View style={styles.setting}>
              <Kicker icon="vibrate" label="Vibration" />
              <Segmented label="Vibration" options={ON_OFF} value={settings.haptics ? 'on' : 'off'} onChange={(v) => app.setHaptics(v === 'on')} testID="menu-haptics" />
            </View>
          </View>
          <View style={styles.row}>
            <View style={styles.setting}>
              <Kicker icon="hand" label="Fire button" />
              <Segmented label="Fire button" options={HANDS} value={settings.leftHanded ? 'left' : 'right'} onChange={(v) => app.setLeftHanded(v === 'left')} testID="menu-hand" />
            </View>
            {online && store.room?.settings.place === 'public' ? (
              <View style={styles.setting}>
                <Kicker icon="phone" label="Share movement" />
                <Segmented label="Share movement" options={SHARING} value={movement === 'unknown' ? null : movement} onChange={(v) => app.setMovement(v === 'granted')} testID="menu-movement" />
              </View>
            ) : null}
          </View>
          {onRecenter ? <Button label="Bring the targets back in front of me" icon="crosshair" onPress={onRecenter} testID="menu-recenter" /> : null}
          {online && store.isHost() ? <Button label="End match for everyone" variant="danger" icon="close" disabled={conn.status !== 'open'} onPress={() => app.askEndMatch()} testID="menu-end" /> : null}
          <View style={styles.row}>
            <Button label={leaveLabel} icon="exit" onPress={onLeave} testID="menu-leave" style={styles.setting} />
            <Button label="Resume" icon="play" variant="primary" onPress={onResume} testID="menu-resume" style={styles.setting} />
          </View>
        </Card>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0, 0, 0, 0.6)' },
  scroll: { flex: 1 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  card: { width: '100%', maxWidth: 460 },
  row: { flexDirection: 'row', gap: 12 },
  setting: { flex: 1, gap: 6 },
});
