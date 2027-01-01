// App entry: builds the AppContext, mounts screens, follows the room phase globally (SPEC §7.2).

import './ui/styles.css';
import './ui/lobby/lobby.css';

import type { Phase } from '../../shared/protocol';
import { normalizeRoomCode } from '../../shared/rules';
import { AssetPrefetcher } from './ar/assetPrefetch';
import { Camera } from './ar/Camera';
import { ClockSync } from './ar/clockSync';
import { createBrowserMotionSensor } from './ar/MotionSensor';
import { VISION_RUNTIME_KEY, chooseVisionRuntime, prefetchAssets, type VisionRuntime } from './ar/visionAssets';
import { STAGE_RUNTIME } from './ar/visionProtocol';
import { VisionPipeline } from './ar/VisionPipeline';
import { Haptics } from './audio/Haptics';
import { Sfx } from './audio/Sfx';
import { gfx } from './fx/gfxFiles';
import { loadSavedSignature } from './game/signatureStore';
import { accountRequest } from './net/accountRequest';
import { Connection, defaultSocketUrl } from './net/Connection';
import { feedServerClock } from './net/serverClock';
import { RoomStore } from './state/RoomStore';
import { defaultRelaunchStorage, defaultSlotLock } from './state/roomSession';
import { loadSettings, sanitizeSettingsPatch, storeSettings } from './state/settings';
import { createWebAccount } from './state/webAccount';
import type { ConnectionApi, LocalSettings, Route, Screen, VisionPipelineApi } from './types';
import { signInMessage } from './ui/accountText';
import { checkedResult, takeRoomCode, takeSignInResult } from './ui/accountView';
import { SERVER_RESTART_TEXT, friendlyError, leftMessage } from './ui/errors';
import { fontsReady } from './ui/fonts';
import { InstallManager, iosVersion, isIosDevice } from './ui/install';
import { HistoryGuard } from './ui/historyGuard';
import { OrientationGate } from './ui/orientation';
import { Router } from './ui/router';
import { phaseNavigation } from './ui/routing';
import { createCalibrateScreen } from './ui/screens/CalibrateScreen';
import { createGameScreen } from './ui/screens/GameScreen';
import { createHomeScreen } from './ui/screens/HomeScreen';
import { createLobbyScreen } from './ui/screens/LobbyScreen';
import { createResultsScreen } from './ui/screens/ResultsScreen';
import type { ShellContext, ShellState } from './ui/shell';
import { Toaster } from './ui/toast';
import { PERIODIC_CHECK_MS, UpdateManager, isUpdateSafe } from './ui/update';
import { wantsOtherLook } from './ui/lobby/looks';
import { createUpdateBanner } from './ui/updateBanner';
import { closeTopSheet, onSheetsChange, openSheetCount } from './ui/widgets';

/** While the AR data download is in state 'error' and the app is visible, try again this often. */
const ASSET_SLOW_RETRY_MS = 90_000;

/** Elements whose taps get the UI click sound + a light haptic (the game screen has its own feedback). */
const TAP_FEEDBACK_SELECTOR = '.ui-btn, .ui-iconbtn, .ui-rowbtn, .home-account, .acc-provider, .ui-seg__opt, .ui-switch__input, .lob button, .lob-heads button';

