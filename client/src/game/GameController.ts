// The game screen in the browser (SPEC §7.3): the shell around MatchEngine, which plays the match. Here: page elements and the DOM HUD,
// camera and pose pipeline start-up with their overlays, menu, keyboard, wake lock, page visibility, the requestAnimationFrame loop
// and `window.__neontag`.
//
// Render loop: one requestAnimationFrame callback per display frame; detection runs asynchronously (worker) and only feeds the engine,
// so rendering never waits for it. Exceptions inside a frame are caught (logged once) so the loop keeps running. Everything acquired
// on mount (listeners, subscriptions, camera, wake lock, rAF) is released on unmount; the shared vision pipeline is stopped, never
// disposed.

import { FOV_DEFAULT_DEG, FOV_IPHONE_DEG } from '../ar/devicePose';
import { FxEngine } from '../fx/FxEngine';
import { browserCanvas, gfx } from '../fx/gfxFiles';
import { fontsReady } from '../ui/fonts';
import { oldScanQuestion } from '../ui/lobby/lobbyView';
import { askMotion, motionRefused, willAskMotion } from '../ui/motionConsent';
import { askPhoneModel, setTesterReport, shareTesterReport, testerReport } from '../ui/testerReport';
import type { AppContext, CameraErrorCode, VisionInitResult, VisionPipelineApi } from '../types';
import { FULL_FRAME } from '../types';
import { Disposer, h } from './dom';
import { Hud } from './Hud';
import { cameraHelp, detectPlatform } from './hudFormat';
import { MatchEngine, type MatchDebugState, type PlayMode } from './MatchEngine';
import { ConfirmDialog, ErrorOverlay, LoadingOverlay, MenuSheet, type MenuItem } from './overlays';
import type { PracticeBonusOptions } from './PracticeAuthority';
import { REPORT_EVERY_MS } from './recognitionReport';
import { isOldScan, loadSavedSignature, saveSignature } from './signatureStore';

/** Debug / test snapshot exposed as `window.__neontag.debug()` while the game screen is mounted (SPEC §3). */
export interface GameDebugState extends MatchDebugState {
  visionFps: number;
  inferenceMs: number;
  delegate: 'GPU' | 'CPU' | null;
  inWorker: boolean | null;
  overlay: 'loading' | 'error' | 'menu' | 'confirm' | null;
  errorKind: string | null;
  /** The rotate prompt covers the game (portrait phone, ADR-0033): no input; the match and session go on. */
  inputBlocked: boolean;
  renderErrors: number;
}

/** Options a test can set before the page loads: `window.__neontag.practiceOptions`. */
interface PracticeTestOptions {
  /** Number of practice drones (default DRONE_COUNT; 0 = none, people only). */
  drones?: number;
  seed?: number;
  /** Camera field of view override (degrees). */
  fov?: number;
  /** Bonus targets (ADR-0034): false = off; or timing / reward overrides. */
  bonus?: false | PracticeBonusOptions;
}

type CameraState = 'idle' | 'starting' | 'ok' | 'error';
type VisionState = 'idle' | 'loading' | 'ok' | 'error';

/** After a reload an iPhone needs one tap to deliver motion again: try this often at most. */
const MOTION_TAP_TRIES = 3;
const CAMERA_CODES: readonly CameraErrorCode[] = ['denied', 'not_found', 'insecure_context', 'in_use', 'unsupported', 'unknown'];

/** The old scan (its time) that the player refused during a match: not asked again in the next one. */
let refusedScan: number | null = null;

/** One overlay canvas + FxEngine shared by every game-screen mount (sprites are expensive to rebuild). */
let sharedFx: { canvas: HTMLCanvasElement; fx: FxEngine } | null = null;

function getSharedFx(): { canvas: HTMLCanvasElement; fx: FxEngine } {
  if (!sharedFx) {
    const canvas = h('canvas', { class: 'nt-game__fx', attrs: { 'aria-hidden': 'true' } });
    sharedFx = { canvas, fx: new FxEngine(canvas, { createCanvas: browserCanvas, gfx }) };
  }
  return sharedFx;
}

