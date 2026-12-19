// Vision dev harness (dev only, not shipped): camera → VisionPipeline → Tracker → IdentityResolver →
// Viewport/BodyModel, drawn on a canvas overlay. Also the Playwright test surface (window.__vision).
//
// URL params: facing=user|environment, model=lite|full, zoom=1..3, crop=1 (analyse only the zoomed region),
// delegate=auto|gpu|cpu, thread=auto|worker|main, raw=1 (also draw the unsmoothed detections).

import { PLAYER_COLORS } from '../../shared/constants';
import { buildBody, hitTestBody } from '../src/ar/BodyModel';
import { Camera, CameraError } from '../src/ar/Camera';
import { descriptorDistance, descriptorSwatch } from '../src/ar/descriptor';
import { IdentityResolver } from '../src/ar/IdentityResolver';
import { Tracker } from '../src/ar/Tracker';
import { Viewport } from '../src/ar/Viewport';
import { VisionPipeline, type DelegatePreference, type VisionThread } from '../src/ar/VisionPipeline';
import type {
  BodyHit,
  BodyShapes,
  CropRect,
  DetectionFrame,
  FacingMode,
  IdentityCandidate,
  Landmark,
  ModelVariant,
  Track,
  VisionInitResult,
  VisionStats,
} from '../src/types';
import { FULL_FRAME, LM } from '../src/types';

// ---------------------------------------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
const initialFacing: FacingMode = params.get('facing') === 'user' ? 'user' : 'environment';
const model: ModelVariant = params.get('model') === 'full' ? 'full' : 'lite';
const cropEnabled = params.get('crop') === '1';
const showRaw = params.get('raw') === '1';
const delegateParam = (params.get('delegate') ?? 'auto').toUpperCase();
const delegate: DelegatePreference = delegateParam === 'GPU' || delegateParam === 'CPU' ? delegateParam : 'auto';
const threadParam = params.get('thread');
const thread: VisionThread = threadParam === 'worker' || threadParam === 'main' ? threadParam : 'auto';
const ZOOM_STEPS = [1, 2, 3];
let zoom = Math.min(3, Math.max(1, Number(params.get('zoom')) || 1));

/** Aim-assist tolerance used for the centre hit test (blaster: 3 % of the short screen side). */
const AIM_TOLERANCE = 0.03;
const RELIABLE_V = 0.3;

/** BlazePose skeleton (33 landmarks). */
const CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
];

