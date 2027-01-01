// Outfit scan screen (SPEC §1.3, §7.4): selfie camera by default (toggle: back camera so a friend can scan
// you), mirrored live preview with a guide outline and the detected skeleton. ScanGuide says what to do, one thing at a time and large
// enough to read from 3 m: front, side, back, other side, with a sound after each. From the front on the scan can be finished early.
// Then the colours + quality hint with Save / Rescan.
// Save stores the signature locally (signatureStore) and uploads it with a `signature` message when in a room.
//
// The shared vision pipeline is started on the camera video while scanning and stopped (never disposed) on
// unmount; the camera is released on unmount.

import { Viewport } from '../../ar/Viewport';
import { Disposer, h, setHidden, setText, toggleClass } from '../../game/dom';
import { icon, ICONS } from '../../game/Hud';
import { cameraHelp, detectPlatform, qualityBars, qualityHint } from '../../game/hudFormat';
import { ErrorOverlay, LoadingOverlay } from '../../game/overlays';
import { DEFAULT_SCAN_OPTIONS, SCAN_STEPS, ScanGuide, scanInstruction, scanTakenText, type ScanProblem, type ScanState, type ScanStep } from '../../game/scanGuide';
import { saveSignature, signatureMessage } from '../../game/signatureStore';
import { ScreenLock } from '../../game/wakeLock';
import { FULL_FRAME, LM } from '../../types';
import { swatchBackground } from '../lobby/swatch';
import { isHandheld, readTraits } from '../orientation';
import { Steady } from '../steady';
import type {
  AppContext,
  CameraErrorCode,
  DetectionFrame,
  FacingMode,
  Landmark,
  Screen,
  SignatureResult,
  VisionPipelineApi,
} from '../../types';
import '../game.css';

type ReturnTo = 'lobby' | 'home';

/** Snapshot exposed as `window.__neontag.calibration()` while the screen is mounted (tests / debugging). */
export interface CalibrationDebugState {
  /** 'scanning' = nothing is wrong with the picture; else what the player has to change. */
  status: ScanProblem | 'scanning' | 'done' | 'starting' | 'error';
  /** What the player has to show now; null when done. */
  step: ScanStep | null;
  /** Good pictures of each side. */
  taken: readonly number[];
  /** The scan can be finished early. */
  canFinish: boolean;
  fraction: number;
  facing: FacingMode;
  done: boolean;
  swatch: string | null;
  quality: number | null;
  samples: number;
  signatureLength: number;
  /** The newer description was made too. */
  outfit: boolean;
  error: string | null;
  /** Scanning is held (page hidden). */
  paused: boolean;
}

/** Skeleton segments drawn as the live guide (BlazePose indices). */
const BONES: ReadonlyArray<readonly [number, number]> = [
  [LM.LEFT_SHOULDER, LM.RIGHT_SHOULDER],
  [LM.LEFT_SHOULDER, LM.LEFT_ELBOW],
  [LM.LEFT_ELBOW, LM.LEFT_WRIST],
  [LM.RIGHT_SHOULDER, LM.RIGHT_ELBOW],
  [LM.RIGHT_ELBOW, LM.RIGHT_WRIST],
  [LM.LEFT_SHOULDER, LM.LEFT_HIP],
  [LM.RIGHT_SHOULDER, LM.RIGHT_HIP],
  [LM.LEFT_HIP, LM.RIGHT_HIP],
  [LM.LEFT_HIP, LM.LEFT_KNEE],
  [LM.LEFT_KNEE, LM.LEFT_ANKLE],
  [LM.RIGHT_HIP, LM.RIGHT_KNEE],
  [LM.RIGHT_KNEE, LM.RIGHT_ANKLE],
];
const JOINTS: readonly number[] = [
  LM.LEFT_SHOULDER,
  LM.RIGHT_SHOULDER,
  LM.LEFT_ELBOW,
  LM.RIGHT_ELBOW,
  LM.LEFT_WRIST,
  LM.RIGHT_WRIST,
  LM.LEFT_HIP,
  LM.RIGHT_HIP,
  LM.LEFT_KNEE,
  LM.RIGHT_KNEE,
  LM.LEFT_ANKLE,
  LM.RIGHT_ANKLE,
];
const MIN_V = 0.3;
const CAMERA_CODES: readonly CameraErrorCode[] = ['denied', 'not_found', 'insecure_context', 'in_use', 'unsupported', 'unknown'];