interface NeontagHook {
  debug?: () => GameDebugState;
  [key: string]: unknown;
}

function hookHost(): { __neontag?: NeontagHook } {
  return window as unknown as { __neontag?: NeontagHook };
}

export class GameController {
  private readonly ctx: AppContext;
  private readonly mode: PlayMode;
  private readonly d = new Disposer();
  private disposed = false;
  private mounted = false;
  /** The match itself. Set by mount(). */
  private engine!: MatchEngine;

  // DOM.
  private root!: HTMLElement;
  private stage!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private fx!: FxEngine;
  private hud!: Hud;
  private loading!: LoadingOverlay;
  private error!: ErrorOverlay;
  private menu!: MenuSheet;
  private confirm!: ConfirmDialog;

  // Vision.
  private pipeline: VisionPipelineApi | null = null;
  private visionInfo: VisionInitResult | null = null;
  private frameUnsub: (() => void) | null = null;
  private visionErrorUnsub: (() => void) | null = null;
  private pipelineRunning = false;
  private cameraState: CameraState = 'idle';
  private cameraErrorCode: CameraErrorCode | null = null;
  private cameraErrorMessage = '';
  private visionState: VisionState = 'idle';
  private visionError = '';
  private visionStage = 'Loading AI';
  private visionFraction: number | null = null;
  private cameraCheckAt = 0;
  private reportAt = 0;
  private appliedTransform = '';
  /** Taps that may still ask for motion access again (public place). */
  private motionTapsLeft = MOTION_TAP_TRIES;

  // Loop.
  private raf = 0;
  private renderErrors = 0;
  private loggedFrameError = false;
  private width = 1;
  private height = 1;
  private orient = '';
  private keyFiring = false;
  private wakeLock: WakeLockSentinel | null = null;
  private debugFn: (() => GameDebugState) | null = null;
  private fovFn: ((deg: number) => void) | null = null;
  private centerFn: (() => boolean) | null = null;

  constructor(ctx: AppContext, mode: PlayMode) {
    this.ctx = ctx;
    this.mode = mode;
  }

  private get paused(): boolean {
    return this.engine.paused;
  }

  // =========================================================================================================
  // Lifecycle
  // =========================================================================================================

  mount(parent: HTMLElement): void {
    if (this.mounted || this.disposed) return;
    this.mounted = true;
    const ctx = this.ctx;

    this.stage = h('div', { class: 'nt-game__stage' });
    const shared = getSharedFx();
    this.canvas = shared.canvas;
    this.fx = shared.fx;
    this.fx.clear();
    // The bundled fonts normally finished loading at boot (main.ts); if not, text cached meanwhile was drawn with
    // the fallback face: redraw it once they are in (fontsReady never rejects and gives up after 2.5 s).
    void fontsReady().then((ok) => {
      if (ok && this.mounted && !this.disposed) this.fx.fontsLoaded();
    });
    this.hud = new Hud(this.mode, {
      fireDown: () => this.engine.fireDown(),
      fireUp: () => this.engine.fireUp(),
      reload: () => this.engine.reload(),
      switchWeapon: () => this.engine.switchWeapon(),
      scope: () => this.engine.scope(),
      menu: () => this.openMenu(),
      exit: () => this.exitPractice(),
      motion: () => this.engine.motionTapped(),
      recenter: () => this.engine.recenter(),
      who: () => this.engine.pressWho(),
      pickWho: (playerId) => this.engine.pickWho(playerId),
      missed: () => {
        // What is seen now, not up to half a second ago.
        this.updateReport();
        testerReport.missed();
      },
      panels: (rects) => this.fx.setPanels(rects),
    });
    this.engine = this.createEngine();
    const exitLabel = this.mode === 'practice' ? 'Exit practice' : 'Leave match';
    this.loading = new LoadingOverlay('Starting AR', exitLabel, () => this.exitRequested());
    this.error = new ErrorOverlay();
    this.menu = new MenuSheet('Menu', () => this.closeMenu());
    this.confirm = new ConfirmDialog();
    this.root = h(
      'div',
      { class: `nt-game nt-game--${this.mode}`, attrs: { 'data-testid': 'game-screen' } },
      this.stage,
      this.canvas,
      this.hud.el,
      this.loading.el,
      this.error.el,
      this.menu.el,
      this.confirm.el,
    );
    this.applyHand();
    parent.append(this.root);

    // The camera's current element; Camera.start() swaps in a fresh one in its place for each new stream (ADR-0030),
    // so ctx.camera.video is read again wherever it is used.
    const video = ctx.camera.video;
    video.classList.add('nt-game__video');
    this.stage.append(video);

    this.measure();
    this.bindInput();
    this.engine.start();
    if (this.mode === 'online') this.bindMotionTap();
    if (ctx.settings.testerReport) askPhoneModel();
    this.installDebug();

    this.d.on(document, 'visibilitychange', () => {
      if (document.hidden) this.pause();
      else this.resume();
    });
    this.requestWakeLock();
    this.raf = requestAnimationFrame(this.loop);
    void this.startCamera();
    void this.startVision();
    if (this.mode === 'online') void this.askAboutOldScan();
  }