// ---------------------------------------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------------------------------------

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} missing`);
  return node as T;
}

const stage = el<HTMLDivElement>('stage');
const canvas = el<HTMLCanvasElement>('overlay');
const hud = el<HTMLPreElement>('hud');
const statusEl = el<HTMLDivElement>('status');
const startBtn = el<HTMLButtonElement>('start');
const zoomBtn = el<HTMLButtonElement>('zoom');
const ctx2d = canvas.getContext('2d');
if (!ctx2d) throw new Error('2D canvas unavailable');
const ctx: CanvasRenderingContext2D = ctx2d;

function setStatus(text: string, isError = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

// ---------------------------------------------------------------------------------------------------------
// Vision objects
// ---------------------------------------------------------------------------------------------------------

interface HarnessCandidate extends IdentityCandidate {
  label: string;
  color: string;
  swatch: string;
}

const camera = new Camera();
stage.appendChild(camera.video);
const pipeline = new VisionPipeline({ model, delegate, thread });
const tracker = new Tracker();
const identity = new IdentityResolver();
const viewport = new Viewport();
let candidates: HarnessCandidate[] = [];
let lastFrame: DetectionFrame | null = null;
let detectionFrames = 0;
let renderFrames = 0;
let initError: string | null = null;
let cameraError: string | null = null;
/** Track ids per render frame (most recent last), for stability checks. */
const history: number[][] = [];
const HISTORY_LEN = 600;

/** Compact log of recent raw detection frames (shoulder midpoints), for crop / zoom checks. */
interface RawFrameSummary {
  captureTime: number;
  crop: CropRect;
  inferenceMs: number;
  poses: Array<{ x: number; y: number; shoulderW: number; descriptor: boolean }>;
}
const rawLog: RawFrameSummary[] = [];

pipeline.onFrame((frame) => {
  tracker.update(frame);
  lastFrame = frame;
  detectionFrames++;
  rawLog.push({
    captureTime: frame.captureTime,
    crop: { ...frame.crop },
    inferenceMs: frame.inferenceMs,
    poses: frame.poses.map((p) => {
      const a = p.landmarks[LM.LEFT_SHOULDER];
      const b = p.landmarks[LM.RIGHT_SHOULDER];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, shoulderW: Math.abs(a.x - b.x), descriptor: p.descriptor !== null };
    }),
  });
  if (rawLog.length > 200) rawLog.shift();
});

// ---------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------

let cssW = 0;
let cssH = 0;

function resize(): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cssW = window.innerWidth;
  cssH = window.innerHeight;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

function trackColor(t: Track): string {
  const c = candidates.find((k) => k.playerId === t.identity.playerId);
  return c ? c.color : PLAYER_COLORS[(t.id - 1) % PLAYER_COLORS.length];
}

function drawBody(body: BodyShapes, color: string, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = 0.22 * alpha;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  for (const c of body.limbs) {
    ctx.lineWidth = 2 * c.r;
    ctx.beginPath();
    ctx.moveTo(c.a.x, c.a.y);
    ctx.lineTo(c.b.x, c.b.y);
    ctx.stroke();
  }
  ctx.beginPath();
  body.torso.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(body.head.c.x, body.head.c.y, body.head.r, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.9 * alpha;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  body.torso.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(body.head.c.x, body.head.c.y, body.head.r, 0, Math.PI * 2);
  ctx.stroke();
  // Body frame: origin, +right (u) and +down (v) axes.
  const { origin, right, down, scale } = body;
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(origin.x + right.x * scale * 0.5, origin.y + right.y * scale * 0.5);
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(origin.x + down.x * scale * 0.5, origin.y + down.y * scale * 0.5);
  ctx.stroke();
  ctx.fillStyle = '#ffd400';
  for (const h of body.hands) {
    ctx.beginPath();
    ctx.arc(h.x, h.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSkeleton(lms: readonly Landmark[], color: string, alpha: number, lineWidth: number): void {
  const pts = lms.map((l) => viewport.toScreen(l));
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of CONNECTIONS) {
    if (lms[a].v < RELIABLE_V || lms[b].v < RELIABLE_V) continue;
    ctx.moveTo(pts[a].x, pts[a].y);
    ctx.lineTo(pts[b].x, pts[b].y);
  }
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < pts.length; i++) {
    if (lms[i].v < RELIABLE_V) continue;
    ctx.beginPath();
    ctx.arc(pts[i].x, pts[i].y, lineWidth + 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawLabel(body: BodyShapes, t: Track, color: string): void {
  const cand = candidates.find((c) => c.playerId === t.identity.playerId);
  const who = cand ? `${cand.label} ${Math.round(t.identity.confidence * 100)}%` : '?';
  const text = `#${t.id} ${who}${t.stale ? ' (coasting)' : ''}`;
  ctx.save();
  ctx.globalAlpha = t.alpha;
  ctx.font = '600 14px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 14;
  const x = body.headTop.x - w / 2;
  const y = body.headTop.y - 24;
  ctx.fillStyle = 'rgba(7, 11, 20, 0.8)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, 22, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#e8f6ff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 7, y + 11);
  ctx.restore();
}

function drawCrosshair(hit: BodyHit | null): void {
  const cx = cssW / 2;
  const cy = cssH / 2;
  ctx.save();
  ctx.strokeStyle = hit ? '#ff3b5c' : '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - 14, cy);
  ctx.lineTo(cx - 5, cy);
  ctx.moveTo(cx + 5, cy);
  ctx.lineTo(cx + 14, cy);
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy - 5);
  ctx.moveTo(cx, cy + 5);
  ctx.lineTo(cx, cy + 14);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, AIM_TOLERANCE * Math.min(cssW, cssH), 0, Math.PI * 2);
  ctx.globalAlpha = 0.35;
  ctx.stroke();
  if (hit) {
    ctx.globalAlpha = 1;
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.fillStyle = '#ff3b5c';
    ctx.textAlign = 'center';
    ctx.fillText(`${hit.zone.toUpperCase()} u=${hit.anchor.u.toFixed(2)} v=${hit.anchor.v.toFixed(2)}`, cx, cy + 34);
  }
  ctx.restore();
}

