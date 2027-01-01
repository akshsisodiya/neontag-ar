// Outfit scan screen (SPEC §1.3, §7.4): selfie camera by default (toggle: back camera so a friend can scan
// you), mirrored live preview with a guide outline and the detected skeleton, status prompt per
// CalibrationStatus, progress ring, then the result swatch + quality hint with Save / Rescan.
// Save stores the signature locally (signatureStore) and uploads it with a `signature` message when in a room.
//
// The shared vision pipeline is started on the camera video while scanning and stopped (never disposed) on
// unmount; the camera is released on unmount.

import { Calibration } from '../../ar/Calibration';
import { Viewport } from '../../ar/Viewport';
import { Disposer, h, setHidden, setText, toggleClass } from '../../game/dom';
import { icon, ICONS } from '../../game/Hud';
import { calibrationColor, calibrationPrompt, cameraHelp, detectPlatform, qualityBars, qualityHint } from '../../game/hudFormat';
import { ErrorOverlay, LoadingOverlay } from '../../game/overlays';
import { saveSignature } from '../../game/signatureStore';
import { FULL_FRAME, LM } from '../../types';
import { isHandheld, readTraits } from '../orientation';
import type {
  AppContext,
  CalibrationProgress,
  CalibrationStatus,
  CameraErrorCode,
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
  status: CalibrationStatus | 'starting' | 'error';
  fraction: number;
  facing: FacingMode;
  done: boolean;
  swatch: string | null;
  quality: number | null;
  samples: number;
  signatureLength: number;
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
const RING_R = 44;
const RING_C = 2 * Math.PI * RING_R;
const CAMERA_CODES: readonly CameraErrorCode[] = ['denied', 'not_found', 'insecure_context', 'in_use', 'unsupported', 'unknown'];

// Graphite (#57): a dashed ice-teal body guide, a white torso sample frame with teal corners, a thin skeleton.
const COLOR_ACCENT = '#8FD3CA';
const COLOR_FRAME = '#F1F3F4';
const COLOR_LABEL = '#C9D0D4';
const COLOR_JOINT = '#F1F3F4';
/** Thin dark underlay under the guide strokes so they stay visible on bright walls (no glow). */
const COLOR_UNDERLAY = 'rgba(12, 14, 16, 0.32)';
const LABEL_FONT = "500 10.5px 'Inter Variable', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const QUALITY_STEPS = 4;
const statusColor = calibrationColor;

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
  private readonly cal = new Calibration();
  private readonly viewport = new Viewport();
  private disposed = false;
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
  private ringFill!: SVGCircleElement;
  private ringText!: HTMLElement;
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
  private scanGen = 0;
  private result: SignatureResult | null = null;
  private progress: CalibrationProgress | null = null;
  private lastStatus: CalibrationStatus | null = null;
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

    // Progress ring: an SVG circle whose dash offset shows the capture fraction.
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('class', 'nt-ring');
    svg.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(svgNs, 'circle');
    track.setAttribute('class', 'nt-ring__track');
    this.ringFill = document.createElementNS(svgNs, 'circle');
    this.ringFill.setAttribute('class', 'nt-ring__fill');
    for (const c of [track, this.ringFill]) {
      c.setAttribute('cx', '50');
      c.setAttribute('cy', '50');
      c.setAttribute('r', String(RING_R));
    }
    this.ringFill.setAttribute('stroke-dasharray', RING_C.toFixed(2));
    this.ringFill.setAttribute('stroke-dashoffset', RING_C.toFixed(2));
    svg.append(track, this.ringFill);
    this.ringText = h('div', { class: 'nt-ring__text', text: '0%' });
    const ring = h('div', { class: 'nt-ring__wrap', attrs: { role: 'progressbar', 'aria-label': 'Scan progress' } }, svg, this.ringText);

    this.statusEl = h('div', { class: 'nt-cal__status', text: 'Starting camera…', attrs: { 'data-testid': 'cal-status', 'aria-live': 'polite' } });
    this.hintBaseEl = h('span', { class: 'nt-cal__hint-base' });
    this.hintTurnEl = h('span', { text: ' Upright fits you better.', hidden: true });
    const hint = h('div', { class: 'nt-cal__hint' }, this.hintBaseEl, this.hintTurnEl);
    this.panel = h(
      'div',
      { class: 'nt-cal__panel nt-panel', attrs: { 'data-testid': 'cal-panel' } },
      ring,
      h('div', { class: 'nt-cal__texts' }, this.statusEl, hint),
    );

    this.swatchEl = h('div', { class: 'nt-cal__swatch', attrs: { 'data-testid': 'cal-swatch' } });
    this.qualityEl = h('div', { class: 'nt-cal__quality', attrs: { 'data-testid': 'cal-quality' } });
    this.meterEl = h('div', { class: 'nt-cal__meter', attrs: { role: 'img', 'aria-label': 'Scan quality' } });
    for (let i = 0; i < QUALITY_STEPS; i++) this.meterEl.append(h('i'));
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
        h('div', { class: 'nt-cal__result-texts' }, h('div', { class: 'nt-cal__result-title', text: 'YOUR OUTFIT COLOUR' }), this.qualityEl, this.meterEl),
      ),
      h('div', { class: 'nt-card__actions' }, this.saveBtn, rescan),
    );

    this.loading = new LoadingOverlay('Starting outfit scan', exitLabel, () => this.exit());
    this.error = new ErrorOverlay();
    this.root = h(
      'div',
      { class: 'nt-cal', attrs: { 'data-testid': 'calibrate-screen' } },
      this.stage,
      this.canvas,
      top,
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

    this.d.add(this.cal.onProgress((p) => this.onProgress(p)));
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
    void this.startCamera();
    void this.startVision();
  }

  unmount(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scanGen++;
    this.cal.stop();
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

  private startScan(): void {
    const pipeline = this.pipeline;
    if (!pipeline || this.scanning) return;
    this.scanning = true;
    const gen = ++this.scanGen;
    this.progress = null;
    this.lastStatus = null;
    this.setStatus('no_person', 0);
    this.cal.start(pipeline);
    this.cal.result().then(
      (res) => {
        if (gen === this.scanGen && !this.disposed) this.showResult(res);
      },
      (err: unknown) => {
        // AbortError = we stopped the scan ourselves (flip, pause, unmount).
        if (!(err instanceof Error && err.name === 'AbortError')) console.error('[calibrate] scan failed', err);
      },
    );
  }

  private stopScan(): void {
    if (!this.scanning) return;
    this.scanning = false;
    this.scanGen++;
    this.cal.stop();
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

  private onProgress(p: CalibrationProgress): void {
    if (this.disposed || !this.scanning) return;
    this.progress = p;
    this.setStatus(p.status, p.fraction);
    this.draw();
  }

  private setStatus(status: CalibrationStatus, fraction: number): void {
    const f = Math.max(0, Math.min(1, fraction));
    this.ringFill.setAttribute('stroke-dashoffset', (RING_C * (1 - f)).toFixed(2));
    setText(this.ringText, `${Math.round(f * 100)}%`);
    if (status === this.lastStatus) return;
    this.lastStatus = status;
    setText(this.statusEl, calibrationPrompt(status));
    this.panel.dataset.status = status;
    this.root.style.setProperty('--cal-color', statusColor(status));
  }

  private showResult(res: SignatureResult): void {
    this.scanning = false;
    this.result = res;
    this.setStatus('done', 1);
    this.pipeline?.stop(); // Nothing left to analyse; saves battery while the player decides.
    this.swatchEl.style.background = res.swatch;
    const q = qualityHint(res.quality);
    setText(this.qualityEl, q.text);
    toggleClass(this.qualityEl, 'is-good', q.good);
    toggleClass(this.qualityEl, 'is-bad', !q.good);
    const bars = qualityBars(res.quality);
    toggleClass(this.meterEl, 'is-bad', !q.good);
    this.meterEl.setAttribute('aria-label', `Scan quality ${bars} of ${QUALITY_STEPS}`);
    Array.from(this.meterEl.children).forEach((el, i) => toggleClass(el, 'is-on', i < bars));
    setHidden(this.panel, true);
    setHidden(this.resultEl, false);
    this.saveBtn.disabled = false;
    this.ctx.sfx.play('scan_done');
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
      const sent = this.ctx.conn.send({ t: 'signature', signature: res.signature, swatch: res.swatch });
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
    this.maybeRun();
  }

  private flip(): void {
    if (this.disposed) return;
    this.ctx.sfx.play('ui_tap');
    this.facing = this.facing === 'user' ? 'environment' : 'user';
    this.updateHint();
    this.progress = null;
    this.draw();
    void this.startCamera();
  }

  /** System back button / gesture: same as the screen's own back button. */
  back(): void {
    this.exit();
  }

  private exit(): void {
    if (this.disposed) return;
    // The next screen is landscape-only: from a tap, Android may enter fullscreen and lock it (ADR-0033 / ADR-0038).
    void this.ctx.orientation.requestLandscape();
    this.ctx.navigate(this.returnTo === 'lobby' ? { name: 'lobby' } : { name: 'home' });
  }

  private updateHint(): void {
    const selfie = this.facing === 'user';
    setText(
      this.hintBaseEl,
      selfie
        ? 'Prop the phone up 2–3 m away so your top and trousers are in view.'
        : 'Let a friend point this camera at you from 2–3 m away.',
    );
    // Upright fits a standing person best; sideways works too (ADR-0038). Not for desktop windows.
    setHidden(this.hintTurnEl, !(this.handheld && this.width > this.height));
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
    this.draw();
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
      if (!this.result && this.cameraState === 'ok') this.drawGuide(g, W, H, p ? statusColor(p.status) : COLOR_ACCENT);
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
    const color = statusColor(p ? p.status : 'no_person');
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
    const unit = Math.min(W * 0.55, H * 0.32);
    const cx = W / 2;
    const top = H * 0.16;
    const headR = unit * 0.16;
    const shoulderY = top + headR * 2 + unit * 0.12;
    const halfShoulder = unit * 0.36;
    const hipY = shoulderY + unit * 0.95;
    const halfHip = unit * 0.26;
    const footY = Math.min(H * 0.86, hipY + unit * 1.25);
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
            : (this.progress?.status ?? 'starting'),
      fraction: this.result ? 1 : (this.progress?.fraction ?? 0),
      facing: this.facing,
      done: !!this.result,
      swatch: this.result ? this.result.swatch : null,
      quality: this.result ? Math.round(this.result.quality * 1000) / 1000 : null,
      samples: this.result ? this.result.samples : 0,
      signatureLength: this.result ? this.result.signature.length : 0,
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
