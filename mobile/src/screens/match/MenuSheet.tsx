import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useApp } from '../../app/AppContext';
import { color, radius } from '../../theme/tokens';
import { Button, Card, IconButton, T } from '../../ui/components';
import { Icon, type IconName } from '../../ui/Icon';
import { Appear } from '../../ui/motion';
import { Switch } from '../../ui/Rows';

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
  const { settings, store, conn, motionAnswer, report } = app.services;
  const place = online && store.room?.settings.place === 'public';
  return (
    <Appear style={styles.scrim} accessibilityViewIsModal testID="match-menu">
      <ScrollView style={styles.scroll} contentContainerStyle={styles.center}>
        <Appear way="up" ms={200} style={styles.sheet}>
          <Card style={styles.card}>
            <View style={styles.head}>
              <View style={styles.titles}>
                <T variant="heading" accessibilityRole="header">
                  {title}
                </T>
                {online ? <T variant="note">The match goes on: the others can still tag you.</T> : null}
              </View>
              <IconButton icon="close" label="Close the menu" onPress={onResume} testID="menu-close" />
            </View>
            <View style={styles.grid}>
              <Toggle icon="sound" label="Sound" on={!settings.muted} onChange={(on) => app.setMuted(!on)} testID="menu-sound" />
              <Toggle icon="vibrate" label="Vibration" on={settings.haptics} onChange={(on) => app.setHaptics(on)} testID="menu-haptics" />
              <Toggle icon="hand" label="Left-handed" on={settings.leftHanded} onChange={(on) => app.setLeftHanded(on)} testID="menu-hand" />
              {place ? <Toggle icon="phone" label="Share movement" on={motionAnswer.value === 'granted'} onChange={(on) => app.setMovement(on)} testID="menu-movement" /> : null}
              {onRecenter ? <Button label="Targets in front of me" icon="crosshair" onPress={onRecenter} testID="menu-recenter" style={styles.item} /> : null}
              {online ? <Toggle icon="info" label="Report for testers" on={report.on} onChange={(on) => app.setTesterReport(on)} testID="menu-report-on" /> : null}
              {online && report.on ? <Button label="Share the report" icon="share" onPress={() => app.shareTesterReport()} testID="menu-report" style={styles.item} /> : null}
              {online && store.isHost() ? <Button label="End match for everyone" variant="danger" icon="close" disabled={conn.status !== 'open'} onPress={() => app.askEndMatch()} testID="menu-end" style={styles.item} /> : null}
            </View>
            <View style={styles.actions}>
              <Button label={leaveLabel} icon="exit" onPress={onLeave} testID="menu-leave" style={styles.action} />
              <Button label="Resume" icon="play" variant="primary" onPress={onResume} testID="menu-resume" style={styles.action} />
            </View>
          </Card>
        </Appear>
      </ScrollView>
    </Appear>
  );
}

function Toggle({ icon, label, on, onChange, testID }: { icon: IconName; label: string; on: boolean; onChange(on: boolean): void; testID: string }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      onPress={() => onChange(!on)}
      testID={testID}
      style={({ pressed }) => [styles.item, styles.toggle, pressed && styles.pressed]}>
      <Icon name={icon} ink={on ? color.icon : color.text4} />
      <T variant="button" numberOfLines={1} style={styles.label}>
        {label}
      </T>
      <Switch on={on} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(13, 15, 17, 0.78)' },
  scroll: { flex: 1 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 14 },
  sheet: { width: '100%', maxWidth: 600 },
  card: { padding: 14, gap: 12, borderColor: color.line2 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 4 },
  titles: { flex: 1, gap: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  // Two in a row; one that is left alone takes the whole width.
  item: { minHeight: 48, flexBasis: '46%', flexGrow: 1 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 12, borderRadius: radius.md, borderWidth: 1, borderColor: color.line2 },
  label: { flex: 1 },
  pressed: { backgroundColor: color.raise },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minHeight: 48 },
});