interface CentreHit extends BodyHit {
  trackId: number;
}

/** Best body under a screen point: smallest distance, inside ties → larger body (as the game does). */
function hitAt(x: number, y: number, tolPx: number, bodies: Array<{ t: Track; body: BodyShapes }>): CentreHit | null {
  let best: CentreHit | null = null;
  let bestScale = 0;
  for (const { t, body } of bodies) {
    const h = hitTestBody(body, { x, y }, tolPx);
    if (!h) continue;
    if (!best || h.distance < best.distance - 1e-6 || (Math.abs(h.distance - best.distance) <= 1e-6 && body.scale > bestScale)) {
      best = { ...h, trackId: t.id };
      bestScale = body.scale;
    }
  }
  return best;
}

let appliedTransform = '';
let appliedCrop: CropRect = FULL_FRAME;
let lastHudAt = 0;
let currentBodies: Array<{ t: Track; body: BodyShapes }> = [];
let centreHit: CentreHit | null = null;

function frameLoop(now: number): void {
  requestAnimationFrame(frameLoop);
  renderFrames++;
  const mirror = camera.facing === 'user';
  viewport.configure({
    screenW: cssW,
    screenH: cssH,
    videoW: camera.videoWidth,
    videoH: camera.videoHeight,
    zoom,
    mirror,
  });
  const transform = `scale(${zoom})${mirror ? ' scaleX(-1)' : ''}`;
  if (transform !== appliedTransform) {
    camera.video.style.transform = transform;
    appliedTransform = transform;
  }
  // While zoomed, analyse only the visible region (more pixels per person); full frame otherwise.
  const crop = cropEnabled && zoom > 1 && camera.videoWidth > 0 ? viewport.visibleCrop() : FULL_FRAME;
  if (crop.x !== appliedCrop.x || crop.y !== appliedCrop.y || crop.w !== appliedCrop.w || crop.h !== appliedCrop.h) {
    pipeline.setCrop(crop);
    appliedCrop = crop;
  }

  const tracks = tracker.tracks(now);
  identity.update(tracks, candidates, now);
  ctx.clearRect(0, 0, cssW, cssH);
  const bodies: Array<{ t: Track; body: BodyShapes }> = [];
  for (const t of tracks) {
    const body = buildBody(t.landmarks, viewport);
    if (body) bodies.push({ t, body });
  }
  for (const { t, body } of bodies) {
    const color = trackColor(t);
    drawBody(body, color, t.alpha);
    drawSkeleton(t.landmarks, color, t.alpha, 3);
  }
  if (showRaw && lastFrame) for (const p of lastFrame.poses) drawSkeleton(p.landmarks, '#ffffff', 0.7, 1);
  for (const { t, body } of bodies) drawLabel(body, t, trackColor(t));
  centreHit = hitAt(cssW / 2, cssH / 2, AIM_TOLERANCE * Math.min(cssW, cssH), bodies);
  drawCrosshair(centreHit);
  currentBodies = bodies;

  history.push(tracks.map((t) => t.id));
  if (history.length > HISTORY_LEN) history.shift();
  if (now - lastHudAt > 200) {
    lastHudAt = now;
    updateHud(tracks.length);
  }
}

