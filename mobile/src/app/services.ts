// Everything the screens share, created once (the native counterpart of client/src/main.ts).

import { AppState, Linking, Platform } from 'react-native';
import { NeonTagHaptics, NeonTagMotion, NeonTagSignIn, NeonTagSound, NeonTagStorage, NeonTagVision } from '../../modules/neontag-native/src';
import { Account } from '../account/Account';
import { NativeSfx } from '../audio/NativeSfx';
import {
  ClockSync,
  Connection,
  Haptics,
  RoomStore,
  feedServerClock,
  loadSettings,
  sanitizeSettingsPatch,
  storeSettings,
  type KeyValueStorage,
  type LocalSettings,
} from '../logic';
import { MotionAnswer, NativeMotionSensor } from '../motion';
import { DEFAULT_SERVER, parseServer, socketUrl } from '../platform/server';
import { singleWindowSlotLock } from '../platform/slotLock';
import { nativeSocket } from '../platform/socket';
import { createStorage } from '../platform/storage';
import { NativeCamera, NativeVisionPipeline } from '../vision';

export const SERVER_STORAGE_KEY = 'neontag.server';

/** The installed Android app, for example 1.0.7 and 7 (docs/release.md). */
export interface AppVersion {
  readonly versionName: string;
  readonly versionCode: number;
}

export interface Services {
  /** null where the native side does not tell it (iOS). */
  readonly version: AppVersion | null;
  readonly storage: KeyValueStorage;
  readonly server: string;
  readonly settings: LocalSettings;
  /** A change made by the player. */
  saveSettings(patch: Partial<LocalSettings>): void;
  readonly conn: Connection;
  readonly store: RoomStore;
  readonly haptics: Haptics;
  readonly sfx: NativeSfx;
  /** Server time of performance.now() readings, for comparing movement in a public place (ADR-0044). */
  readonly clock: ClockSync;
  /** The phone's rotation; also MatchPorts.compass. Whether it may be shared: motionRefused(services). */
  readonly motion: NativeMotionSensor;
  /** The player's answer about sharing movement. Only AppController changes it. */
  readonly motionAnswer: MotionAnswer;
  /** The optional account (ADR-0059). Nothing in the game waits for it. */
  readonly account: Account;
  readonly camera: NativeCamera;
  readonly vision: NativeVisionPipeline;
  dispose(): void;
}

/** Remembers the server for the next createServices(). The default is not stored: a later version may bring another one. */
export function storeServer(storage: KeyValueStorage, server: string): void {
  if (server === DEFAULT_SERVER) storage.removeItem(SERVER_STORAGE_KEY);
  else storage.setItem(SERVER_STORAGE_KEY, server);
}

export function createServices(version: AppVersion | null = null): Services {
  const storage = createStorage(NeonTagStorage);
  const settings = loadSettings(storage);
  const server = parseServer(storage.getItem(SERVER_STORAGE_KEY) ?? '', __DEV__) ?? DEFAULT_SERVER;
  const conn = new Connection(socketUrl(server), { socketFactory: nativeSocket });
  const store = new RoomStore(conn, {
    // There is no page reload: the relaunch copy alone brings the player back (ADR-0039).
    storage: null,
    relaunchStorage: storage,
    slotLock: singleWindowSlotLock,
  });
  const camera = new NativeCamera(NeonTagVision);
  const vision = new NativeVisionPipeline(NeonTagVision, camera, { model: settings.model });
  const haptics = new Haptics({
    vibrate: (pattern) => {
      NeonTagHaptics.vibrate(typeof pattern === 'number' ? [pattern] : pattern);
      return true;
    },
  });
  haptics.setEnabled(settings.haptics);
  const sfx = new NativeSfx(NeonTagSound);
  sfx.setMuted(settings.muted);
  const clock = new ClockSync();
  const clockFeed = feedServerClock(conn, clock);
  const applySettings = (patch: Partial<LocalSettings>): void => {
    Object.assign(settings, sanitizeSettingsPatch(patch));
    storeSettings(settings, storage);
    haptics.setEnabled(settings.haptics);
    sfx.setMuted(settings.muted);
  };
  const account = new Account({
    native: NeonTagSignIn,
    storage,
    server,
    client: Platform.OS === 'ios' ? 'ios' : 'android',
    settings: () => settings,
    adopt: applySettings,
  });
  const saveSettings = (patch: Partial<LocalSettings>): void => {
    const { name, look } = settings;
    applySettings(patch);
    if (settings.name !== name) account.store.edited('name');
    if (settings.look !== look) account.store.edited('look');
  };
  const offStatus = conn.onStatus((status) => {
    // The server is awake then.
    if (status === 'open') void account.store.refresh();
  });
  // Android: the browser gives the answer back as an address. The system may have ended the app meanwhile.
  const answers = Linking.addEventListener('url', ({ url }) => void account.answer(url));
  if (account.expectsAnswer) {
    Linking.getInitialURL().then(
      (url) => (url ? account.answer(url) : false),
      () => undefined,
    );
  }
  const motionAnswer = new MotionAnswer({ settings, saveSettings, storage });
  const motion = new NativeMotionSensor(NeonTagMotion, () => NeonTagVision.nowMs(), () => motionAnswer.value);
  let wasAway = false;
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      account.appReturned();
      if (wasAway) {
        wasAway = false;
        // While the phone slept its clocks may have stopped.
        clockFeed.restart();
        motion.resume();
        sfx.setAway(false);
      }
      conn.nudge();
      return;
    }
    // The system may end the app in the background without another event.
    store.stampSession();
    if (state === 'background') {
      wasAway = true;
      motion.suspend();
      sfx.setAway(true);
    }
  });
  return {
    version,
    storage,
    server,
    settings,
    saveSettings,
    conn,
    store,
    clock,
    motion,
    motionAnswer,
    account,
    haptics,
    sfx,
    camera,
    vision,
    dispose() {
      appState.remove();
      answers.remove();
      offStatus();
      account.dispose();
      clockFeed.stop();
      motion.stop();
      vision.dispose();
      camera.stop();
      conn.close();
    },
  };
}