  unmount(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.d.dispose();
    try {
      this.frameUnsub?.();
      this.frameUnsub = null;
      if (this.pipeline && this.pipelineRunning) this.pipeline.stop();
      this.pipeline?.setCrop(FULL_FRAME);
      this.pipelineRunning = false;
      this.ctx.camera.stop();
      this.releaseWakeLock();
    } finally {
      // Also when the camera or the detector fails to stop: no movement may be sent after leaving.
      if (this.mounted) this.engine.stop();
    }
    this.removeDebug();
    if (this.mounted) {
      const video = this.ctx.camera.video;
      video.classList.remove('nt-game__video');
      video.style.transform = '';
      video.remove();
      this.fx.releaseSprites();
      this.canvas.remove();
      this.hud.dispose();
      this.loading.dispose();
      this.error.dispose();
      this.menu.dispose();
      this.confirm.dispose();
      this.root.remove();
    }
  }

  private createEngine(): MatchEngine {
    const { ctx } = this;
    const practice = this.mode === 'practice';
    const opts = (practice ? (hookHost().__neontag?.practiceOptions ?? null) : null) as PracticeTestOptions | null;
    return new MatchEngine(
      {
        store: ctx.store,
        conn: ctx.conn,
        clock: ctx.clock,
        motion: ctx.motion,
        compass: window,
        camera: ctx.camera,
        detector: {
          running: () => this.pipeline !== null && this.pipelineRunning,
          setCrop: (crop) => this.pipeline?.setCrop(crop),
        },
        fx: this.fx,
        hud: this.hud,
        sfx: ctx.sfx,
        haptics: ctx.haptics,
        settings: ctx.settings,
        now: () => performance.now(),
        inputBlocked: () => this.menu.isOpen || this.confirm.isOpen || ctx.orientation.blocked,
        movementRefused: () => motionRefused(ctx),
        releaseControls: () => this.releaseControls(),
        showCamera: (zoom, mirror) => this.showCamera(zoom, mirror),
      },
      {
        mode: this.mode,
        bonus: opts && (opts.bonus === false || typeof opts.bonus === 'object') ? opts.bonus : undefined,
        drones: opts?.drones,
        seed: typeof opts?.seed === 'number' ? opts.seed : undefined,
        fovDeg: practice ? resolveFov(opts?.fov) : undefined,
        reducedMotion: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
        touchDevice: typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0,
      },
    );
  }

  // =========================================================================================================
  // Camera + vision start-up
  // =========================================================================================================