function updateHud(trackCount: number): void {
  const s = pipeline.stats;
  const r = pipeline.initResult;
  const c = appliedCrop;
  hud.textContent = [
    `fps ${s.fps.toFixed(1).padStart(5)}  infer ${s.inferenceMs.toFixed(0).padStart(4)} ms  lat ${s.latencyMs.toFixed(0).padStart(4)} ms`,
    `delegate ${r?.delegate ?? '…'}  ${r ? (r.inWorker ? 'worker' : 'main thread') : '…'}  model ${r?.model ?? model}`,
    `video ${camera.videoWidth}×${camera.videoHeight} ${camera.facing}  zoom ${zoom}×`,
    `crop ${c.x.toFixed(2)},${c.y.toFixed(2)} ${c.w.toFixed(2)}×${c.h.toFixed(2)}`,
    `tracks ${trackCount}  frames ${detectionFrames}  players ${candidates.length}`,
    pipeline.lastError ? `error ${pipeline.lastError}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---------------------------------------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------------------------------------

/** Stores every visible person's current descriptor as a fake player signature (left to right). */
function scan(): Array<{ playerId: string; trackId: number; swatch: string; signature: number[] }> {
  const visible = tracker
    .tracks(performance.now())
    .filter((t): t is Track & { descriptor: number[] } => t.descriptor !== null && !t.stale)
    .map((t) => ({ t, x: viewport.toScreen(shoulderMid(t.landmarks)).x }))
    .sort((a, b) => a.x - b.x);
  const added: Array<{ playerId: string; trackId: number; swatch: string; signature: number[] }> = [];
  for (const { t } of visible) {
    const n = candidates.length + 1;
    const signature = t.descriptor.slice();
    const cand: HarnessCandidate = {
      playerId: `P${n}`,
      label: `P${n}`,
      signature,
      color: PLAYER_COLORS[(n - 1) % PLAYER_COLORS.length],
      swatch: descriptorSwatch(signature),
    };
    candidates.push(cand);
    added.push({ playerId: cand.playerId, trackId: t.id, swatch: cand.swatch, signature });
  }
  return added;
}

function setCandidates(list: Array<{ playerId: string; signature: number[] | null; label?: string }>): void {
  candidates = list.map((c, i) => ({
    playerId: c.playerId,
    signature: c.signature,
    label: c.label ?? c.playerId,
    color: PLAYER_COLORS[i % PLAYER_COLORS.length],
    swatch: descriptorSwatch(c.signature),
  }));
  identity.reset();
}

function shoulderMid(lms: readonly Landmark[]): { x: number; y: number } {
  const a = lms[LM.LEFT_SHOULDER];
  const b = lms[LM.RIGHT_SHOULDER];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

el<HTMLButtonElement>('scan').addEventListener('click', () => {
  const added = scan();
  setStatus(added.length ? `Stored ${added.map((a) => a.playerId).join(', ')}` : 'Nobody to scan');
  setTimeout(() => setStatus(''), 1500);
});
el<HTMLButtonElement>('clear').addEventListener('click', () => {
  candidates = [];
  identity.reset();
});
el<HTMLButtonElement>('flip').addEventListener('click', () => {
  void startCamera(camera.facing === 'user' ? 'environment' : 'user');
});
zoomBtn.textContent = `Zoom ${zoom}×`;
zoomBtn.addEventListener('click', () => {
  const i = ZOOM_STEPS.indexOf(zoom);
  zoom = ZOOM_STEPS[(i + 1) % ZOOM_STEPS.length] ?? 1;
  zoomBtn.textContent = `Zoom ${zoom}×`;
});
startBtn.addEventListener('click', () => {
  void startCamera(camera.facing);
});

async function startCamera(facing: FacingMode): Promise<void> {
  try {
    await camera.start(facing);
    appliedTransform = ''; // a fresh <video> per stream (ADR-0030)
    cameraError = null;
    startBtn.hidden = true;
    tracker.reset();
    identity.reset();
    pipeline.start(camera.video);
  } catch (err) {
    cameraError = err instanceof CameraError ? `${err.code}: ${err.message}` : String(err);
    setStatus(`Camera: ${cameraError}`, true);
    // Some browsers only allow the camera after a tap.
    startBtn.hidden = false;
  }
}

// ---------------------------------------------------------------------------------------------------------
// Test hook
// ---------------------------------------------------------------------------------------------------------

interface TrackSummary {
  id: number;
  playerId: string | null;
  confidence: number;
  stale: boolean;
  alpha: number;
  matchedFrames: number;
  /** Shoulder midpoint on screen (CSS px). */
  x: number;
  y: number;
  bounds: BodyShapes['bounds'] | null;
  headTop: { x: number; y: number } | null;
  scale: number | null;
  descriptor: number[] | null;
  swatch: string | null;
  /** Smoothed landmarks, normalized full-frame coordinates. */
  landmarks: Landmark[];
}

interface VisionHarness {
  readonly initResult: VisionInitResult | null;
  readonly initError: string | null;
  readonly cameraError: string | null;
  tracks(): TrackSummary[];
  stats(): VisionStats & {
    detectionFrames: number;
    renderFrames: number;
    videoWidth: number;
    videoHeight: number;
    zoom: number;
    crop: CropRect;
    lastError: string | null;
  };
  scan(): ReturnType<typeof scan>;
  setCandidates(list: Array<{ playerId: string; signature: number[] | null; label?: string }>): void;
  /** Descriptor distance of every visible person to every candidate. */
  distances(): Array<{ trackId: number; x: number; distances: Record<string, number | null> }>;
  /** Track ids of the last `n` render frames. */
  history(n: number): number[][];
  /** Hit test at a screen point (default: centre) with the aim tolerance. */
  hitTest(x?: number, y?: number): CentreHit | null;
  /** The latest raw detection frame (unsmoothed landmarks, descriptors). */
  lastFrame(): DetectionFrame | null;
  /** Summaries of the last `n` raw detection frames. */
  rawHistory(n: number): RawFrameSummary[];
  setZoom(z: number): void;
  setModel(m: ModelVariant): Promise<VisionInitResult | null>;
}

const harness: VisionHarness = {
  get initResult() {
    return pipeline.initResult;
  },
  get initError() {
    return initError;
  },
  get cameraError() {
    return cameraError;
  },
  tracks: () =>
    tracker.tracks(performance.now()).map((t) => {
      const body = currentBodies.find((b) => b.t.id === t.id)?.body ?? buildBody(t.landmarks, viewport);
      const mid = viewport.toScreen(shoulderMid(t.landmarks));
      return {
        id: t.id,
        playerId: t.identity.playerId,
        confidence: t.identity.confidence,
        stale: t.stale,
        alpha: t.alpha,
        matchedFrames: t.matchedFrames,
        x: mid.x,
        y: mid.y,
        bounds: body ? body.bounds : null,
        headTop: body ? body.headTop : null,
        scale: body ? body.scale : null,
        descriptor: t.descriptor ? t.descriptor.slice() : null,
        swatch: t.descriptor ? descriptorSwatch(t.descriptor) : null,
        landmarks: t.landmarks.map((l) => ({ ...l })),
      };
    }),
  stats: () => ({
    ...pipeline.stats,
    detectionFrames,
    renderFrames,
    videoWidth: camera.videoWidth,
    videoHeight: camera.videoHeight,
    zoom,
    crop: { ...appliedCrop },
    lastError: pipeline.lastError,
  }),
  scan,
  setCandidates,
  distances: () =>
    tracker.tracks(performance.now()).map((t) => {
      const distances: Record<string, number | null> = {};
      for (const c of candidates) distances[c.playerId] = descriptorDistance(c.signature, t.descriptor);
      return { trackId: t.id, x: viewport.toScreen(shoulderMid(t.landmarks)).x, distances };
    }),
  history: (n) => history.slice(-n),
  hitTest: (x = cssW / 2, y = cssH / 2) =>
    x === cssW / 2 && y === cssH / 2 ? centreHit : hitAt(x, y, AIM_TOLERANCE * Math.min(cssW, cssH), currentBodies),
  lastFrame: () => lastFrame,
  rawHistory: (n) => rawLog.slice(-n),
  setZoom: (z) => {
    zoom = Math.min(3, Math.max(1, z));
    zoomBtn.textContent = `Zoom ${zoom}×`;
  },
  setModel: async (m) => {
    await pipeline.setModel(m);
    return pipeline.initResult;
  },
};

declare global {
  interface Window {
    __vision?: VisionHarness;
  }
}
window.__vision = harness;

// ---------------------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------------------

async function boot(): Promise<void> {
  requestAnimationFrame(frameLoop);
  const ready = pipeline.init((stage, fraction) => setStatus(`${stage} · ${Math.round(fraction * 100)}%`));
  await startCamera(initialFacing);
  try {
    const res = await ready;
    if (!cameraError) setStatus('');
    console.info('[vision harness] ready', res);
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err);
    setStatus(initError, true);
  }
}

void boot();
