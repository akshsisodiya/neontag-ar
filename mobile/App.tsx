import { useCallback, useEffect, useState } from 'react';
import { AppState, BackHandler, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppContext, useApp } from './src/app/AppContext';
import { AppController } from './src/app/controller';
import { createServices, storeServer, type AppVersion } from './src/app/services';
import { trimLobbyPictures } from './src/draw/lobbyPictures';
import { preloadMatchGraphics } from './src/draw/matchGraphics';
import { AccountSheet } from './src/screens/AccountSheet';
import { ArCheckScreen } from './src/screens/ArCheckScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { LobbyScreen } from './src/screens/LobbyScreen';
import { LastResultsScreen, MatchScreen } from './src/screens/MatchScreen';
import { PracticeScreen } from './src/screens/PracticeScreen';
import { ScanScreen } from './src/screens/ScanScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { color } from './src/theme/tokens';
import { DialogView, ToastView } from './src/ui/components';
import { watchReduceMotion } from './src/ui/motion';

function CurrentScreen() {
  const { route } = useApp();
  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'archeck':
      return <ArCheckScreen />;
    case 'practice':
      return <PracticeScreen />;
    case 'scan':
      return <ScanScreen />;
    case 'lobby':
      return <LobbyScreen />;
    case 'results':
      return <LastResultsScreen />;
    case 'match':
      return <MatchScreen />;
  }
}

function Shell() {
  const app = useApp();
  const { accountOpen, dialog, toast } = app;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => app.back());
    return () => sub.remove();
  }, [app]);
  return (
    <>
      <View
        style={styles.root}
        accessibilityElementsHidden={dialog !== null}
        importantForAccessibility={dialog ? 'no-hide-descendants' : 'auto'}>
        <View style={styles.root} accessibilityElementsHidden={accountOpen} importantForAccessibility={accountOpen ? 'no-hide-descendants' : 'auto'}>
          <CurrentScreen />
        </View>
        {accountOpen ? <AccountSheet /> : null}
      </View>
      {dialog ? <DialogView dialog={dialog} onOk={() => app.confirmDialog()} onCancel={() => app.cancelDialog()} /> : null}
      {toast ? <ToastView toast={toast} /> : null}
    </>
  );
}

/** The start properties come from MainActivity.kt; iOS sends none. */
export default function App({ versionName, versionCode }: Partial<AppVersion>) {
  // A new number replaces every service: the server address changed.
  const [run, setRun] = useState(0);
  const [app, setApp] = useState<AppController | null>(null);
  useEffect(watchReduceMotion, []);
  useEffect(() => {
    // After the first screen: about 50 pictures are decoded on this thread.
    const timer = setTimeout(preloadMatchGraphics, 500);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const subs = [
      AppState.addEventListener('memoryWarning', trimLobbyPictures),
      AppState.addEventListener('change', (state) => {
        if (state === 'background') trimLobbyPictures();
      }),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);
  const restart = useCallback(() => setRun((n) => n + 1), []);
  useEffect(() => {
    const version = versionName && versionCode ? { versionName, versionCode } : null;
    const services = createServices(version);
    const controller = new AppController(services, (server) => {
      storeServer(services.storage, server);
      restart();
    });
    setApp(controller);
    services.conn.connect();
    return () => {
      setApp(null);
      controller.dispose();
      services.dispose();
    };
  }, [run, restart, versionName, versionCode]);
  return (
    <SafeAreaProvider style={styles.root}>
      <StatusBar barStyle="light-content" hidden />
      {app ? (
        <AppContext.Provider value={app}>
          <Shell />
        </AppContext.Provider>
      ) : (
        <View style={styles.root} />
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
});
