// Full-screen camera with an overlay, a top bar and the messages both camera screens share.

import type { ReactNode } from 'react';
import { ActivityIndicator, Linking, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ArSession } from '../app/useArSession';
import { nativeCameraHelp } from '../platform/cameraHelp';
import { color, radius } from '../theme/tokens';
import { CameraPreview, type NativeCameraError } from '../vision';
import { Button, Card, IconButton, LiveText, T } from './components';

interface ArStageProps {
  session: ArSession;
  title: string;
  onBack(): void;
  onSize(w: number, h: number): void;
  /** Drawn over the picture in its coordinates (dp). */
  overlay: ReactNode;
  /** Panels inside the safe area, below the top bar. */
  children: ReactNode;
  testID: string;
}

export function ArStage({ session, title, onBack, onSize, overlay, children, testID }: ArStageProps) {
  const onLayout = (ev: LayoutChangeEvent): void => {
    const { width, height } = ev.nativeEvent.layout;
    onSize(width, height);
  };
  return (
    <View style={styles.root} testID={testID}>
      <View style={StyleSheet.absoluteFill} onLayout={onLayout} testID="ar-picture">
        <CameraPreview style={StyleSheet.absoluteFill} zoom={1} />
        <View style={styles.overlay} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {session.running ? overlay : null}
        </View>
      </View>
      <SafeAreaView style={styles.safe} pointerEvents="box-none">
        <View style={styles.bar} pointerEvents="box-none">
          <IconButton icon="close" label="Back" variant="panel" onPress={onBack} testID="back" />
          <View style={styles.title}>
            <T variant="kicker" accessibilityRole="header" numberOfLines={1} style={styles.titleText}>
              {title}
            </T>
          </View>
          <View style={styles.fill} pointerEvents="none" />
          <Button
            label={session.facing === 'user' ? 'Back camera' : 'Selfie camera'}
            accessibilityLabel={session.facing === 'user' ? 'Use the back camera' : 'Use the selfie camera'}
            icon="swap"
            variant="panel"
            onPress={session.flip}
            testID="flip"
          />
        </View>
        <View style={styles.fill} pointerEvents="box-none">
          <SessionMessage session={session}>{children}</SessionMessage>
        </View>
      </SafeAreaView>
    </View>
  );
}

/** What keeps the picture or the detection from running, else the screen's own panels. */
export function SessionMessage({ session, children }: { session: ArSession; children?: ReactNode }) {
  if (session.camera === 'failed') return <CameraFailed error={session.cameraError} retry={session.retry} />;
  if (session.detector === 'failed') {
    return (
      <Message title="Person detection stopped" text="Try again. If it keeps failing, choose Lite in the settings or restart the app.">
        <Button label="Try again" variant="primary" onPress={session.retry} testID="retry" />
      </Message>
    );
  }
  if (session.camera === 'interrupted') return <CameraPaused />;
  if (!session.running) {
    return (
      <Waiting title={session.detector === 'loading' ? 'Loading person detection…' : 'Starting the camera…'} />
    );
  }
  return <>{children}</>;
}

export function CameraFailed({ error, retry }: { error: NativeCameraError | null; retry(): void }) {
  const help = nativeCameraHelp(error?.code ?? 'unknown', error?.blocked ?? false);
  return (
    <Message title={help.title} text={help.text}>
      {help.settings ? <Button label="Open settings" variant="primary" onPress={() => void Linking.openSettings()} testID="open-settings" /> : null}
      <Button label={help.retryLabel} variant={help.settings ? 'ghost' : 'primary'} onPress={retry} testID="retry" />
    </Message>
  );
}

export function CameraPaused() {
  return <Message title="Camera paused" text="It continues when the phone gives the camera back." />;
}

/** One line with a spinner. Its box has one size for every text, so that it stands still while the text changes. */
export function Waiting({ title }: { title: string }) {
  return (
    <View style={styles.center} pointerEvents="box-none">
      <Card style={styles.waiting} testID="ar-message">
        <ActivityIndicator color={color.accent} />
        <LiveText variant="heading" spoken={title} numberOfLines={1} adjustsFontSizeToFit style={styles.waitingText}>
          {title}
        </LiveText>
      </Card>
    </View>
  );
}

export function Message({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <View style={styles.center} pointerEvents="box-none">
      <Card style={styles.message} testID="ar-message">
        <LiveText variant="heading" spoken={text ? `${title}. ${text}` : title}>
          {title}
        </LiveText>
        {text ? <T>{text}</T> : null}
        <View style={styles.actions}>{children}</View>
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  fill: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  safe: { flex: 1, paddingHorizontal: 16, paddingVertical: 10 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flexShrink: 1, backgroundColor: color.hudPanel, borderRadius: 15, height: 30, paddingHorizontal: 12, justifyContent: 'center' },
  titleText: { color: color.text2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  message: { maxWidth: 400, borderRadius: radius.lg },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 14, width: 316, borderRadius: radius.lg },
  waitingText: { flex: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
});