  private async startCamera(): Promise<void> {
    if (this.disposed) return;
    this.cameraState = 'starting';
    this.cameraErrorCode = null;
    this.updateOverlays();
    try {
      await this.ctx.camera.start('environment');
      if (this.disposed) return;
      if (!this.ctx.camera.active) throw Object.assign(new Error('The camera did not start.'), { code: 'unknown' });
      this.cameraState = 'ok';
      // Every stream has a fresh <video> element (ADR-0030): write the zoom / mirror transform onto it again on the
      // next frame; maybeRun() below moves detection onto it.
      this.appliedTransform = '';
      // New camera stream: old tracks belong to the previous stream.
      this.engine.forgetPeople();
    } catch (err) {
      if (this.disposed) return;
      this.cameraState = 'error';
      const code = (err as { code?: unknown } | null)?.code;
      this.cameraErrorCode = CAMERA_CODES.includes(code as CameraErrorCode) ? (code as CameraErrorCode) : 'unknown';
      this.cameraErrorMessage = err instanceof Error ? err.message : String(err);
    }
    this.maybeRun();
  }

  private async startVision(): Promise<void> {
    if (this.disposed) return;
    this.visionState = 'loading';
    this.visionStage = 'Loading AI';
    this.visionFraction = null;
    this.updateOverlays();
    try {
      const pipeline = await this.ctx.ensureVision((stage, fraction) => {
        if (this.disposed) return;
        this.visionStage = stage;
        this.visionFraction = fraction;
        this.updateOverlays();
      });
      if (this.disposed) return;
      this.pipeline = pipeline;
      this.visionState = 'ok';
      // Detection that stops for good later (repeated crashes / hangs) shows the same overlay with Retry.
      if (!this.visionErrorUnsub) {
        this.visionErrorUnsub = pipeline.onError((e) => {
          if (this.disposed) return;
          this.visionState = 'error';
          this.visionError = e.message;
          this.updateOverlays();
        });
        this.d.add(() => this.visionErrorUnsub?.());
      }
      // init() is idempotent: resolves immediately with the delegate / worker info for the debug view.
      pipeline
        .init()
        .then((r) => {
          this.visionInfo = r;
        })
        .catch(() => undefined);
    } catch (err) {
      if (this.disposed) return;
      this.visionState = 'error';
      this.visionError = err instanceof Error ? err.message : String(err);
    }
    this.maybeRun();
  }

  /** Starts detection once both the camera and the pipeline are ready; updates the overlays. */
  private maybeRun(): void {
    if (this.disposed) return;
    this.updateOverlays();
    if (this.paused || this.cameraState !== 'ok' || this.visionState !== 'ok' || !this.pipeline) return;
    const pipeline = this.pipeline;
    if (!this.frameUnsub) this.frameUnsub = pipeline.onFrame((frame) => this.engine.onDetection(frame));
    pipeline.start(this.ctx.camera.video);
    this.pipelineRunning = true;
    // Force the crop to be re-sent (the shared pipeline may carry a crop from elsewhere).
    this.engine.resendCrop();
  }

  /** iPhone after a reload during a match in a public place: the permission is there, but only a tap brings it back. */
  private bindMotionTap(): void {
    this.d.on(
      this.root,
      'click',
      () => {
        if (this.engine.place !== 'public' || this.motionTapsLeft <= 0 || !willAskMotion(this.ctx)) return;
        this.motionTapsLeft--;
        void askMotion(this.ctx);
      },
      { capture: true },
    );
  }

