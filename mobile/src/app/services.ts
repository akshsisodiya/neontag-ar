// Everything the screens share, created once (the native counterpart of client/src/main.ts).

import { AppState } from 'react-native';
import { NeonTagHaptics, NeonTagMotion, NeonTagSound, NeonTagStorage, NeonTagVision } from '../../modules/neontag-native/src';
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
import { TesterReport } from './testerReport';

export const SERVER_STORAGE_KEY = 'neontag.server';

/** The installed app: on Android for example 1.0.7 and 7 (docs/release.md), on iOS 1.0 (12) and 12 (docs/testflight.md). */
export interface AppVersion {
  readonly versionName: string;
  readonly versionCode: number;
}

export interface Services {
  /** null where the native side does not tell it (tests, the preview). */
  readonly version: AppVersion | null;
  readonly storage: KeyValueStorage;
  readonly server: string;
  readonly settings: LocalSettings;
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
  readonly camera: NativeCamera;
  readonly vision: NativeVisionPipeline;
  /** For testers, off by default. Stays on this phone until the player shares it. */
  readonly report: TesterReport;
  dispose(): void;
}

/** Remembers the server for the next createServices(). The default is not stored: a later version may bring another one. */
export function storeServer(storage: KeyValueStorage, server: string): void {
  if (server === DEFAULT_SERVER) storage.removeItem(SERVER_STORAGE_KEY);
  else storage.setItem(SERVER_STORAGE_KEY, server);
}

/** `deviceModel`: see StartProps in App.tsx. */
export function createServices(version: AppVersion | null = null, deviceModel: string | null = null): Services {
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
  const saveSettings = (patch: Partial<LocalSettings>): void => {
    Object.assign(settings, sanitizeSettingsPatch(patch));
    storeSettings(settings, storage);
    haptics.setEnabled(settings.haptics);
    sfx.setMuted(settings.muted);
  };
  const motionAnswer = new MotionAnswer({ settings, saveSettings, storage });
  const motion = new NativeMotionSensor(NeonTagMotion, () => NeonTagVision.nowMs(), () => motionAnswer.value);
  const report = new TesterReport({ settings, saveSettings, version, deviceModel });
  let wasAway = false;
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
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
    haptics,
    sfx,
    camera,
    vision,
    report,
    dispose() {
      appState.remove();
      clockFeed.stop();
      motion.stop();
      vision.dispose();
      camera.stop();
      conn.close();
    },
  };
}