function boot(): void {
  const appRoot = document.getElementById('app');
  if (!appRoot) throw new Error('#app element missing');
  // The bundled UI fonts (Graphite, #57): start loading now, so canvas text in a match draws with them.
  void fontsReady();

  // Created first: the browser may fire `beforeinstallprompt` very early.
  const install = new InstallManager(window);
  const settings: LocalSettings = loadSettings();
  const conn = new Connection(defaultSocketUrl());
  const params = new URLSearchParams(location.search);
  const roomParam = params.get('room');
  const store = new RoomStore(conn, {
    relaunchStorage: defaultRelaunchStorage(),
    slotLock: defaultSlotLock(),
    inviteCode: roomParam === null ? null : normalizeRoomCode(roomParam),
  });
  const camera = new Camera();
  const sfx = new Sfx();
  const haptics = new Haptics();
  sfx.setMuted(settings.muted);
  haptics.setEnabled(settings.haptics);
  const toaster = new Toaster(document.body);
  // Landscape-only (ADR-0033): the rotate prompt covers the app while a phone shows a portrait viewport.
  const orientation = new OrientationGate(window, appRoot);

  // --- AR data: downloaded on the first load, not when the first game starts (ADR-0027) -------------------------
  const assetBase = new URL(import.meta.env.BASE_URL || '/', location.href).href;
  const assets = new AssetPrefetcher({
    fetch: (url, init) => fetch(url, init),
    // Whatever the service worker stored (its cache-first route for /models/ and /mediapipe/).
    isCached: async (url) => typeof caches !== 'undefined' && (await caches.match(url)) !== undefined,
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(new Error('aborted'));
          },
          { once: true },
        );
      }),
    now: () => performance.now(),
  });
  // The runtime the pose pipeline will use here (module worker, or the main-thread fallback on e.g. Safari 16).
  const readRuntime = (): string | null => {
    try {
      return localStorage.getItem(VISION_RUNTIME_KEY);
    } catch {
      return null;
    }
  };
  const ua = navigator.userAgent;
  let runtime: VisionRuntime = chooseVisionRuntime(
    readRuntime(),
    isIosDevice(ua, navigator.maxTouchPoints ?? 0) ? (iosVersion(ua)?.major ?? null) : null,
    typeof OffscreenCanvas !== 'undefined',
  );
  const wantedAssets = (): ReturnType<typeof prefetchAssets> => prefetchAssets(assetBase, [settings.model], runtime);
  assets.setAssets(wantedAssets());

  // --- vision: one shared pipeline, created lazily with the user's model setting ---------------------------------
  let pipeline: VisionPipeline | null = null;
  const ensureVision = async (onProgress?: (stage: string, fraction: number) => void): Promise<VisionPipelineApi> => {
    // Never let the bar run backwards when the pipeline's own (cache-served) download starts after the prefetch.
    let floor = 0;
    const report = (stage: string, fraction: number): void => {
      floor = Math.max(floor, fraction);
      onProgress?.(stage, floor);
    };
    // A first-load download is running: wait for it (and show its progress) instead of fetching the same files.
    if (assets.busy) await assets.whenSettled((f) => report(STAGE_RUNTIME, 0.8 * f));
    if (!pipeline) pipeline = new VisionPipeline({ model: settings.model });
    const p = pipeline;
    // init() is idempotent and may be retried after a failure. The prefetch waits while it downloads.
    const ready = p.init(onProgress ? report : undefined);
    assets.hold(ready);
    const result = await ready;
    // Prefetch the runtime this device really uses from now on (e.g. the main-thread fallback on Safari 16).
    const used: VisionRuntime = result.inWorker ? 'module' : 'classic';
    if (used !== runtime) {
      runtime = used;
      assets.setAssets(wantedAssets());
    }
    try {
      localStorage.setItem(VISION_RUNTIME_KEY, used);
    } catch {
      // Storage blocked: the guess is used again next time.
    }
    // The game loaded (and the worker cached) the files itself, e.g. while the prefetch was paused.
    void assets.recheck();
    return p;
  };

  const applySettings = (patch: Partial<LocalSettings>): void => {
    const clean = sanitizeSettingsPatch(patch);
    const prevModel = settings.model;
    // Mutated in place: screens hold on to ctx.settings.
    Object.assign(settings, clean);
    storeSettings(settings);
    if (clean.muted !== undefined) sfx.setMuted(settings.muted);
    if (clean.haptics !== undefined) haptics.setEnabled(settings.haptics);
    if (clean.model !== undefined && clean.model !== prevModel) {
      if (pipeline) {
        const switching = pipeline.setModel(settings.model);
        // The pipeline downloads the new model itself: the prefetch must not fetch it a second time meanwhile.
        assets.hold(switching);
        switching.catch((err: unknown) => {
          console.error('[neontag] model switch failed', err);
          toaster.show('Could not load that detection model — check your connection', 'error');
        });
      }
      assets.setAssets(wantedAssets());
    }
  };

  // --- optional sign-in (ADR-0059): a copy of the name and the character; nothing waits for it ----------------------
  const browserStorage = (kind: 'localStorage' | 'sessionStorage'): Storage | null => {
    try {
      return window[kind];
    } catch {
      return null;
    }
  };
  const account = createWebAccount({
    request: accountRequest((url, init) => fetch(url, init)),
    storage: browserStorage('localStorage'),
    settings: () => settings,
    adopt: applySettings,
  });
  /** Changes made by the player; what comes from the account goes through applySettings(). */
  const saveSettings = (patch: Partial<LocalSettings>): void => {
    const before = { name: settings.name, look: settings.look };
    applySettings(patch);
    account.settingsSaved(before, settings);
  };

  // --- deep link ?room=CODE: pre-fill Home's join field --------------------------------------------------------
  const shell: ShellState = { joinCode: '', focusJoin: false };
  if (roomParam !== null) {
    shell.joinCode = normalizeRoomCode(roomParam);
    shell.focusJoin = true;
  }
  // Back from Apple or Google: `?signin=<result>`.
  const signInResult = takeSignInResult(params);
  if (signInResult !== null) shell.joinCode ||= takeRoomCode(browserStorage('sessionStorage'));
  if (roomParam !== null || signInResult !== null) {
    // Consumed: a later reload should not pre-fill an old code or tell an old result again.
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
    get lastCloseCode() {
      return conn.lastCloseCode;
    },
  };

  let router: Router | null = null;
  const navigate = (route: Route): void => {
    // Room screens need a room; without one (left / kicked meanwhile) go home instead.
    const needsRoom = route.name === 'lobby' || route.name === 'results' || (route.name === 'game' && route.mode === 'online');
    router?.navigate(needsRoom && !store.room ? { name: 'home' } : route);
  };

  // Motion sensors for practice drones (ADR-0031): listening starts with practice, never before.
  const motion = createBrowserMotionSensor();

  // Server time of performance.now() readings, for comparing movement in a public place (ADR-0044).
  const clock = new ClockSync();
  const clockFeed = feedServerClock(conn, clock);

  const ctx: ShellContext = {
    conn: appConn,
    store,
    camera,
    motion,
    clock,
    orientation,
    ensureVision,
    sfx,
    haptics,
    settings,
    saveSettings,
    navigate,
    toast: (message, kind = 'info', ms) => toaster.show(message, kind, ms),
    install,
    assets,
    shell,
    account,
    tabStorage: browserStorage('sessionStorage'),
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
  // The outfit scan is the one screen that also works upright: a standing person fits it better (ADR-0038).
  router.onChange((route) => orientation.setUprightAllowed(route.name === 'calibrate'));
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
    // And the character picked earlier on this phone.
    if (me && wantsOtherLook(me, settings.look)) conn.send({ t: 'name', name: me.name, look: settings.look });
  });

  store.onLeft((reason) => {
    const msg = leftMessage(reason, lastCode);
    // Easy way back in: Home pre-fills the code of the room just left (not after a kick: the server refuses it; not after a
    // server restart: the room is gone).
    shell.joinCode = lastCode && reason !== 'kicked' && reason !== 'restarted' ? lastCode : '';
    lastPhase = null;
    navigate({ name: 'home' });
    toaster.show(msg.text, msg.kind, reason === 'restarted' ? 8_000 : undefined);
  });

  store.onServerRestart(() => toaster.show(SERVER_RESTART_TEXT, 'info', 8_000));

  store.onSlotBusy((code) => {
    lastCode = null;
    toaster.show(`Room ${code} is still open in another window`, 'info');
  });

  store.onError((code) => {
    // Expired sessions are reported through onLeft('expired'); NOT_IN_ROOM outside a room is just a late echo.
    if (code === 'SESSION_EXPIRED' || (code === 'NOT_IN_ROOM' && !store.room)) return;
    toaster.show(friendlyError(code), 'error', code === 'VERSION_MISMATCH' ? 10_000 : undefined);
  });

  // Asked when the game connection opens: the server is awake then.
  conn.onStatus((status) => {
    if (status === 'open') void account.store.refresh();
  });
  if (signInResult !== null) {
    const tell = (result: typeof signInResult): void => {
      const msg = signInMessage(result, account.store.state.account?.provider);
      if (msg) toaster.show(msg.text, msg.kind);
    };
    if (signInResult === 'ok') void account.store.signedIn(null).then((yes) => tell(checkedResult('ok', yes, account.store.state)));
    else tell(signInResult);
  }

  // Set up with the service worker below (production only).
  let updates: UpdateManager | null = null;
  let updateBanner: ReturnType<typeof createUpdateBanner> | null = null;

  // --- connection health hints -----------------------------------------------------------------------------------
  // A failed AR data download tries again when the network may be back (never after a storage failure: that would
  // only download the same bytes again). Also slowly while the app is visible, because a Render wake or deploy can
  // outlast the automatic retries and the browser fires no 'online' when the device never went offline.
  const retryAssets = (): void => {
    const s = assets.snapshot;
    if ((s.state === 'error' && s.errorKind !== 'storage') || s.state === 'retrying') assets.retry();
  };
  window.addEventListener('online', () => {
    conn.nudge();
    retryAssets();
  });
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && assets.snapshot.state === 'error') retryAssets();
  }, ASSET_SLOW_RETRY_MS);
  // In the background (another app in front) no game sound may play: suspend the audio (all screens).
  sfx.setBackground(document.visibilityState === 'hidden');
  document.addEventListener('visibilitychange', () => {
    sfx.setBackground(document.visibilityState === 'hidden');
    // An app in the background can be killed without another event: remember now when the server was last heard.
    if (document.visibilityState === 'hidden') store.stampSession();
    if (document.visibilityState === 'visible') {
      // While the phone slept its clocks may have stopped.
      clockFeed.restart();
      conn.nudge();
      // An installed iPhone app may come back from Apple without a new page load.
      if (conn.status === 'open') void account.store.refresh();
      if (assets.snapshot.state === 'error') retryAssets();
      // A home-screen app is mostly resumed, not reloaded: look for a new version now (ADR-0028).
      updates?.check();
      updateBanner?.reset();
    }
  });
  window.addEventListener('pagehide', () => store.stampSession());
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    conn.nudge();
    void account.store.refresh();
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
  // Buttons that start something (Create / Join / Practice / Start …) carry `data-lock-landscape`: on
  // Android their tap enters fullscreen and locks the screen to landscape (ADR-0033). Capture phase: the request
  // must run inside the gesture, before the screen's own handler navigates away.
  document.addEventListener(
    'click',
    (ev) => {
      const el = ev.target instanceof Element ? ev.target.closest('[data-lock-landscape]') : null;
      if (el && !(el instanceof HTMLButtonElement && el.disabled)) void orientation.requestLandscape();
    },
    { capture: true },
  );
  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target.closest(TAP_FEEDBACK_SELECTOR) : null;
    if (!target || (target instanceof HTMLButtonElement && target.disabled)) return;
    sfx.play('ui_tap');
    haptics.pulse('tap');
  });

  // --- service worker (production builds only: the dev server serves unbundled modules) ---------------------------
  // Also drives the "Update available" banner (ADR-0028) and the first-load AR data download (ADR-0027), which
  // needs a controlling worker: its cache-first route is what stores the files.
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const sw = navigator.serviceWorker;
    const mgr = new UpdateManager({
      container: sw,
      reload: () => location.reload(),
      now: () => Date.now(),
      setTimeout: (cb, ms) => window.setTimeout(cb, ms),
    });
    updates = mgr;
    updateBanner = createUpdateBanner(mgr);
    const syncSafe = (): void => mgr.setSafe(isUpdateSafe(router?.route ?? null, store.room?.phase ?? null));
    router.onChange(syncSafe);
    store.subscribe(syncSafe);
    syncSafe();
    window.setInterval(() => {
      if (document.visibilityState === 'visible') mgr.check(true);
    }, PERIODIC_CHECK_MS);

    const startAssets = (): void => {
      const net = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      // iPhone / iPad browser tab: a Home Screen app gets its own storage on iOS, so the data would be downloaded
      // twice; the game downloads it when played in the tab, or the player taps Download (ADR-0027).
      if (install.iosGuide !== null) assets.setPaused('ios-tab');
      else if (net?.saveData) assets.setPaused('save-data');
      else {
        assets.start();
        return;
      }
      void assets.recheck();
    };
    if (sw.controller) startAssets();
    else {
      // First visit: the worker claims this page once it activated (clients.claim()); start then.
      assets.setUnsupported();
      sw.addEventListener('controllerchange', startAssets, { once: true });
    }
    // Ask the browser not to evict the AR data (granted heuristically; installed apps usually qualify).
    const offReady = assets.onChange((s) => {
      if (s.state !== 'ready') return;
      offReady();
      void navigator.storage?.persisted?.().then((persisted) => (persisted ? true : navigator.storage.persist?.())).catch(() => undefined);
    });

    const register = (): void => {
      sw.register('/sw.js', { scope: '/' }).then(
        (reg) => mgr.attach(reg),
        (err: unknown) => {
          console.warn('[neontag] service worker registration failed', err);
        },
      );
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  } else {
    assets.setUnsupported();
  }

  navigate({ name: 'home' });
  conn.connect();
  // Game sprites (#66): fetched and decoded once Home is up and the browser is idle, long before a match draws them.
  const loadSprites = (): void => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void gfx.load(), { timeout: 3000 });
    else window.setTimeout(() => void gfx.load(), 600);
  };
  if (document.readyState === 'complete') loadSprites();
  else window.addEventListener('load', loadSprites, { once: true });
  // The app is up: the boot-rescue script in index.html (ADR-0032) stands down.
  (window as Window & { __neontagBooted?: boolean }).__neontagBooted = true;
}

boot();