// Graphite (#57): a dashed ice-teal body guide, a white torso sample frame with teal corners, a thin skeleton.
const COLOR_ACCENT = '#8FD3CA';
const COLOR_TAKING = '#9FD39A';
const COLOR_PROBLEM = '#E2C48F';
const COLOR_FRAME = '#F1F3F4';
const COLOR_LABEL = '#C9D0D4';
const COLOR_JOINT = '#F1F3F4';
/** Thin dark underlay under the guide strokes so they stay visible on bright walls (no glow). */
const COLOR_UNDERLAY = 'rgba(12, 14, 16, 0.32)';
/** Height of the guide outline, in its unit. */
const GUIDE_HEIGHT = 2.64;
const LABEL_FONT = "500 10.5px 'Inter Variable', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const QUALITY_STEPS = 4;
/** An instruction has to last this long before it is shown. */
const SAY_HOLD_MS = 300;
/** A side is scanned: heard from 3 m away, also by somebody who looks the other way. */
const STEP_SOUND_VOLUME = 2;
/** The four sides as small figures: face, nose to the side, back of the head. */
const SIDES: Record<ScanStep, { label: string; paths: string[] }> = {
  front: { label: 'Front', paths: ['M24 5a7 7 0 1 1 0 14 7 7 0 0 1 0-14z', 'M11 46V31a8 8 0 0 1 8-8h10a8 8 0 0 1 8 8v15', 'M21.3 11.2v.6M26.7 11.2v.6M21.5 14.9q2.5 1.9 5 0'] },
  side: { label: 'Side', paths: ['M24 5a7 7 0 1 1-6.3 10l-2.6-.7 1.9-3.2A7 7 0 0 1 24 5z', 'M18 46V30a6.5 6.5 0 0 1 13 0v16', 'M24.5 30v11'] },
  back: { label: 'Back', paths: ['M24 5a7 7 0 1 1 0 14 7 7 0 0 1 0-14z', 'M11 46V31a8 8 0 0 1 8-8h10a8 8 0 0 1 8 8v15', 'M24 28v18'] },
  other_side: { label: 'Side', paths: ['M24 5a7 7 0 1 0 6.3 10l2.6-.7-1.9-3.2A7 7 0 0 0 24 5z', 'M30 46V30a6.5 6.5 0 0 0-13 0v16', 'M23.5 30v11'] },
};

