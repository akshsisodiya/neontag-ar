// Practice against drones and bonus targets, without a room and without a connection. It never marks people: the detector does not run.

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import { useCamera } from '../app/useCamera';
import { useMatch } from '../app/useMatch';
import { GameCanvas } from '../draw/GameCanvas';
import { closeLobbyPictures } from '../draw/lobbyPictures';
import { color } from '../theme/tokens';
import { CameraFailed, CameraPaused, Message, Waiting } from '../ui/ArStage';
import { Button, IconButton } from '../ui/components';
import { MatchHudView } from './match/MatchHudView';
import { MenuSheet } from './match/MenuSheet';
import { Picture } from './match/Picture';

export function PracticeScreen() {
  const app = useApp();
  const { services } = app;
  const camera = useCamera(services.camera, 'environment');
  const [menu, setMenu] = useState(false);
  const [broken, setBroken] = useState(false);
  const playing = camera.state === 'running' && !broken;
  const { hud, session } = useMatch(services, 'practice', playing, !menu);
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [size, setSize] = useState({ w: window.width, h: window.height });

  useEffect(closeLobbyPictures, []);
  const openMenu = useCallback(() => setMenu(true), []);
  const leave = useCallback(() => app.navigate({ name: 'home' }), [app]);
  const onDrawError = useCallback((e: unknown) => {
    console.warn('Practice drawing failed', e);
    setBroken(true);
  }, []);

  // A swipe from the edge happens easily while playing: back opens the menu first.
  const menuOnBack = menu || playing;
  useEffect(() => {
    if (!menuOnBack) return;
    app.onBack = () => setMenu((open) => !open);
    return () => {
      app.onBack = null;
    };
  }, [app, menuOnBack]);

  return (
    <View
      style={styles.root}
      onLayout={({ nativeEvent: { layout } }) => setSize({ w: layout.width, h: layout.height })}
      testID="screen-practice">
      <View
        style={StyleSheet.absoluteFill}
        accessibilityElementsHidden={menu}
        importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}>
        <Picture hud={hud} />
        {playing && session ? (
          <>
            <GameCanvas createPainter={session.createPainter} onError={onDrawError} testID="match-drawing" />
            <MatchHudView session={session} w={size.w} h={size.h} insets={insets} leftHanded={services.settings.leftHanded} open={!menu} onMenu={openMenu} onExit={leave} />
          </>
        ) : (
          <SafeAreaView style={styles.waiting}>
            <View style={styles.bar}>
              <IconButton icon="close" label="Back" variant="panel" onPress={leave} testID="back" />
            </View>
            {camera.state === 'failed' ? (
              <CameraFailed error={camera.error} retry={camera.retry} />
            ) : broken ? (
              <Message title="The targets cannot be drawn" text="Try again. If it keeps failing, restart the app.">
                <Button label="Try again" variant="primary" onPress={() => setBroken(false)} testID="retry" />
              </Message>
            ) : camera.state === 'interrupted' ? (
              <CameraPaused />
            ) : (
              <Waiting title="Starting the camera…" />
            )}
          </SafeAreaView>
        )}
      </View>
      {menu ? (
        <MenuSheet
          title="Practice paused"
          leaveLabel="Leave practice"
          onResume={() => setMenu(false)}
          onLeave={leave}
          onRecenter={
            session && hud.state.motion.recenter
              ? () => {
                  setMenu(false);
                  session.setRun({ open: true });
                  session.press('recenter');
                }
              : undefined
          }
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  waiting: { flex: 1, paddingHorizontal: 16, paddingVertical: 10 },
  bar: { flexDirection: 'row' },
});
