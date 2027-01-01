// An online match: the running one, then its results.

import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../app/AppContext';
import { useArSession } from '../app/useArSession';
import { useMatch } from '../app/useMatch';
import { GameCanvas } from '../draw/GameCanvas';
import { closeLobbyPictures } from '../draw/lobbyPictures';
import { color } from '../theme/tokens';
import { Message, SessionMessage } from '../ui/ArStage';
import { Button, IconButton } from '../ui/components';
import { MatchHudView } from './match/MatchHudView';
import { MenuSheet } from './match/MenuSheet';
import { Picture } from './match/Picture';
import { Results } from './match/Results';

export function MatchScreen() {
  const { room } = useApp().services.store;
  if (!room) return null;
  return room.phase === 'ended' ? <Results room={room} /> : <LiveMatch />;
}

/** From the lobby. */
export function LastResultsScreen() {
  const { room } = useApp().services.store;
  return room ? <Results room={room} last /> : null;
}

/** The match goes on without this phone, so the game runs from the start; the HUD appears with the first picture and then stays. */
function LiveMatch() {
  const app = useApp();
  const { services } = app;
  const ar = useArSession(services, 'environment');
  const [menu, setMenu] = useState(false);
  const [broken, setBroken] = useState(false);
  const open = !menu && app.dialog === null;
  // Before that the HUD would show an empty health bar and a FIRE button that does nothing, behind the message.
  const [seen, setSeen] = useState(false);
  if (ar.running && !seen) setSeen(true);
  const { hud, session } = useMatch(services, 'online', ar.running && !broken, open);
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [size, setSize] = useState({ w: window.width, h: window.height });

  useEffect(closeLobbyPictures, []);

  // Who joined a running match, or was not ready when the host started, has not been asked yet: about an old scan, then about movement.
  useEffect(() => app.askAboutScan({ next: () => app.afterMovementQuestion(() => undefined) }), [app]);

  // A swipe from the edge happens easily while playing: back opens the menu, and leaving is asked there.
  useEffect(() => {
    app.onBack = () => setMenu((open) => !open);
    return () => {
      app.onBack = null;
    };
  }, [app]);
  const openMenu = useCallback(() => setMenu(true), []);
  const onDrawError = useCallback((e: unknown) => {
    console.warn('Match drawing failed', e);
    setBroken(true);
  }, []);

  return (
    <View style={styles.root} onLayout={({ nativeEvent: { layout } }) => setSize({ w: layout.width, h: layout.height })} testID="screen-match">
      <View style={StyleSheet.absoluteFill} accessibilityElementsHidden={menu} importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}>
        <Picture hud={hud} />
        {session && seen && !broken ? (
          <>
            <GameCanvas createPainter={session.createPainter} onError={onDrawError} testID="match-drawing" />
            <MatchHudView session={session} w={size.w} h={size.h} insets={insets} leftHanded={services.settings.leftHanded} open={open} onMenu={openMenu} />
          </>
        ) : null}
        <SafeAreaView style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {seen ? null : (
            <View style={styles.bar}>
              <IconButton icon="hudMenu" label="Menu" variant="panel" onPress={openMenu} testID="open-menu" />
            </View>
          )}
          {broken ? (
            <Message title="The match cannot be drawn" text="Try again. If it keeps failing, restart the app: you come back into this match.">
              <Button label="Try again" variant="primary" onPress={() => setBroken(false)} testID="retry" />
              <Button label="Menu" onPress={openMenu} testID="open-menu" />
            </Message>
          ) : (
            <SessionMessage session={ar} />
          )}
        </SafeAreaView>
      </View>
      {menu ? <MenuSheet online title="Menu" leaveLabel="Leave match" onResume={() => setMenu(false)} onLeave={() => app.askLeave()} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  bar: { position: 'absolute', right: 16, top: 10, zIndex: 1 },
});