  private updateOverlays(): void {
    if (this.disposed || !this.mounted) return;
    if (this.cameraState === 'error') {
      this.loading.hide();
      const code = this.cameraErrorCode ?? 'unknown';
      const help = cameraHelp(code, detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0), this.cameraErrorMessage);
      if (this.error.kind !== `camera:${code}`) {
        this.error.show({
          kind: `camera:${code}`,
          title: help.title,
          lines: help.lines,
          retryLabel: 'Retry',
          onRetry: () => {
            this.ctx.sfx.unlock().catch(() => undefined);
            void this.startCamera();
          },
          exitLabel: this.mode === 'practice' ? 'Exit practice' : 'Leave match',
          onExit: () => this.exitRequested(),
        });
      }
      return;
    }
    if (this.visionState === 'error') {
      this.loading.hide();
      if (this.error.kind !== 'vision') {
        this.error.show({
          kind: 'vision',
          title: 'AR could not start',
          lines: [this.visionError || 'The pose detector failed to load.', 'Check your connection and tap Retry.'],
          retryLabel: 'Retry',
          onRetry: () => void this.startVision(),
          exitLabel: this.mode === 'practice' ? 'Exit practice' : 'Leave match',
          onExit: () => this.exitRequested(),
        });
      }
      return;
    }
    this.error.hide();
    if (this.cameraState === 'starting' || this.visionState === 'loading') {
      const stage =
        this.visionState === 'loading'
          ? `${this.visionStage}${this.visionFraction !== null ? ` · ${Math.round(this.visionFraction * 100)}%` : '…'}`
          : 'Starting camera…';
      this.loading.set(stage, this.visionState === 'loading' ? this.visionFraction : null);
      this.loading.show();
    } else {
      this.loading.hide();
    }
  }

  // =========================================================================================================
  // Visibility, wake lock, sizing, input
  // =========================================================================================================

  private pause(): void {
    if (this.paused || this.disposed) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.engine.pause();
    if (this.pipeline && this.pipelineRunning) this.pipeline.stop();
    this.pipelineRunning = false;
    this.releaseWakeLock();
  }

  private resume(): void {
    if (!this.paused || this.disposed) return;
    this.engine.resume();
    // iOS ends the camera track while the page is in the background: restart it.
    if (this.cameraState === 'ok' && !this.ctx.camera.active) void this.startCamera();
    else this.maybeRun();
    this.requestWakeLock();
    if (!this.raf) this.raf = requestAnimationFrame(this.loop);
  }

  private requestWakeLock(): void {
    if (this.disposed || this.paused || document.hidden) return;
    if (!('wakeLock' in navigator) || !navigator.wakeLock || this.wakeLock) return;
    navigator.wakeLock
      .request('screen')
      .then((sentinel) => {
        if (this.disposed || this.paused) {
          sentinel.release().catch(() => undefined);
          return;
        }
        this.wakeLock = sentinel;
        sentinel.addEventListener('release', () => {
          if (this.wakeLock === sentinel) this.wakeLock = null;
        });
      })
      .catch(() => undefined); // Not allowed (battery saver, no gesture yet): the screen may dim.
  }

  private releaseWakeLock(): void {
    const s = this.wakeLock;
    this.wakeLock = null;
    s?.release().catch(() => undefined);
  }

  private measure(): void {
    const r = this.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width || window.innerWidth));
    const hgt = Math.max(1, Math.round(r.height || window.innerHeight));
    if (w !== this.width || hgt !== this.height) {
      this.width = w;
      this.height = hgt;
      this.hud.measurePanels();
    }
    this.syncScreen();
  }

  /** Tells the engine the size and pixel ratio of the screen (cheap when nothing changed). */
  private syncScreen(): void {
    this.engine.setScreen(this.width, this.height, Math.min(2, window.devicePixelRatio || 1));
  }

  private showCamera(zoom: number, mirror: boolean): void {
    const transform = `scale(${zoom})${mirror ? ' scaleX(-1)' : ''}`;
    if (transform === this.appliedTransform) return;
    this.ctx.camera.video.style.transform = transform;
    this.appliedTransform = transform;
  }

  /** A held FIRE button or key looks and counts as let go. */
  private releaseControls(): void {
    this.hud.releaseFire();
    if (this.keyFiring) {
      this.keyFiring = false;
      this.hud.setFirePressed(false);
    }
  }

  private bindInput(): void {
    const root = this.root;
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.measure());
      ro.observe(root);
      this.d.add(() => ro.disconnect());
    }
    this.d.on(window, 'resize', () => this.measure());
    this.d.on(window, 'orientationchange', () => this.measure());
    // No context menu, selection, double-tap zoom or pinch on the game screen.
    this.d.on(root, 'contextmenu', (e) => e.preventDefault());
    this.d.on(root, 'dblclick', (e) => e.preventDefault());
    this.d.on(root, 'selectstart', (e) => e.preventDefault());
    this.d.on(root, 'gesturestart', (e: Event) => e.preventDefault());
    this.d.on(
      root,
      'touchmove',
      (e: TouchEvent) => {
        if (e.touches.length > 1) e.preventDefault();
      },
      { passive: false },
    );
    // The first touch unlocks audio (if the lobby did not already).
    this.d.on(root, 'pointerdown', () => {
      this.ctx.sfx.unlock().catch(() => undefined);
    }, { capture: true });
    this.d.on(window, 'keydown', (e) => this.onKey(e, true));
    this.d.on(window, 'keyup', (e) => this.onKey(e, false));
    this.d.on(window, 'blur', () => this.engine.releaseTriggers());
    // Portrait phone (ADR-0033): the rotate prompt covers the game. A finger holding FIRE while the phone turns gets
    // no pointerup under the prompt: release the trigger now. The match, camera and detection keep running.
    this.d.add(
      this.ctx.orientation.onChange((blocked) => {
        if (blocked) this.engine.releaseTriggers();
      }),
    );
  }

  /** Desktop shortcuts: Space/Enter fire, R reload, Q switch, E/Z scope, X WHO? / "not Anna", Esc menu. */
  private onKey(e: KeyboardEvent, down: boolean): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (down && this.ctx.orientation.blocked) return;
    const overlayOpen = this.menu.isOpen || this.confirm.isOpen;
    if (e.code === 'Space' || e.code === 'Enter') {
      if (overlayOpen && down) return;
      e.preventDefault();
      if (down && !e.repeat && !this.keyFiring) {
        this.keyFiring = true;
        this.hud.setFirePressed(true);
        this.engine.fireDown();
      } else if (!down && this.keyFiring) {
        this.keyFiring = false;
        this.hud.setFirePressed(false);
        this.engine.fireUp();
      }
      return;
    }
    if (!down || e.repeat) return;
    if (e.code === 'Escape') {
      if (this.confirm.isOpen) return;
      if (this.menu.isOpen) this.closeMenu();
      else this.openMenu();
      return;
    }
    if (overlayOpen) return;
    if (e.code === 'KeyR') this.engine.reload();
    else if (e.code === 'KeyQ') this.engine.switchWeapon();
    else if (e.code === 'KeyE' || e.code === 'KeyZ') this.engine.scope();
    else if (e.code === 'KeyX') this.engine.pressWho();
  }

  private applyHand(): void {
    this.root.dataset.hand = this.ctx.settings.leftHanded ? 'left' : 'right';
  }

  // =========================================================================================================
  // Menu
  // =========================================================================================================

  private openMenu(): void {
    if (this.disposed) return;
    this.engine.releaseTriggers();
    this.menu.open(this.menuItems());
  }

  private closeMenu(): void {
    this.menu.close();
  }

  private menuItems(): MenuItem[] {
    const { ctx } = this;
    const reopen = (): void => this.menu.open(this.menuItems());
    const items: MenuItem[] = [
      { id: 'resume', label: 'Resume', onSelect: () => this.closeMenu() },
      {
        id: 'sound',
        label: 'Sound',
        toggle: !ctx.sfx.muted,
        onSelect: () => {
          const muted = !ctx.sfx.muted;
          ctx.sfx.setMuted(muted);
          ctx.saveSettings({ muted });
          reopen();
        },
      },
      {
        id: 'haptics',
        label: 'Vibration',
        toggle: ctx.settings.haptics,
        onSelect: () => {
          const on = !ctx.settings.haptics;
          ctx.haptics.setEnabled(on);
          ctx.saveSettings({ haptics: on });
          reopen();
        },
      },
      {
        id: 'lefthand',
        label: 'Left-handed controls',
        toggle: ctx.settings.leftHanded,
        onSelect: () => {
          ctx.saveSettings({ leftHanded: !ctx.settings.leftHanded });
          this.applyHand();
          reopen();
        },
      },
      {
        id: 'skeleton',
        label: 'Show pose skeletons',
        toggle: ctx.settings.showSkeleton,
        onSelect: () => {
          ctx.saveSettings({ showSkeleton: !ctx.settings.showSkeleton });
          reopen();
        },
      },
    ];
    if (this.mode === 'online') {
      items.push({
        id: 'report',
        label: 'Report for testers',
        toggle: ctx.settings.testerReport,
        onSelect: () => {
          setTesterReport(ctx, !ctx.settings.testerReport);
          if (ctx.settings.testerReport) this.updateReport();
          else this.hud.setReport(null);
          reopen();
        },
      });
      if (ctx.settings.testerReport) items.push({ id: 'report-share', label: 'Share the report', onSelect: () => void shareTesterReport(ctx) });
    }
    if (this.mode === 'practice') {
      if (this.engine.canRecenter) {
        items.push({
          id: 'recenter',
          label: 'Recenter targets',
          onSelect: () => {
            this.closeMenu();
            this.engine.recenter();
          },
        });
      }
      items.push({ id: 'exit', label: 'Exit practice', danger: true, onSelect: () => this.exitPractice() });
      return items;
    }
    const phase = ctx.store.room?.phase;
    if (ctx.store.isHost() && (phase === 'playing' || phase === 'countdown')) {
      items.push({ id: 'end', label: 'End match for everyone', danger: true, onSelect: () => void this.endMatch() });
    }
    items.push({ id: 'leave', label: 'Leave match', danger: true, onSelect: () => void this.leaveMatch() });
    return items;
  }

  /**
   * System back button / gesture (ADR-0021): closes the confirm dialog or the menu first; otherwise practice
   * exits and an online match asks "Leave the match?" (never leaves without asking).
   */
  handleBack(): void {
    if (this.disposed) return;
    if (this.confirm.isOpen) this.confirm.dismiss();
    else if (this.menu.isOpen) this.closeMenu();
    else this.exitRequested();
  }

  private exitPractice(): void {
    this.ctx.navigate({ name: 'home' });
  }

  /** Exit from the loading / error overlays. */
  private exitRequested(): void {
    if (this.mode === 'practice') this.exitPractice();
    else void this.leaveMatch();
  }

  /**
   * Who joins a running match, or did not answer in the lobby, has no scan in the room yet when theirs is old. With several opponents the
   * others could then neither name nor hit them, so the question comes here too (as in the native app).
   */
  private async askAboutOldScan(): Promise<void> {
    const { store, conn } = this.ctx;
    const me = store.me();
    const scan = me && !me.signature ? loadSavedSignature() : null;
    if (!scan || !isOldScan(scan) || scan.savedAt === refusedScan) return;
    const q = oldScanQuestion(scan.savedAt, Date.now());
    const yes = await this.confirm.ask(q.title, q.text, q.yes, 'No', false);
    if (this.disposed) return;
    if (!yes) {
      refusedScan = scan.savedAt;
      return;
    }
    // As good as new from now on. Without a connection main.ts sends it after the reconnect.
    saveSignature(scan);
    conn.send({ t: 'signature', signature: scan.signature, swatch: scan.swatch });
  }

  private async endMatch(): Promise<void> {
    this.closeMenu();
    const ok = await this.confirm.ask('End the match?', 'The match ends now for everyone and the results are shown.', 'End match');
    if (ok && !this.disposed) this.ctx.conn.send({ t: 'end' });
  }

  private async leaveMatch(): Promise<void> {
    this.closeMenu();
    const ok = await this.confirm.ask('Leave the match?', 'You will leave the room. You can join again with the room code.', 'Leave', 'Stay');
    if (!ok || this.disposed) return;
    this.ctx.conn.send({ t: 'leave' });
    this.ctx.navigate({ name: 'home' });
  }

  // =========================================================================================================
  // Frame loop
  // =========================================================================================================

  private readonly loop = (now: number): void => {
    if (this.disposed || this.paused) {
      this.raf = 0;
      return;
    }
    // Schedule first: an exception in this frame must not stop the loop.
    this.raf = requestAnimationFrame(this.loop);
    try {
      this.step(now);
    } catch (err) {
      this.renderErrors++;
      if (!this.loggedFrameError) {
        this.loggedFrameError = true;
        console.error('[game] frame failed (further errors are counted, not logged)', err);
      }
    }
  };

  private step(now: number): void {
    const cam = this.ctx.camera;
    this.syncScreen();
    const orient = this.width > this.height ? 'landscape' : 'portrait';
    if (orient !== this.orient) {
      this.orient = orient;
      this.root.dataset.orient = orient;
    }
    // Camera health: restart a camera whose track ended while we were visible (e.g. taken by another app).
    if (this.cameraState === 'ok' && !cam.active && now >= this.cameraCheckAt) {
      this.cameraCheckAt = now + 2000;
      void this.startCamera();
    }
    this.engine.frame(now);
    if (now >= this.reportAt && this.mode === 'online' && this.ctx.settings.testerReport) {
      this.reportAt = now + REPORT_EVERY_MS;
      this.updateReport();
    }
  }

  /** Report for testers (Settings): looks at the people in view twice a second. */
  private updateReport(): void {
    const phase = this.ctx.store.room?.phase;
    if (this.pipelineRunning && (phase === 'countdown' || phase === 'playing')) {
      const stats = this.pipeline?.stats;
      testerReport.add({ people: this.engine.peopleInView(), fps: stats?.fps, inferenceMs: stats?.inferenceMs });
    }
    this.hud.setReport(testerReport.lines());
  }

  // =========================================================================================================
  // Debug hook
  // =========================================================================================================

  private installDebug(): void {
    const fn = (): GameDebugState => this.debugState();
    this.debugFn = fn;
    const host = hookHost();
    host.__neontag = { ...(host.__neontag ?? {}), debug: fn };
    // Tests: move the screen-mode bonus target under the crosshair (true when there was one).
    const centre = (): boolean => this.engine.centerBonus();
    this.centerFn = centre;
    host.__neontag.centerBonus = centre;
    if (this.mode === 'practice') {
      // Tuning on real phones: window.__neontag.setPracticeFov(deg) (also ?fov= in the URL).
      const setFov = (deg: number): void => this.engine.setFov(deg);
      this.fovFn = setFov;
      host.__neontag.setPracticeFov = setFov;
    }
  }

  private removeDebug(): void {
    const host = hookHost();
    if (host.__neontag && host.__neontag.debug === this.debugFn) {
      const rest = { ...host.__neontag };
      delete rest.debug;
      if (rest.setPracticeFov === this.fovFn) delete rest.setPracticeFov;
      if (rest.centerBonus === this.centerFn) delete rest.centerBonus;
      host.__neontag = rest;
    }
    this.debugFn = null;
    this.fovFn = null;
    this.centerFn = null;
  }

  private debugState(): GameDebugState {
    const stats = this.pipeline ? this.pipeline.stats : { fps: 0, inferenceMs: 0, latencyMs: 0 };
    const overlay = this.confirm.isOpen
      ? 'confirm'
      : this.menu.isOpen
        ? 'menu'
        : this.error.kind
          ? 'error'
          : this.loading.visible
            ? 'loading'
            : null;
    return {
      ...this.engine.debug(),
      visionFps: round1(stats.fps),
      inferenceMs: round1(stats.inferenceMs),
      delegate: this.visionInfo ? this.visionInfo.delegate : null,
      inWorker: this.visionInfo ? this.visionInfo.inWorker : null,
      overlay,
      errorKind: this.error.kind,
      inputBlocked: this.ctx.orientation.blocked,
      renderErrors: this.renderErrors,
    };
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Camera field of view for the drone projection: test option, then `?fov=`, then a per-platform estimate. */
function resolveFov(option: number | undefined): number {
  const ok = (v: number): boolean => Number.isFinite(v) && v >= 20 && v <= 130;
  if (typeof option === 'number' && ok(option)) return option;
  try {
    const q = Number(new URLSearchParams(location.search).get('fov'));
    if (q && ok(q)) return q;
  } catch {
    // No location (tests): use the estimate.
  }
  return detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0) === 'ios' ? FOV_IPHONE_DEG : FOV_DEFAULT_DEG;
}
