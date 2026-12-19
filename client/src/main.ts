// App entry: builds the AppContext, mounts screens, follows the room phase globally (SPEC §7.2).

import './ui/styles.css';

import type { Phase } from '../../shared/protocol';
import { normalizeRoomCode } from '../../shared/rules';
import { Camera } from './ar/Camera';
import { VisionPipeline } from './ar/VisionPipeline';
import { Haptics } from './audio/Haptics';
import { Sfx } from './audio/Sfx';
import { loadSavedSignature } from './game/signatureStore';
import { Connection, defaultSocketUrl } from './net/Connection';
import { RoomStore } from './state/RoomStore';
import { loadSettings, sanitizeSettingsPatch, storeSettings } from './state/settings';
import type { ConnectionApi, LocalSettings, Route, Screen, VisionPipelineApi } from './types';
import { friendlyError, leftMessage } from './ui/errors';
import { InstallManager } from './ui/install';
import { HistoryGuard } from './ui/historyGuard';
import { Router } from './ui/router';
import { phaseNavigation } from './ui/routing';
import { createCalibrateScreen } from './ui/screens/CalibrateScreen';
import { createGameScreen } from './ui/screens/GameScreen';
import { createHomeScreen } from './ui/screens/HomeScreen';
import { createLobbyScreen } from './ui/screens/LobbyScreen';
import { createResultsScreen } from './ui/screens/ResultsScreen';
import type { ShellContext, ShellState } from './ui/shell';
import { Toaster } from './ui/toast';
import { closeTopSheet, onSheetsChange, openSheetCount } from './ui/widgets';

/** Elements whose taps get the UI click sound + a light haptic (the game screen has its own feedback). */
const TAP_FEEDBACK_SELECTOR = '.ui-btn, .ui-iconbtn, .ui-seg__opt, .ui-switch__input, .lobby-code, .lobby-player__kick';