function sideTile(step: ScanStep): { el: HTMLElement; fill: HTMLElement } {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 48 48');
  for (const d of SIDES[step].paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  const fill = h('i');
  return { el: h('div', { class: 'nt-cal__side' }, svg, h('span', { text: SIDES[step].label }), h('b', null, fill)), fill };
}

interface NeontagHook {
  calibration?: () => CalibrationDebugState;
  [key: string]: unknown;
}

function hookHost(): { __neontag?: NeontagHook } {
  return window as unknown as { __neontag?: NeontagHook };
}

class CalibrateController {
  private readonly ctx: AppContext;
  private readonly returnTo: ReturnTo;
  private readonly d = new Disposer();
  private readonly guide = new ScanGuide();
  private readonly viewport = new Viewport();
  /** The player looks at the phone from 3 m away and does not touch it. */
  private readonly screenLock = new ScreenLock();
  private disposed = false;
  /** Saved, or left without saving. */
  private settled = false;
  /** Scanning is held: the page is hidden. */
  private paused = false;

  private root!: HTMLElement;
  private stage!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private g: CanvasRenderingContext2D | null = null;
  private loading!: LoadingOverlay;
  private error!: ErrorOverlay;
  private statusEl!: HTMLElement;
  private hintBaseEl!: HTMLElement;
  private hintTurnEl!: HTMLElement;
  private readonly handheld = isHandheld(readTraits());
  private tiles: { el: HTMLElement; fill: HTMLElement }[] = [];
  private sidesEl!: HTMLElement;
  private finishBtn!: HTMLButtonElement;
  private flashEl!: HTMLElement;
  private frontOnlyEl!: HTMLElement;
  private panel!: HTMLElement;
  private resultEl!: HTMLElement;
  private swatchEl!: HTMLElement;
  private qualityEl!: HTMLElement;
  private meterEl!: HTMLElement;
  private flipBtn!: HTMLButtonElement;
  private saveBtn!: HTMLButtonElement;

  private facing: FacingMode = 'user';
  private cameraState: 'idle' | 'starting' | 'ok' | 'error' = 'idle';
  private cameraCode: CameraErrorCode | null = null;
  private cameraMessage = '';
  private visionState: 'idle' | 'loading' | 'ok' | 'error' = 'idle';
  private visionErrorSubscribed = false;
  private visionMessage = '';
  private visionStage = 'Loading AI';
  private visionFraction: number | null = null;
  private pipeline: VisionPipelineApi | null = null;
  private scanning = false;
  private stopFrames: (() => void) | null = null;
  private result: SignatureResult | null = null;
  /** The last analysed picture of the running scan. */
  private progress: ScanState | null = null;
  private say = new Steady('', SAY_HOLD_MS);
  /** Free height between the instruction and the panel, for the guide outline. */
  private guideTop = 0;
  private guideBottom = 1;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private debugFn: (() => CalibrationDebugState) | null = null;

  constructor(ctx: AppContext, returnTo: ReturnTo) {
    this.ctx = ctx;
    this.returnTo = returnTo;
  }

  mount(parent: HTMLElement): void {
    const exitLabel = 'Cancel';
    this.stage = h('div', { class: 'nt-cal__stage' });
    this.canvas = h('canvas', { class: 'nt-cal__canvas', attrs: { 'aria-hidden': 'true' } });
    this.g = this.canvas.getContext('2d');

    const cancel = h(
      'button',
      { class: 'nt-iconbtn', attrs: { type: 'button', 'aria-label': 'Cancel', 'data-testid': 'cal-cancel' } },
      icon(ICONS.close),
    );
    this.d.on(cancel, 'click', () => this.exit());
    this.flipBtn = h('button', { class: 'nt-btn nt-btn--small nt-cal__flip', attrs: { type: 'button', 'data-testid': 'cal-flip' } });
    this.flipBtn.append(icon(ICONS.swap), h('span', { text: 'Back camera' }));
    this.d.on(this.flipBtn, 'click', () => this.flip());
    const top = h(
      'div',
      { class: 'nt-cal__top' },
      cancel,
      h('div', { class: 'nt-cal__title', text: 'OUTFIT SCAN' }),
      this.flipBtn,
    );

    this.statusEl = h('div', { class: 'nt-cal__say', text: 'Starting camera…', attrs: { 'data-testid': 'cal-status', 'aria-live': 'polite' } });
    this.tiles = SCAN_STEPS.map(sideTile);
    this.sidesEl = h('div', { class: 'nt-cal__sides', attrs: { role: 'progressbar', 'aria-label': 'Scan progress', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, ...this.tiles.map((t) => t.el));
    this.hintBaseEl = h('span', { class: 'nt-cal__hint-base' });
    this.hintTurnEl = h('span', { text: ' Upright fits you better.', hidden: true });
    const hint = h('div', { class: 'nt-cal__hint' }, this.hintBaseEl, this.hintTurnEl);
    this.finishBtn = h('button', { class: 'nt-btn nt-cal__finish', text: 'Finish now', hidden: true, attrs: { type: 'button', 'aria-label': 'Finish now, without the other sides', 'data-testid': 'cal-finish' } });
    this.d.on(this.finishBtn, 'click', () => {
      this.ctx.sfx.play('ui_tap');
      this.finish();
    });
    this.panel = h('div', { class: 'nt-cal__panel nt-panel', attrs: { 'data-testid': 'cal-panel' } }, this.sidesEl, hint, this.finishBtn);
    this.flashEl = h('div', { class: 'nt-cal__flash', attrs: { 'aria-hidden': 'true' } });

    this.swatchEl = h('div', { class: 'nt-cal__swatch', attrs: { 'data-testid': 'cal-swatch' } });
    this.qualityEl = h('div', { class: 'nt-cal__quality', attrs: { 'data-testid': 'cal-quality' } });
    this.meterEl = h('div', { class: 'nt-cal__meter', attrs: { role: 'img', 'aria-label': 'Scan quality' } });
    for (let i = 0; i < QUALITY_STEPS; i++) this.meterEl.append(h('i'));
    this.frontOnlyEl = h('div', { class: 'nt-cal__hint', text: 'Not all sides are scanned. All four work better.', attrs: { 'data-testid': 'cal-part' } });
    this.saveBtn = h('button', { class: 'nt-btn nt-btn--primary', text: 'Save', attrs: { type: 'button', 'data-testid': 'cal-save' } });
    const rescan = h('button', { class: 'nt-btn nt-btn--ghost', text: 'Rescan', attrs: { type: 'button', 'data-testid': 'cal-retry' } });
    this.d.on(this.saveBtn, 'click', () => this.save());
    this.d.on(rescan, 'click', () => this.rescan());
    this.resultEl = h(
      'div',
      { class: 'nt-cal__result nt-panel', hidden: true, attrs: { 'data-testid': 'cal-result' } },
      h(
        'div',
        { class: 'nt-cal__result-row' },
        this.swatchEl,
        h('div', { class: 'nt-cal__result-texts' }, h('div', { class: 'nt-cal__result-title', text: 'YOUR OUTFIT' }), this.qualityEl, this.meterEl),
      ),
      this.frontOnlyEl,
      h('div', { class: 'nt-card__actions' }, this.saveBtn, rescan),
    );

    this.loading = new LoadingOverlay('Starting outfit scan', exitLabel, () => this.exit());
    this.error = new ErrorOverlay();
    this.root = h(
      'div',
      { class: 'nt-cal', attrs: { 'data-testid': 'calibrate-screen' } },
      this.stage,
      this.canvas,
      this.flashEl,
      top,
      this.statusEl,
      this.panel,
      this.resultEl,
      this.loading.el,
      this.error.el,
    );
    parent.append(this.root);

    // Camera.start() swaps in a fresh element in its place for each new stream (ADR-0030): read ctx.camera.video
    // again wherever it is used.
    const video = this.ctx.camera.video;
    video.classList.add('nt-cal__video');
    this.stage.append(video);

    this.d.on(window, 'resize', () => this.measure());
    this.d.on(window, 'orientationchange', () => this.measure());
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.measure());
      ro.observe(this.root);
      this.d.add(() => ro.disconnect());
    }
    this.d.on(document, 'visibilitychange', () => {
      if (document.hidden) this.pause();
      else this.resume();
    });
    this.d.on(this.root, 'contextmenu', (e) => e.preventDefault());
    this.d.on(this.root, 'pointerdown', () => {
      this.ctx.sfx.unlock().catch(() => undefined);
    }, { capture: true });
    this.installDebug();
    this.measure();
    this.updateHint();
    this.screenLock.request();
    void this.startCamera();
    void this.startVision();
  }

  unmount(): void {
    if (this.disposed) return;
    this.keepForMatch();
    this.disposed = true;
    this.screenLock.release();
    this.stopScan();
    this.d.dispose();
    this.pipeline?.stop();
    this.ctx.camera.stop();
    this.removeDebug();
    const video = this.ctx.camera.video;
    video.classList.remove('nt-cal__video');
    video.style.transform = '';
    video.remove();
    this.loading.dispose();
    this.error.dispose();
    this.root.remove();
  }

  /** The host has started the match, which takes this screen away. */
  private keepForMatch(): void {
    const { store, conn } = this.ctx;
    const phase = store.room?.phase;
    if (this.settled || (phase !== 'countdown' && phase !== 'playing')) return;
    const hasScan = !!store.me()?.signature;
    const res = this.guide.unsaved(hasScan);
    const saved = !!res && [saveSignature(res), conn.send(signatureMessage(res))].includes(true);
    const text = scanTakenText(saved, hasScan, this.guide.state);
    if (text) this.ctx.toast(text, saved ? 'success' : 'info');
  }

  // -------------------------------------------------------------------------------------------------------
  // Start-up
  // -------------------------------------------------------------------------------------------------------

  private async startCamera(): Promise<void> {
    if (this.disposed) return;
    this.cameraState = 'starting';
    this.cameraCode = null;
    this.stopScan();
    this.updateOverlays();
    try {
      await this.ctx.camera.start(this.facing);
      if (this.disposed) return;
      this.cameraState = 'ok';
      // Mirror the selfie preview (the viewport below uses the same flag for the skeleton).
      this.ctx.camera.video.style.transform = this.ctx.camera.facing === 'user' ? 'scaleX(-1)' : '';
    } catch (err) {
      if (this.disposed) return;
      this.cameraState = 'error';
      const code = (err as { code?: unknown } | null)?.code;
      this.cameraCode = CAMERA_CODES.includes(code as CameraErrorCode) ? (code as CameraErrorCode) : 'unknown';
      this.cameraMessage = err instanceof Error ? err.message : String(err);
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
      // Detection that stops for good later (repeated crashes / hangs) shows the error overlay with Retry.
      if (!this.visionErrorSubscribed) {
        this.visionErrorSubscribed = true;
        this.d.add(
          pipeline.onError((e) => {
            if (this.disposed) return;
            this.visionState = 'error';
            this.visionMessage = e.message;
            this.stopScan();
            this.updateOverlays();
          }),
        );
      }
    } catch (err) {
      if (this.disposed) return;
      this.visionState = 'error';
      this.visionMessage = err instanceof Error ? err.message : String(err);
    }
    this.maybeRun();
  }

  /** Starts the pipeline + scan once both the camera and the pose model are ready. */
  private maybeRun(): void {
    if (this.disposed) return;
    this.updateOverlays();
    if (this.paused || this.cameraState !== 'ok' || this.visionState !== 'ok' || !this.pipeline) return;
    if (this.result) return; // Showing a finished scan: nothing to analyse.
    this.pipeline.setCrop(FULL_FRAME);
    this.pipeline.start(this.ctx.camera.video);
    this.startScan();
  }

  /** Goes on with the scan after a pause; flip and Rescan start it again. */
  private startScan(): void {
    if (!this.pipeline || this.stopFrames) return;
    if (!this.progress) this.showState(this.guide.state, true);
    this.stopFrames = this.pipeline.onFrame((frame) => this.onFrame(frame));
  }

  private stopScan(): void {
    this.stopFrames?.();
    this.stopFrames = null;
  }

  private resetScan(): void {
    this.stopScan();
    this.guide.reset();
    this.progress = null;
    this.say = new Steady('', SAY_HOLD_MS);
    this.showState(this.guide.state, true);
  }

  private updateOverlays(): void {
    if (this.disposed) return;
    if (this.cameraState === 'error') {
      this.loading.hide();
      const code = this.cameraCode ?? 'unknown';
      if (this.error.kind !== `camera:${code}`) {
        const help = cameraHelp(code, detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0), this.cameraMessage);
        this.error.show({
          kind: `camera:${code}`,
          title: help.title,
          lines: help.lines,
          retryLabel: 'Retry',
          onRetry: () => void this.startCamera(),
          exitLabel: 'Cancel',
          onExit: () => this.exit(),
        });
      }
      return;
    }
    if (this.visionState === 'error') {
      this.loading.hide();
      if (this.error.kind !== 'vision') {
        this.error.show({
          kind: 'vision',
          title: 'Outfit scan could not start',
          lines: [this.visionMessage || 'The pose detector failed to load.', 'Check your connection and tap Retry.'],
          retryLabel: 'Retry',
          onRetry: () => void this.startVision(),
          exitLabel: 'Cancel',
          onExit: () => this.exit(),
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

  // -------------------------------------------------------------------------------------------------------
  // Scan progress + result
  // -------------------------------------------------------------------------------------------------------

  private onFrame(frame: DetectionFrame): void {
    if (this.disposed || !this.stopFrames) return;
    const before = this.guide.state.sides;
    const state = this.guide.add(frame);
    this.progress = state;
    const next = state.sides > before;
    this.showState(state, state.sides !== before);
    if (state.done) {
      this.finish();
      return;
    }
    if (next) {
      this.ctx.sfx.play('ui_join', { volume: STEP_SOUND_VOLUME });
      this.flash();
    }
    this.draw();
  }

  /** A short frame around the picture: this side is done. */
  private flash(): void {
    this.flashEl.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 900, easing: 'ease-in' });
  }

  private showState(state: ScanState, atOnce: boolean): void {
    setText(this.statusEl, this.say.offer(scanInstruction(state), performance.now(), atOnce));
    const { perStep } = DEFAULT_SCAN_OPTIONS;
    this.tiles.forEach(({ el, fill }, i) => {
      toggleClass(el, 'is-done', i < state.sides);
      toggleClass(el, 'is-now', i === state.sides);
      const scale = `scaleX(${Math.min(1, state.taken[i] / perStep).toFixed(2)})`;
      if (fill.style.transform !== scale) fill.style.transform = scale;
    });
    this.sidesEl.setAttribute('aria-valuenow', String(Math.round(state.fraction * 100)));
    toggleClass(this.statusEl, 'is-problem', state.problem !== null && state.problem !== 'hold_still');
    if (this.finishBtn.hidden === state.canFinish) {
      setHidden(this.finishBtn, !state.canFinish);
      this.updateHint();
      this.placeGuide();
    }
  }

  /** All sides are done, or the player does not want to turn any further. */
  private finish(): void {
    if (this.disposed || this.result) return;
    const res = this.guide.result();
    if (!res) {
      // Pictures without any colour (should not happen): start again.
      this.resetScan();
      this.maybeRun();
      return;
    }
    this.stopScan();
    this.showResult(res);
  }

  private showResult(res: SignatureResult): void {
    this.result = res;
    this.pipeline?.stop(); // Nothing left to analyse; saves battery while the player decides.
    this.swatchEl.style.background = swatchBackground(res.swatch, res.outfit);
    const q = qualityHint(res);
    setText(this.qualityEl, q.text);
    toggleClass(this.qualityEl, 'is-good', q.good);
    toggleClass(this.qualityEl, 'is-bad', !q.good);
    const bars = qualityBars(res.quality);
    toggleClass(this.meterEl, 'is-bad', !q.good);
    this.meterEl.setAttribute('aria-label', `Scan quality ${bars} of ${QUALITY_STEPS}`);
    Array.from(this.meterEl.children).forEach((el, i) => toggleClass(el, 'is-on', i < bars));
    setHidden(this.frontOnlyEl, this.guide.state.complete);
    setHidden(this.statusEl, true);
    setHidden(this.panel, true);
    setHidden(this.resultEl, false);
    this.saveBtn.disabled = false;
    this.ctx.sfx.play('scan_done', { volume: STEP_SOUND_VOLUME });
    this.ctx.haptics.pulse('tap');
    this.draw();
  }

  private save(): void {
    const res = this.result;
    if (!res || this.disposed) return;
    this.ctx.sfx.play('ui_tap');
    // Local copy: survives reloads, and is sent when joining another room or when the connection is back (main.ts).
    const kept = saveSignature(res);
    if (this.ctx.store.room) {
      const sent = this.ctx.conn.send(signatureMessage(res));
      if (!sent && !kept) {
        this.ctx.toast('Not connected. Tap Save again once reconnected.', 'error');
        return;
      }
      if (!sent) {
        this.ctx.toast('Outfit saved. It is sent when the connection is back.');
        this.exit();
        return;
      }
    }
    this.ctx.toast('Outfit saved', 'success');
    this.exit();
  }

  private rescan(): void {
    if (this.disposed) return;
    this.ctx.sfx.play('ui_tap');
    this.result = null;
    setHidden(this.resultEl, true);
    setHidden(this.panel, false);
    setHidden(this.statusEl, false);
    this.resetScan();
    this.placeGuide();
    this.maybeRun();
  }

  private flip(): void {
    if (this.disposed) return;
    this.ctx.sfx.play('ui_tap');
    this.facing = this.facing === 'user' ? 'environment' : 'user';
    // Another camera sees other colours: one scan is made with one of them.
    this.result = null;
    setHidden(this.resultEl, true);
    setHidden(this.panel, false);
    setHidden(this.statusEl, false);
    this.resetScan();
    this.updateHint();
    this.placeGuide();
    this.draw();
    void this.startCamera();
  }

  /** System back button / gesture: same as the screen's own back button. */
  back(): void {
    this.exit();
  }

  private exit(): void {
    if (this.disposed) return;
    this.settled = true;
    // The next screen is landscape-only: from a tap, Android may enter fullscreen and lock it (ADR-0033 / ADR-0038).
    void this.ctx.orientation.requestLandscape();
    this.ctx.navigate(this.returnTo === 'lobby' ? { name: 'lobby' } : { name: 'home' });
  }

  /** The smallest phones sideways, as in game.css: no room for long hints. */
  private isSmall(): boolean {
    return this.width > this.height && this.height <= 500 && this.width <= 720;
  }

  private updateHint(): void {
    const selfie = this.facing === 'user';
    const turning = this.guide.state.canFinish;
    setText(
      this.hintBaseEl,
      turning
        ? this.ctx.sfx.muted
          ? 'The frame lights up when to turn again.'
          : 'A sound tells you when to turn again.'
        : selfie
          ? this.isSmall()
            ? 'Put the phone 2–3 m away.'
            : 'Prop the phone up 2–3 m away, so that you are in view down to the knees.'
          : this.isSmall()
            ? 'A friend points the camera at you from 2–3 m.'
            : 'Let a friend point this camera at you from 2–3 m away, down to the knees.',
    );
    // Upright fits a standing person best; sideways works too (ADR-0038). Not for desktop windows.
    setHidden(this.hintTurnEl, turning || this.isSmall() || !(this.handheld && this.width > this.height));
    const label = this.flipBtn.querySelector('span');
    if (label) label.textContent = selfie ? 'Back camera' : 'Selfie camera';
    this.flipBtn.setAttribute('aria-label', selfie ? 'Use the back camera (a friend scans you)' : 'Use the selfie camera');
  }

  // -------------------------------------------------------------------------------------------------------
  // Visibility
  // -------------------------------------------------------------------------------------------------------

  private pause(): void {
    if (this.paused || this.disposed) return;
    this.paused = true;
    this.stopScan();
    this.pipeline?.stop();
  }

  private resume(): void {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    this.screenLock.request();
    // iOS ends the camera track while the page is hidden: restart it.
    if (this.cameraState === 'ok' && !this.ctx.camera.active) void this.startCamera();
    else this.maybeRun();
  }

  // -------------------------------------------------------------------------------------------------------
  // Drawing (guide outline + live skeleton; redrawn per detection frame, not per display frame)
  // -------------------------------------------------------------------------------------------------------

  private measure(): void {
    if (this.disposed) return;
    const r = this.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width || window.innerWidth));
    const hh = Math.max(1, Math.round(r.height || window.innerHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.width && hh === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = hh;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(hh * dpr);
    this.root.dataset.orient = w > hh ? 'landscape' : 'portrait';
    this.updateHint();
    this.placeGuide();
    this.draw();
  }

  /** Upright the outline stands between the instruction and the panel; sideways they are beside it. */
  private placeGuide(): void {
    const upright = this.width <= this.height;
    const say = this.statusEl.getBoundingClientRect();
    const panel = this.panel.getBoundingClientRect();
    this.guideTop = upright && say.height > 0 ? say.bottom + 12 : this.height * 0.15;
    this.guideBottom = upright && panel.height > 0 ? panel.top - 12 : this.height * 0.96;
  }

  private draw(): void {
    const g = this.g;
    if (!g || this.disposed) return;
    const W = this.width;
    const H = this.height;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const p = this.progress;
    const pose = p?.pose ?? null;
    const cam = this.ctx.camera;
    if (!pose || cam.videoWidth <= 0 || this.result) {
      if (!this.result && this.cameraState === 'ok') this.drawGuide(g, W, H, p?.problem ? COLOR_PROBLEM : COLOR_ACCENT);
      return;
    }
    this.viewport.configure({
      screenW: W,
      screenH: H,
      videoW: cam.videoWidth,
      videoH: cam.videoHeight,
      zoom: 1,
      mirror: cam.facing === 'user',
    });
    const color = p?.problem ? COLOR_PROBLEM : p?.turned ? COLOR_TAKING : COLOR_ACCENT;
    const lms = pose.landmarks;
    const pts = lms.map((l: Landmark) => this.viewport.toScreen(l));
    const ok = (i: number): boolean => (lms[i]?.v ?? 0) >= MIN_V;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // One thin, calm stroke (no glow pass).
    g.strokeStyle = color;
    g.globalAlpha = 0.85;
    g.lineWidth = 2;
    g.beginPath();
    for (const [a, b] of BONES) {
      if (!ok(a) || !ok(b)) continue;
      g.moveTo(pts[a].x, pts[a].y);
      g.lineTo(pts[b].x, pts[b].y);
    }
    g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = COLOR_JOINT;
    for (const i of JOINTS) {
      if (!ok(i)) continue;
      g.beginPath();
      g.arc(pts[i].x, pts[i].y, 2.5, 0, Math.PI * 2);
      g.fill();
    }
    // The torso sample frame between the shoulders and hips (where the outfit colour is read).
    const ls = LM.LEFT_SHOULDER;
    const rs = LM.RIGHT_SHOULDER;
    const lh = LM.LEFT_HIP;
    const rh = LM.RIGHT_HIP;
    if (ok(ls) && ok(rs) && ok(lh) && ok(rh)) {
      const x0 = Math.min(pts[ls].x, pts[rs].x, pts[lh].x, pts[rh].x);
      const x1 = Math.max(pts[ls].x, pts[rs].x, pts[lh].x, pts[rh].x);
      const y0 = Math.min(pts[ls].y, pts[rs].y);
      const y1 = Math.max(pts[lh].y, pts[rh].y);
      const w = (x1 - x0) * 0.6;
      const hh = (y1 - y0) * 0.55;
      if (w > 12 && hh > 12) this.drawSampleFrame(g, (x0 + x1) / 2 - w / 2, y0 + (y1 - y0) * 0.22, w, hh, false);
    }
    // Head ring around the ears (or nose) so the whole figure reads as a person.
    const le = LM.LEFT_EAR;
    const re = LM.RIGHT_EAR;
    if (ok(le) && ok(re)) {
      const cx = (pts[le].x + pts[re].x) / 2;
      const cy = (pts[le].y + pts[re].y) / 2;
      const r = Math.max(8, Math.hypot(pts[le].x - pts[re].x, pts[le].y - pts[re].y) * 0.75);
      g.strokeStyle = color;
      g.globalAlpha = 0.85;
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  /** White rounded sample frame with teal corner brackets (+ an optional "SAMPLE" caption under it). */
  private drawSampleFrame(g: CanvasRenderingContext2D, x: number, y: number, w: number, hh: number, label: boolean): void {
    const r = Math.min(6, w / 4, hh / 4);
    const arm = Math.min(14, w / 3, hh / 3);
    g.save();
    g.setLineDash([]);
    g.beginPath();
    g.roundRect(x, y, w, hh, r);
    g.strokeStyle = COLOR_UNDERLAY;
    g.lineWidth = 3;
    g.stroke();
    g.globalAlpha = 0.9;
    g.strokeStyle = COLOR_FRAME;
    g.lineWidth = 1.2;
    g.stroke();
    g.globalAlpha = 1;
    g.strokeStyle = COLOR_ACCENT;
    g.lineWidth = 2;
    g.lineCap = 'round';
    g.beginPath();
    // Top-left, top-right, bottom-right, bottom-left corner brackets.
    g.moveTo(x, y + arm);
    g.arcTo(x, y, x + arm, y, r);
    g.lineTo(x + arm, y);
    g.moveTo(x + w - arm, y);
    g.arcTo(x + w, y, x + w, y + arm, r);
    g.lineTo(x + w, y + arm);
    g.moveTo(x + w, y + hh - arm);
    g.arcTo(x + w, y + hh, x + w - arm, y + hh, r);
    g.lineTo(x + w - arm, y + hh);
    g.moveTo(x + arm, y + hh);
    g.arcTo(x, y + hh, x, y + hh - arm, r);
    g.lineTo(x, y + hh - arm);
    g.stroke();
    if (label) {
      g.font = LABEL_FONT;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      const spaced = g as CanvasRenderingContext2D & { letterSpacing?: string };
      if ('letterSpacing' in spaced) spaced.letterSpacing = '1.4px';
      g.lineWidth = 3;
      g.lineJoin = 'round';
      g.strokeStyle = COLOR_UNDERLAY;
      g.strokeText('SAMPLE', x + w / 2, y + hh + 8);
      g.fillStyle = COLOR_LABEL;
      g.fillText('SAMPLE', x + w / 2, y + hh + 8);
    }
    g.restore();
  }

  /**
   * Dashed person outline showing where to stand (sized like a player ~2.5 m away), with the torso sample frame.
   * Redrawn only on resize / status changes, never per display frame.
   */
  private drawGuide(g: CanvasRenderingContext2D, W: number, H: number, color: string): void {
    const top = this.guideTop;
    const unit = Math.min(W * 0.55, H * 0.32, (this.guideBottom - top) / GUIDE_HEIGHT);
    if (unit < 40) return;
    const cx = W / 2;
    const headR = unit * 0.16;
    const shoulderY = top + headR * 2 + unit * 0.12;
    const halfShoulder = unit * 0.36;
    const hipY = shoulderY + unit * 0.95;
    const halfHip = unit * 0.26;
    const footY = Math.min(this.guideBottom, hipY + unit * 1.25);
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.setLineDash([6, 7]);
    g.beginPath();
    g.arc(cx, top + headR, headR, 0, Math.PI * 2);
    g.moveTo(cx - halfShoulder, shoulderY);
    g.lineTo(cx + halfShoulder, shoulderY);
    g.lineTo(cx + halfHip, hipY);
    g.lineTo(cx - halfHip, hipY);
    g.closePath();
    g.moveTo(cx - halfHip * 0.8, hipY);
    g.lineTo(cx - halfHip * 0.9, footY);
    g.moveTo(cx + halfHip * 0.8, hipY);
    g.lineTo(cx + halfHip * 0.9, footY);
    g.moveTo(cx - halfShoulder, shoulderY);
    g.lineTo(cx - halfShoulder - unit * 0.08, hipY);
    g.moveTo(cx + halfShoulder, shoulderY);
    g.lineTo(cx + halfShoulder + unit * 0.08, hipY);
    g.strokeStyle = COLOR_UNDERLAY;
    g.lineWidth = 3;
    g.stroke();
    g.globalAlpha = 0.85;
    g.strokeStyle = color;
    g.lineWidth = 1.4;
    g.stroke();
    g.restore();
    // Sample frame on the guide's chest.
    const fw = halfShoulder * 1.1;
    const fh = (hipY - shoulderY) * 0.5;
    this.drawSampleFrame(g, cx - fw / 2, shoulderY + (hipY - shoulderY) * 0.18, fw, fh, true);
  }

  // -------------------------------------------------------------------------------------------------------
  // Debug hook
  // -------------------------------------------------------------------------------------------------------

  private installDebug(): void {
    const fn = (): CalibrationDebugState => ({
      status:
        this.cameraState === 'error' || this.visionState === 'error'
          ? 'error'
          : this.result
            ? 'done'
            : this.progress
              ? (this.progress.problem ?? 'scanning')
              : 'starting',
      step: this.guide.state.step,
      taken: this.guide.state.taken,
      canFinish: this.guide.state.canFinish,
      fraction: this.result ? 1 : (this.progress?.fraction ?? 0),
      facing: this.facing,
      done: !!this.result,
      swatch: this.result ? this.result.swatch : null,
      quality: this.result ? Math.round(this.result.quality * 1000) / 1000 : null,
      samples: this.guide.state.taken.reduce((a, b) => a + b, 0),
      signatureLength: this.result ? this.result.signature.length : 0,
      outfit: !!this.result?.outfit,
      error: this.error.kind,
      paused: this.paused,
    });
    this.debugFn = fn;
    const host = hookHost();
    host.__neontag = { ...(host.__neontag ?? {}), calibration: fn };
  }

  private removeDebug(): void {
    const host = hookHost();
    if (host.__neontag && host.__neontag.calibration === this.debugFn) {
      const rest = { ...host.__neontag };
      delete rest.calibration;
      host.__neontag = rest;
    }
    this.debugFn = null;
  }
}

export function createCalibrateScreen(ctx: AppContext, returnTo: ReturnTo): Screen {
  let controller: CalibrateController | null = null;
  return {
    mount(root: HTMLElement): void {
      controller?.unmount();
      controller = new CalibrateController(ctx, returnTo);
      controller.mount(root);
    },
    unmount(): void {
      controller?.unmount();
      controller = null;
    },
    onBack(): void {
      controller?.back();
    },
  };
}
