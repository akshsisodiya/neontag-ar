// Everything the screens share, created once (the native counterpart of client/src/main.ts).

import { AppState } from 'react-native';
import { NeonTagHaptics, NeonTagStorage, NeonTagVision } from '../../modules/neontag-native/src';
import {
  Connection,
  Haptics,
  RoomStore,
  loadSettings,
  sanitizeSettingsPatch,
  storeSettings,
  type KeyValueStorage,
  type LocalSettings,
  type MotionSensorApi,
} from '../logic';
import { noMotion } from '../motion/noMotion';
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
  saveSettings(patch: Partial<LocalSettings>): void;
  readonly conn: Connection;
  readonly store: RoomStore;
  readonly motion: MotionSensorApi;
  readonly haptics: Haptics;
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
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') conn.nudge();
    // The system may end the app in the background without another event.
    else store.stampSession();
  });
  return {
    version,
    storage,
    server,
    settings,
    saveSettings(patch) {
      Object.assign(settings, sanitizeSettingsPatch(patch));
      storeSettings(settings, storage);
      haptics.setEnabled(settings.haptics);
    },
    conn,
    store,
    motion: noMotion,
    haptics,
    camera,
    vision,
    dispose() {
      appState.remove();
      vision.dispose();
      camera.stop();
      conn.close();
    },
  };
}