function boot(): void {
  const appRoot = document.getElementById('app');
  if (!appRoot) throw new Error('#app element missing');

  // Created first: the browser may fire `beforeinstallprompt` very early.
  const install = new InstallManager(window);
  const settings: LocalSettings = loadSettings();
  const conn = new Connection(defaultSocketUrl());
  const store = new RoomStore(conn);
  const camera = new Camera();
  const sfx = new Sfx();
  const haptics = new Haptics();
  sfx.setMuted(settings.muted);
  haptics.setEnabled(settings.haptics);
  const toaster = new Toaster(document.body);

  // --- vision: one shared pipeline, created lazily with the user's model setting ---------------------------------
  let pipeline: VisionPipeline | null = null;
  const ensureVision = (onProgress?: (stage: string, fraction: number) => void): Promise<VisionPipelineApi> => {
    if (!pipeline) pipeline = new VisionPipeline({ model: settings.model });
    const p = pipeline;
    // init() is idempotent and may be retried after a failure.
    return p.init(onProgress).then(() => p);
  };

  const saveSettings = (patch: Partial<LocalSettings>): void => {
    const clean = sanitizeSettingsPatch(patch);
    const prevModel = settings.model;
    // Mutated in place: screens hold on to ctx.settings.
    Object.assign(settings, clean);
    storeSettings(settings);
    if (clean.muted !== undefined) sfx.setMuted(settings.muted);
    if (clean.haptics !== undefined) haptics.setEnabled(settings.haptics);
    if (clean.model !== undefined && clean.model !== prevModel && pipeline) {
      pipeline.setModel(settings.model).catch((err: unknown) => {
        console.error('[neontag] model switch failed', err);
        toaster.show('Could not load that detection model — check your connection', 'error');
      });
    }
  };

  // --- deep link ?room=CODE: pre-fill Home's join field --------------------------------------------------------
  const shell: ShellState = { joinCode: '', focusJoin: false };
  const params = new URLSearchParams(location.search);
  const roomParam = params.get('room');
  if (roomParam !== null) {
    shell.joinCode = normalizeRoomCode(roomParam);
    shell.focusJoin = true;
    // Consumed: a later reload should not pre-fill an old code again.
    params.delete('room');
    const qs = params.toString();
    history.replaceState(history.state, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
  }

  // The connection handed to screens: `leave` goes through the store, so the session is forgotten even when the
  // socket is down (otherwise the next reconnect would resume the room the player just left).
  const appConn: ConnectionApi = {
    connect: () => conn.connect(),
    close: () => conn.close(),
    send: (msg) => (msg.t === 'leave' ? store.leave() : conn.send(msg)),
    get status() {
      return conn.status;
    },
    onMessage: (cb) => conn.onMessage(cb),
    onStatus: (cb) => conn.onStatus(cb),
    get rttMs() {
      return conn.rttMs;
    },
    serverNow: () => conn.serverNow(),
  };

  let router: Router | null = null;
  const navigate = (route: Route): void => {
    // Room screens need a room; without one (left / kicked meanwhile) go home instead.
    const needsRoom = route.name === 'lobby' || route.name === 'results' || (route.name === 'game' && route.mode === 'online');
    router?.navigate(needsRoom && !store.room ? { name: 'home' } : route);
  };

  const ctx: ShellContext = {
    conn: appConn,
    store,
    camera,
    ensureVision,
    sfx,
    haptics,
    settings,
    saveSettings,
    navigate,
    toast: (message, kind = 'info') => toaster.show(message, kind),
    install,
    shell,
  };

  const screenFor = (route: Route): Screen => {
    switch (route.name) {
      case 'home':
        return createHomeScreen(ctx);
      case 'lobby':
        return createLobbyScreen(ctx);
      case 'results':
        return createResultsScreen(ctx);
      case 'calibrate':
        return createCalibrateScreen(ctx, route.returnTo);
      case 'game':
        return createGameScreen(ctx, route.mode);
    }
  };

  router = new Router(appRoot, screenFor, (err, route) => {
    console.error(`[neontag] screen '${route.name}' failed`, err);
    toaster.show('Something went wrong — back to the start screen', 'error');
    if (route.name !== 'home') router?.navigate({ name: 'home' });
  });

  // --- system back button / gesture (ADR-0021) ---------------------------------------------------------------------
  // On room screens (and while a sheet is open) a guard history entry keeps back from closing the app; back then
  // closes the newest sheet or goes to the screen's onBack (e.g. "Leave the room?").
  const guard = new HistoryGuard(
    history,
    () => openSheetCount() > 0 || (router?.route != null && router.route.name !== 'home'),
    () => {
      if (closeTopSheet()) return;
      router?.back();
    },
  );
  router.onChange(() => guard.sync());
  onSheetsChange(() => guard.sync());
  window.addEventListener('popstate', () => guard.handlePopState());

  // --- global phase following ----------------------------------------------------------------------------------
  let lastPhase: Phase | null = null;
  let lastCode: string | null = store.session?.code ?? null;
  store.subscribe(() => {
    const room = store.room;
    lastCode = room?.code ?? store.session?.code ?? lastCode;
    const phase = room?.phase ?? null;
    const prev = lastPhase;
    lastPhase = phase;
    const target = phaseNavigation(prev, phase, router?.route ?? null, false);
    if (target) navigate(target);
  });

  store.onWelcome(({ resumed }) => {
    const room = store.room;
    if (!room) return;
    lastPhase = room.phase;
    const target = phaseNavigation(null, room.phase, router?.route ?? null, true);
    if (target) navigate(target);
    if (resumed) toaster.show(`Back in room ${room.code}`, 'success');
    else sfx.play('ui_join');
    // Re-use the outfit scan saved on this phone when the server has none for us yet.
    const saved = loadSavedSignature();
    const me = store.me();
    if (saved && me && !me.signature) conn.send({ t: 'signature', signature: saved.signature, swatch: saved.swatch });
  });

  store.onLeft((reason) => {
    const msg = leftMessage(reason, lastCode);
    // Easy way back in: Home pre-fills the code of the room just left (not after a kick: the server refuses it).
    shell.joinCode = lastCode && reason !== 'kicked' ? lastCode : '';
    lastPhase = null;
    navigate({ name: 'home' });
    toaster.show(msg.text, msg.kind);
  });

  store.onError((code) => {
    // Expired sessions are reported through onLeft('expired'); NOT_IN_ROOM outside a room is just a late echo.
    if (code === 'SESSION_EXPIRED' || (code === 'NOT_IN_ROOM' && !store.room)) return;
    toaster.show(friendlyError(code), 'error', code === 'VERSION_MISMATCH' ? 10_000 : undefined);
  });

  // --- connection health hints -----------------------------------------------------------------------------------
  window.addEventListener('online', () => conn.nudge());
  // In the background (another app in front) no game sound may play: suspend the audio (all screens).
  sfx.setBackground(document.visibilityState === 'hidden');
  document.addEventListener('visibilitychange', () => {
    sfx.setBackground(document.visibilityState === 'hidden');
    if (document.visibilityState === 'visible') conn.nudge();
  });
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) conn.nudge();
  });

  // --- audio unlock on the first user gesture (iOS) + UI tap feedback --------------------------------------------
  const unlockEvents = ['pointerup', 'touchend', 'click', 'keydown'] as const;
  const unlockAudio = (): void => {
    void sfx.unlock().then(() => {
      if (!sfx.ready) return;
      for (const t of unlockEvents) window.removeEventListener(t, unlockAudio, true);
    });
  };
  for (const t of unlockEvents) window.addEventListener(t, unlockAudio, { capture: true, passive: true });
  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest(TAP_FEEDBACK_SELECTOR) : null;
    if (!target || (target instanceof HTMLButtonElement && target.disabled)) return;
    sfx.play('ui_tap');
    haptics.pulse('tap');
  });

  // --- service worker (production builds only: the dev server serves unbundled modules) ---------------------------
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const register = (): void => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err: unknown) => {
        console.warn('[neontag] service worker registration failed', err);
      });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  navigate({ name: 'home' });
  conn.connect();
}

boot();
