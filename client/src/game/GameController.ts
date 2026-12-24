// Orchestrates the game screen (SPEC §7.3): camera + pose pipeline → tracker → identities → bodies →
// aiming / firing (WeaponState) → authority (network or practice simulation) → effects (FxEngine), sounds,
// haptics and the DOM HUD. Practice mode adds virtual drones (ADR-0031): world-locked with the motion sensors
// (screen-locked patrols without them), turned into synthetic bodies and appended to the same target list.
//
// Render loop: one requestAnimationFrame callback per display frame; detection runs asynchronously (worker)
// and only feeds the tracker, so rendering never waits for it. Exceptions inside a frame are caught (logged
// once) so the loop keeps running. Everything acquired on mount (listeners, subscriptions, camera, wake lock,
// rAF) is released on unmount; the shared vision pipeline is stopped, never disposed.
//
// Bonus targets (ADR-0034): the local player's bonus target (BonusTarget) follows the authority's state
// (`authority.bonus()`, checked every frame) and is drawn by the FxEngine; world-locked with the motion sensors, else
// on screen away from people. A shot aimed at it (a person always wins the aim) is a claim: `sendShot(seq, weapon,
// null, id)`. Rewards come back as bonus_claimed: the bonus weapon is granted to WeaponState, the shield and points
// are shown in the HUD panels.
//
// Public place (ADR-0044): colours only suggest a name. It appears when the person moves like that player's phone (MovementLink feeds
// IdentityResolver) or when the user confirms "Anna?" with a press on FIRE, which then does not shoot (ConfirmPrompt). A person without
// a name is aimed at, but never handed to the FxEngine: nothing is drawn on strangers.

import { BONUS_WEAPONS, SHIELD_MS } from '../../../shared/constants';
import type { AnyWeaponId, HitZone, Place } from '../../../shared/constants';
import { MOTION_BATCH_MS, MOTION_SAMPLE_MS } from '../../../shared/motionWire';
import type { BodyAnchor, PlayerState, RespawnEvent, RoomSnapshot, ShieldState, ShotEvent, SpecialWeaponState } from '../../../shared/protocol';
import { isBonusWeaponId, weaponDef } from '../../../shared/rules';
import { buildBody, wireAnchor } from '../ar/BodyModel';
import {
  azimuthOf,
  cameraBasis,
  createBasis,
  dirFromAzEl,
  elevationOf,
  fixedBasis,
  focalPx,
  FOV_DEFAULT_DEG,
  FOV_IPHONE_DEG,
  project,
  quat,
  toCamera,
  vec3,
  type Projected,
} from '../ar/devicePose';
import { IdentityResolver } from '../ar/IdentityResolver';
import { Tracker } from '../ar/Tracker';
import { Viewport } from '../ar/Viewport';
import { FxEngine } from '../fx/FxEngine';
import { fontsReady } from '../ui/fonts';
import { askMotion, motionRefused, willAskMotion } from '../ui/motionConsent';
import type {
  ActiveBonus,
  AppContext,
  BodyShapes,
  BonusMessage,
  BonusVisual,
  CameraErrorCode,
  CropRect,
  DetectionFrame,
  DroneVisual,
  GameAuthority,
  HudRenderState,
  IdentityCandidate,
  LocalHitInfo,
  RenderTarget,
  ScreenPointer,
  SfxName,
  TargetLabel,
  Track,
  VisionInitResult,
  VisionPipelineApi,
} from '../types';
import { FULL_FRAME, LM } from '../types';
import { BonusClaimTracker, specialToResume } from './bonusClaim';
import { BONUS_RADIUS_M, BonusTarget, bonusDistance, bonusWinsAim, createAvoidBoxes, pushAvoidBox } from './bonusTarget';
import { ConfirmPrompt, type PromptTarget } from './confirmPrompt';
import { Disposer, h } from './dom';
import { createDroneBody, buildDroneBody } from './droneBody';
import { createPose, isDroneHittable, DRONE_COLOR, DRONE_COUNT, DRONE_MAX_HEALTH, DRONE_RADIUS_M, DroneField, type DroneView } from './drones';
import { Hud, type FireState, type HudView, type MotionHudView } from './Hud';
import { cameraHelp, countdownText, detectPlatform, lowHealthIntensity, practiceShieldNote, rewardText, secondsLeft, weaponName } from './hudFormat';
import { MovementLink } from './movementLink';
import { ConfirmDialog, ErrorOverlay, LoadingOverlay, MenuSheet, type MenuItem } from './overlays';
import { createPointer, edgePointer } from './pointers';
import { PracticeAuthority, type PracticeBonusOptions } from './PracticeAuthority';
import {
  aimTolerancePx,
  buildShotClaim,
  crosshairState,
  dummyLabel,
  identityCandidates,
  pickAimedTarget,
  playerColor,
  playerForIdentity,
  playerLabel,
  type AimResult,
} from './targeting';
import { WeaponState, type WeaponEvent } from './WeaponState';

export type PlayMode = 'online' | 'practice';

/** Debug / test snapshot exposed as `window.__neontag.debug()` while the game screen is mounted (SPEC §3). */
export interface GameDebugState {
  phase: string | null;
  myHealth: number;
  alive: boolean;
  weapon: AnyWeaponId;
  ammo: number;
  tracks: Array<{ id: number; playerId: string | null; confidence: number; aimed: boolean; x: number; y: number }>;
  lastShotSeq: number;
  hitsConfirmed: number;
  visionFps: number;
  inferenceMs: number;
  delegate: 'GPU' | 'CPU' | null;
  inWorker: boolean | null;
  // Extras for tests.
  mode: PlayMode;
  myId: string | null;
  magazine: number;
  reloading: boolean;
  switching: boolean;
  zoom: number;
  shotsFired: number;
  pendingShots: number;
  kills: number;
  deaths: number;
  countdown: string | null;
  overlay: 'loading' | 'error' | 'menu' | 'confirm' | null;
  errorKind: string | null;
  firingAllowed: boolean;
  /** The rotate prompt covers the game (portrait phone, ADR-0033): no input; the match and session go on. */
  inputBlocked: boolean;
  connection: string;
  frames: number;
  detections: number;
  renderErrors: number;
  screen: { w: number; h: number };
  targets: Array<{
    trackId: number;
    playerId: string;
    name: string;
    relation: string;
    health: number;
    maxHealth: number;
    alive: boolean;
    protected: boolean;
    confidence: number;
    aimed: boolean;
    headTop: { x: number; y: number };
    origin: { x: number; y: number };
    /** Bonus shield shown on the nameplate (ADR-0034). */
    shield: boolean;
    /** Bonus weapon tag on the nameplate. */
    special: string | null;
  }>;
  practice: { shots: number; hits: number; headshots: number; kills: number } | null;
  /** The local bonus target (ADR-0034), or null. x / y = screen position (CSS px) while on screen. */
  bonus: { id: number; state: string; onScreen: boolean; hittable: boolean; aimed: boolean; x: number; y: number; world: boolean } | null;
  /** The local player's bonus rewards (server / practice state) and the weapon state's bonus weapon. */
  rewards: { shield: ShieldState | null; special: SpecialWeaponState | null; bonusPoints: number; bonusClaims: number; weaponSpecial: string | null };
  /** Bonus targets are on for this match / practice session. */
  bonuses: boolean;
  /** Room setting (null in practice), what the crosshair shows and the person FIRE would confirm (ADR-0044). */
  place: Place | null;
  crosshair: string;
  prompt: { trackId: number; playerId: string } | null;
  /** The named person whose name ✕ would take back. */
  undo: { trackId: number; playerId: string } | null;
  /** Targets the FxEngine draws something on. */
  drawn: number;
  /** Movement batches sent and received in this match. */
  movement: { sent: number; received: number } | null;
  /**
   * Practice drones (ADR-0031): 'motion' = world-locked with the motion sensors this frame; 'fallback' = moving on
   * screen (no sensor events, front camera); 'denied' = the permission was refused; 'pending' = waiting for the
   * first sensor events (drones already move on screen). null online or with drones switched off.
   */
  practiceMotion: 'pending' | 'motion' | 'fallback' | 'denied' | null;
  motionState: string | null;
  /** Camera field of view used for the drone projection (degrees along the frame's long side). */
  fov: number;
  /** Focal length (CSS px) of the drone projection this frame (includes the scope zoom). */
  focal: number;
  /** Camera heading in the drones' frame (degrees). */
  heading: { az: number; el: number };
  drones: Array<{
    playerId: string;
    name: string;
    state: string;
    life: number;
    trackId: number;
    onScreen: boolean;
    pointer: boolean;
    x: number;
    y: number;
    size: number;
    az: number;
    el: number;
  }>;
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

/** One practice drone's render data (allocated once at mount). */
interface DroneSlot {
  body: BodyShapes;
  target: RenderTarget;
  label: TargetLabel;
  visual: DroneVisual;
  pointer: ScreenPointer;
  onScreen: boolean;
  x: number;
  y: number;
  size: number;
}

interface PendingShot {
  weapon: AnyWeaponId;
  trackId: number | null;
  targetId: string | null;
  zone: HitZone | null;
  anchor: BodyAnchor | null;
  at: number;
}

/** Per-track render data reused across frames (avoids allocating labels / targets every frame). */
interface TrackSlot {
  target: RenderTarget;
  label: TargetLabel;
  playerId: string | null;
  confidence: number;
  frame: number;
}

type CameraState = 'idle' | 'starting' | 'ok' | 'error';
type VisionState = 'idle' | 'loading' | 'ok' | 'error';

const PRACTICE_COLOR = '#8FD3CA';
const UNKNOWN_COLOR = '#E5867A';
const HUD_INTERVAL_MS = 100;
/** After a reload an iPhone needs one tap to deliver motion again: try this often at most. */
const MOTION_TAP_TRIES = 3;
/** Public place: a name can be taken back (✕) this long after a YES, and whenever its person is aimed at without shooting for a while. */
const UNDO_MS = 5000;
const UNDO_REST_MS = 3000;
const GO_SHOW_MS = 900;
const MAX_PENDING = 64;
const PENDING_TTL_MS = 10_000;
/** Torso-centre anchor used when the server echoes no anchor. */
const DEFAULT_ANCHOR: BodyAnchor = { u: 0, v: 0.6 };
/** Size used to order drones for drawing: the drone body's scale (hull width, CSS px). */
function sizeOf(t: RenderTarget): number {
  return t.body.scale;
}

/** Drone track ids: positive and far above tracker ids; one id per drone life (effects never carry over). */
const DRONE_TRACK_BASE = 2 ** 30;
/** The camera image lags the motion sensor: drones are placed with the pose this long ago. */
const CAMERA_LATENCY_MS = 50;
/** Drones are hidden this long after the screen rotates (angle and size change at different moments). */
const ROTATE_HIDE_MS = 250;
/** Expired bonus target: grey shrink (ms). */
const BONUS_FIZZLE_MS = 300;
/** Spin of the crystal (radians per second). */
const BONUS_SPIN = 0.9;
/** Every drone off screen this long (world mode) → the chip offers to bring them back. */
const LOST_HINT_MS = 8000;
/** Before showing "MOTION OFF · TAP TO ENABLE", give the sensor this long to start on its own. */
const MOTION_CHIP_DELAY_MS = 1500;
const CAMERA_CODES: readonly CameraErrorCode[] = ['denied', 'not_found', 'insecure_context', 'in_use', 'unsupported', 'unknown'];

/** One overlay canvas + FxEngine shared by every game-screen mount (sprites are expensive to rebuild). */
let sharedFx: { canvas: HTMLCanvasElement; fx: FxEngine } | null = null;

function getSharedFx(): { canvas: HTMLCanvasElement; fx: FxEngine } {
  if (!sharedFx) {
    const canvas = h('canvas', { class: 'nt-game__fx', attrs: { 'aria-hidden': 'true' } });
    sharedFx = { canvas, fx: new FxEngine(canvas) };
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
  private readonly tracker = new Tracker();
  private readonly identity = new IdentityResolver();
  private readonly viewport = new Viewport();
  private pipeline: VisionPipelineApi | null = null;
  private visionInfo: VisionInitResult | null = null;
  private frameUnsub: (() => void) | null = null;
  private visionErrorUnsub: (() => void) | null = null;
  /** The camera view is mirrored (selfie camera): anchors are converted at the network boundary (ADR-0024). */
  private viewMirrored = false;
  private pipelineRunning = false;
  private cameraState: CameraState = 'idle';
  private cameraErrorCode: CameraErrorCode | null = null;
  private cameraErrorMessage = '';
  private visionState: VisionState = 'idle';
  private visionError = '';
  private visionStage = 'Loading AI';
  private visionFraction: number | null = null;
  private cameraCheckAt = 0;
  private appliedTransform = '';
  private appliedCrop: CropRect = FULL_FRAME;

  // Game state.
  private readonly weapon = new WeaponState();
  private readonly practice: PracticeAuthority | null;
  private readonly authority: GameAuthority;
  private candidates: IdentityCandidate[] = [];
  private readonly slots = new Map<number, TrackSlot>();
  private targets: RenderTarget[] = [];
  /** What the FxEngine gets: in a public place without the people who have no name. */
  private readonly drawn: RenderTarget[] = [];
  private bodies: Array<BodyShapes | null> = [];
  /** Draw layer per target (0 = a person in the camera image, 1 = a practice drone drawn over it): aim tie-break. */
  private readonly layers: number[] = [];
  private lastTracks: Track[] = [];
  // Public place (ADR-0044).
  private readonly movement: MovementLink | null;
  private readonly prompt = new ConfirmPrompt();
  private promptReady = false;
  private place: Place | null = null;
  /** The last YES. */
  private confirmed: { trackId: number; at: number } | null = null;
  /** The aimed person with a name that ✕ would take back. */
  private undo: PromptTarget | null = null;
  private motionTapsLeft = MOTION_TAP_TRIES;
  private aim: AimResult | null = null;
  private zoom = 1;
  private seq = 0;
  private readonly pending = new Map<number, PendingShot>();
  private lastShotSeq = 0;
  private shotsFired = 0;
  private hitsConfirmed = 0;
  private dead = false;
  private killer: { name: string; color: string } | null = null;
  private prevPhase: string | null = null;
  private lastCountdown: string | null = null;
  private goUntil = 0;
  private reloadId = 0;
  private reloadStart = 0;
  private reloadDuration = 0;

  // Loop.
  private raf = 0;
  private paused = false;
  private frames = 0;
  private detections = 0;
  private renderErrors = 0;
  private loggedFrameError = false;
  private loggedEventError = false;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private sizeDirty = true;
  private hudDirty = true;
  private lastHudAt = 0;
  private lastHeartbeat = 0;
  private lastPruneAt = 0;
  private keyFiring = false;
  private wakeLock: WakeLockSentinel | null = null;
  private readonly hudState: HudRenderState = {
    crosshair: 'idle',
    weapon: 'blaster',
    zoom: 1,
    reloading: null,
    switching: null,
    lowHealth: 0,
    dead: false,
    protected: false,
    showSkeleton: false,
    showWeapon: true,
    leftHanded: false,
  };
  private debugFn: (() => GameDebugState) | null = null;
  private fovFn: ((deg: number) => void) | null = null;
  private centerFn: (() => boolean) | null = null;

  // Bonus target (ADR-0034). Allocated once; the frame loop only writes into it.
  private readonly bonusField = new BonusTarget();
  private readonly bonusVisual: BonusVisual = {
    active: false,
    x: 0,
    y: 0,
    size: 0,
    warp: 0,
    life: 0,
    state: 'idle',
    fizzle: 0,
    spin: 0,
    aimed: false,
  };
  private readonly bonusPointer: ScreenPointer = { ...createPointer(), kind: 'bonus', color: BONUS_WEAPONS.nova.accent, progress: 1 };
  private readonly avoid = createAvoidBoxes();
  private bonusOnScreen = false;
  /** The crosshair is on the bonus target this frame (a shot claims it). */
  private bonusAim = false;
  private fizzleStart = 0;
  /** Claim shots for the current bonus id (one in flight, retries, the id that ended here). */
  private readonly claims = new BonusClaimTracker();
  /** `until` (authority ms) of the server's bonus weapon last given to WeaponState (resume / remount seeding). */
  private specialSeededUntil = 0;
  private lastStepAt = 0;
  private motionStarted = false;
  private reducedMotion = false;

  // Practice drones (ADR-0031). Everything is allocated at mount; the frame loop only writes into it.
  private drones: DroneField | null = null;
  private readonly droneSlots: DroneSlot[] = [];
  private readonly droneAlive: boolean[] = [];
  private readonly pointers: ScreenPointer[] = [];
  private readonly poseQ = quat();
  private readonly basis = createBasis();
  private readonly dronePose = createPose();
  private readonly droneDir = vec3();
  private readonly droneCam = vec3();
  private readonly proj: Projected = { x: 0, y: 0, depth: 0 };
  private readonly droneView: DroneView = { world: false, headingAz: 0, headingEl: 0, halfX: 30, halfY: 50 };
  private fovDeg = FOV_DEFAULT_DEG;
  private droneFocal = 1;
  private droneWorld = false;
  private lastScreenAngle = -1;
  private dronesHiddenUntil = 0;
  private lastDroneSeenAt = 0;
  private mountedAt = 0;
  /**
   * Phones and tablets have touch. Desktop Chromium also has DeviceOrientationEvent.requestPermission and answers
   * 'denied' (no sensors): there a denial is not news to the player, so no "motion blocked" chip.
   */
  private readonly touchDevice = typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;

  constructor(ctx: AppContext, mode: PlayMode) {
    this.ctx = ctx;
    this.mode = mode;
    if (mode === 'practice') {
      const opts = (hookHost().__neontag?.practiceOptions ?? null) as PracticeTestOptions | null;
      const bonus = opts && (opts.bonus === false || typeof opts.bonus === 'object') ? opts.bonus : undefined;
      const practice = new PracticeAuthority({ bonus });
      this.practice = practice;
      this.authority = practice;
      this.movement = null;
    } else {
      this.practice = null;
      this.movement = new MovementLink(ctx.motion, ctx.clock, (batch) => ctx.conn.send({ t: 'motion', ...batch }), undefined, () => motionRefused(ctx));
      this.authority = {
        sendShot: (seq, weapon, hit, bonus) => {
          this.ctx.conn.send(bonus !== undefined ? { t: 'shot', seq, weapon, hit, bonus } : { t: 'shot', seq, weapon, hit });
        },
        bonus: () => this.ctx.store.myBonus,
        onBonus: (cb) => this.ctx.store.onBonus(cb),
      };
    }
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
      fireDown: () => this.fireDown(),
      fireUp: () => this.fireUp(),
      reload: () => this.reloadPressed(),
      switchWeapon: () => this.switchPressed(),
      scope: () => this.scopePressed(),
      menu: () => this.openMenu(),
      exit: () => this.exitPractice(),
      motion: () => this.motionTapped(),
      recenter: () => this.recenterDrones(),
      dismiss: () => this.dismissPrompt(),
    });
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
    this.subscribe();
    this.mountedAt = performance.now();
    this.lastDroneSeenAt = this.mountedAt;
    this.pointers.push(this.bonusPointer);
    if (this.practice) this.setupDrones(this.practice);
    this.reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Online bonus targets are world-locked with the motion sensors when they run (iOS asked in the lobby).
    if (this.practice ? this.practice.bonusesEnabled : this.ctx.store.room?.settings.bonuses) this.startMotion();
    if (this.movement) this.bindMovement(this.movement);
    this.installDebug();

    // Reflect the current room state immediately (countdown, death, etc.).
    this.syncPlace();
    this.refreshCandidates();
    this.prevPhase = null;

    this.d.on(document, 'visibilitychange', () => {
      if (document.hidden) this.pause();
      else this.resume();
    });
    this.requestWakeLock();
    this.raf = requestAnimationFrame(this.loop);
    void this.startCamera();
    void this.startVision();
  }

  unmount(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.d.dispose();
    this.weapon.releaseTrigger();
    this.frameUnsub?.();
    this.frameUnsub = null;
    if (this.pipeline && this.pipelineRunning) this.pipeline.stop();
    this.pipeline?.setCrop(FULL_FRAME);
    this.pipelineRunning = false;
    this.ctx.camera.stop();
    this.releaseWakeLock();
    this.ctx.sfx.setHeartbeat(0);
    this.practice?.dispose();
    if (this.motionStarted) this.ctx.motion.stop();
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
    this.slots.clear();
    this.targets = [];
    this.pending.clear();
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
      this.forgetPeople();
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
    if (!this.frameUnsub) this.frameUnsub = pipeline.onFrame(this.onDetection);
    pipeline.start(this.ctx.camera.video);
    this.pipelineRunning = true;
    // Force the crop to be re-sent (the shared pipeline may carry a crop from elsewhere).
    this.appliedCrop = { x: -1, y: -1, w: 0, h: 0 };
  }

  private readonly onDetection = (frame: DetectionFrame): void => {
    if (this.disposed || this.paused) return;
    this.tracker.update(frame);
    this.detections++;
    if (this.movement && this.place === 'public') this.movement.addFrame(frame, this.tracker.tracks(performance.now()));
  };

  /** Nobody in view is known any more (new camera stream, the page was hidden). */
  private forgetPeople(): void {
    this.tracker.reset();
    this.identity.reset();
    this.movement?.reset();
    this.prompt.clear();
    this.confirmed = null;
  }

  // =========================================================================================================
  // Public place (ADR-0044)
  // =========================================================================================================

  private bindMovement(link: MovementLink): void {
    this.d.add(link.listen(window));
    const samples = setInterval(() => {
      if (this.place === 'public' && !this.paused) link.sample(this.sharesMovement());
    }, MOTION_SAMPLE_MS);
    const batches = setInterval(() => {
      if (this.sharesMovement()) link.flush();
    }, MOTION_BATCH_MS);
    this.d.add(() => {
      clearInterval(samples);
      clearInterval(batches);
    });
    this.d.add(
      this.ctx.conn.onMessage((msg) => {
        if (msg.t !== 'motions' || this.place !== 'public' || this.paused) return;
        link.receive(msg.from, (id) => this.candidates.some((c) => c.playerId === id));
      }),
    );
    // iPhone after a reload during a match: the permission is there, but only a tap brings it back.
    this.d.on(
      this.root,
      'click',
      () => {
        if (this.place !== 'public' || this.motionTapsLeft <= 0 || !willAskMotion(this.ctx)) return;
        this.motionTapsLeft--;
        void askMotion(this.ctx);
      },
      { capture: true },
    );
  }

  /** This phone's movement leaves it only during a match (and its countdown) in a public place. */
  private sharesMovement(): boolean {
    const phase = this.ctx.store.room?.phase;
    return this.place === 'public' && !this.paused && (phase === 'countdown' || phase === 'playing') && this.ctx.conn.status === 'open';
  }

  /** Follows the room setting; the host can change it between matches. */
  private syncPlace(): void {
    const place = this.room()?.settings.place;
    if (!place || place === this.place) return;
    this.place = place;
    this.identity.setPlace(place);
    this.identity.setMovement(place === 'public' ? (this.movement?.evidence ?? null) : null);
    this.movement?.reset();
    this.prompt.clear();
    if (place === 'public') this.startMotion();
  }

  /** Whether FIRE would confirm somebody ("Anna?"), after the aim of this frame is known. */
  private updatePrompt(now: number, room: RoomSnapshot | null): void {
    const { prompt } = this;
    const before = prompt.current;
    const beforeUndo = this.undo;
    this.undo = null;
    const running = room?.phase === 'countdown' || room?.phase === 'playing';
    if (this.place !== 'public' || !running || this.dead || this.menu.isOpen || this.confirm.isOpen || this.ctx.orientation.blocked || this.bonusAim) prompt.clear();
    else if (!this.aim) prompt.away(now);
    else {
      const t = this.targets[this.aim.index];
      const id = t.label ? null : this.identity.candidate(t.trackId);
      if (t.label && this.canUndo(t.trackId, now)) this.undo = { trackId: t.trackId, playerId: t.label.playerId };
      if (id !== null && this.ctx.store.player(id)) prompt.aim(t.trackId, id, now);
      else prompt.clear();
    }
    const ready = prompt.ready(now);
    if (prompt.current !== before || this.undo?.playerId !== beforeUndo?.playerId || ready !== this.promptReady) this.hudDirty = true;
    this.promptReady = ready;
  }

  private canUndo(trackId: number, now: number): boolean {
    if (this.confirmed?.trackId === trackId && now - this.confirmed.at < UNDO_MS) return true;
    return this.prompt.restedFor(now) >= UNDO_REST_MS;
  }

  /** The press that answers "Anna?": no shot, no ammo. When the person changed meanwhile, nothing happens at all. */
  private confirmPerson(p: PromptTarget): void {
    if (this.identity.confirmByTap(p.trackId, p.playerId)) {
      this.confirmed = { trackId: p.trackId, at: performance.now() };
      this.play('ui_tap');
      this.ctx.haptics.pulse('tap');
    }
    this.hudDirty = true;
  }

  /** ✕: not this player. Answers the question, or takes back the name of the aimed person. */
  private dismissPrompt(): void {
    const p = this.prompt.current ?? this.undo;
    if (!p) return;
    this.undo = null;
    this.identity.dismiss(p.trackId, p.playerId);
    this.prompt.clear();
    this.play('ui_tap', 0.6);
    this.ctx.haptics.pulse('tap');
    this.hudDirty = true;
  }

  private playerName(p: PromptTarget | null): string | null {
    return p ? (this.ctx.store.player(p.playerId)?.name ?? null) : null;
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
    this.paused = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.releaseTriggers();
    if (this.pipeline && this.pipelineRunning) this.pipeline.stop();
    this.pipelineRunning = false;
    this.ctx.sfx.setHeartbeat(0);
    this.lastHeartbeat = 0;
    this.releaseWakeLock();
  }

  private resume(): void {
    if (!this.paused || this.disposed) return;
    this.paused = false;
    this.forgetPeople();
    // The sensor's yaw reference may have moved while hidden: drop old samples. Drones keep their place on screen
    // while the sensor restarts (screen mode) and are re-expressed in the new frame once samples flow (ADR-0031).
    if (this.motionStarted) this.ctx.motion.clearSamples();
    // Effects queued while hidden (impacts on stale tracks, damage flashes) would all play in the first frame.
    this.fx.clear();
    // iOS ends the camera track while the page is in the background: restart it.
    if (this.cameraState === 'ok' && !this.ctx.camera.active) void this.startCamera();
    else this.maybeRun();
    this.requestWakeLock();
    this.hudDirty = true;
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
      this.sizeDirty = true;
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
    this.d.on(window, 'blur', () => this.releaseTriggers());
    // Portrait phone (ADR-0033): the rotate prompt covers the game. A finger holding FIRE while the phone turns gets
    // no pointerup under the prompt: release the trigger now. The match, camera and detection keep running.
    this.d.add(
      this.ctx.orientation.onChange((blocked) => {
        if (blocked) this.releaseTriggers();
      }),
    );
  }

  /** Desktop shortcuts: Space/Enter fire, R reload, Q switch, E/Z scope, X "not Anna", Esc menu. */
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
        this.fireDown();
      } else if (!down && this.keyFiring) {
        this.keyFiring = false;
        this.hud.setFirePressed(false);
        this.fireUp();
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
    if (e.code === 'KeyR') this.reloadPressed();
    else if (e.code === 'KeyQ') this.switchPressed();
    else if (e.code === 'KeyE' || e.code === 'KeyZ') this.scopePressed();
    else if (e.code === 'KeyX') this.dismissPrompt();
  }

  private applyHand(): void {
    this.root.dataset.hand = this.ctx.settings.leftHanded ? 'left' : 'right';
  }

  // =========================================================================================================
  // Subscriptions (server / practice events)
  // =========================================================================================================

  private subscribe(): void {
    // Wraps a callback so a throwing handler can neither break the emitter nor spam the console.
    const guard = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A): void => {
      if (this.disposed) return;
      try {
        fn(...args);
      } catch (err) {
        if (!this.loggedEventError) {
          this.loggedEventError = true;
          console.error('[game] event handler failed', err);
        }
      }
    };
    this.d.add(this.authority.onBonus(guard((m: BonusMessage) => this.onBonusMessage(m))));
    if (this.practice) {
      this.d.add(this.practice.onShot(guard((e: ShotEvent) => this.onShot(e))));
      this.d.add(this.practice.onRespawn(guard((e: RespawnEvent) => this.onRespawn(e))));
      return;
    }
    const { store, conn } = this.ctx;
    this.d.add(store.onShot(guard((e: ShotEvent) => this.onShot(e))));
    this.d.add(store.onRespawn(guard((e: RespawnEvent) => this.onRespawn(e))));
    this.d.add(
      store.subscribe(
        guard(() => {
          this.syncPlace();
          this.refreshCandidates();
          this.hudDirty = true;
        }),
      ),
    );
    this.d.add(
      conn.onStatus(
        guard(() => {
          this.hudDirty = true;
        }),
      ),
    );
  }

  /** Identity candidates are rebuilt only when the room changes (not per frame). */
  private refreshCandidates(): void {
    if (this.mode !== 'online') return;
    const next = identityCandidates(this.ctx.store.room, this.ctx.store.myId);
    const prev = this.candidates;
    const same =
      next.length === prev.length && next.every((c, i) => c.playerId === prev[i].playerId && c.signature === prev[i].signature);
    if (same) return;
    this.candidates = next;
    this.movement?.evidence.setPlayers(next.map((c) => c.playerId));
  }

  private myId(): string | null {
    return this.practice ? this.practice.myId : this.ctx.store.myId;
  }

  private serverNow(): number {
    return this.practice ? this.practice.serverNow() : this.ctx.store.serverNow();
  }

  private room(): RoomSnapshot | null {
    return this.practice ? null : this.ctx.store.room;
  }

  private me(): PlayerState | null {
    return this.practice ? null : this.ctx.store.me();
  }

  private myColor(): string {
    const me = this.me();
    const room = this.room();
    return me && room ? playerColor(me, room.settings.mode) : PRACTICE_COLOR;
  }

  /** Display name + colour of a player id (me = "YOU"). */
  private who(id: string): { name: string; color: string } {
    if (id === this.myId()) return { name: 'YOU', color: this.myColor() };
    if (this.practice) {
      const dmy = this.practice.dummy(id);
      return dmy ? { name: dmy.name, color: dmy.color } : { name: '?', color: UNKNOWN_COLOR };
    }
    const p = this.ctx.store.player(id);
    const room = this.room();
    return p && room ? { name: p.name, color: playerColor(p, room.settings.mode) } : { name: '?', color: UNKNOWN_COLOR };
  }

  /** The visible track showing a player this frame (highest identity confidence), or null. */
  private trackForPlayer(playerId: string): number | null {
    for (const ds of this.droneSlots) if (ds.onScreen && ds.label.playerId === playerId) return ds.target.trackId;
    let best: number | null = null;
    let bestConf = -1;
    for (const t of this.targets) {
      const slot = this.slots.get(t.trackId);
      if (!slot || slot.playerId !== playerId) continue;
      if (slot.confidence > bestConf) {
        best = t.trackId;
        bestConf = slot.confidence;
      }
    }
    return best;
  }

  private onShot(e: ShotEvent): void {
    const myId = this.myId();
    if (myId !== null && e.shooterId === myId) this.onOwnShot(e);
    else this.onOtherShot(e, myId);
    if (e.hit?.killed) {
      const killer = this.who(e.shooterId);
      const victim = this.who(e.hit.targetId);
      this.hud.addKill(
        {
          killer,
          victim,
          weapon: e.weapon,
          headshot: e.hit.zone === 'head',
          involvesMe: e.shooterId === myId || e.hit.targetId === myId,
        },
        performance.now(),
      );
    }
    this.hudDirty = true;
  }

  private onOwnShot(e: ShotEvent): void {
    const p = this.pending.get(e.seq);
    if (p) this.pending.delete(e.seq);
    if (e.hit) {
      this.hitsConfirmed++;
      const trackId = p && p.trackId !== null && p.targetId === e.hit.targetId ? p.trackId : this.trackForPlayer(e.hit.targetId);
      // The echo carries the anchor in wire (camera-frame) orientation; the pending one is already local.
      const anchor = (e.hit.anchor ? wireAnchor(e.hit.anchor, this.viewMirrored) : null) ?? p?.anchor ?? DEFAULT_ANCHOR;
      const hit: LocalHitInfo | null = trackId !== null ? { trackId, anchor, zone: e.hit.zone } : null;
      const shielded = e.hit.shielded ?? 0;
      this.fx.confirmHit(hit, e.hit.damage, e.hit.killed, shielded);
      if (shielded > 0 && trackId !== null) this.fx.shieldHit(trackId, anchor, shielded, e.hit.shield === 0);
      if (e.hit.killed) {
        this.play('kill');
        this.ctx.haptics.pulse('kill');
      } else if (shielded > 0 && !(e.hit.damage > 0)) {
        // Fully absorbed by a bonus shield: a muted glassy tap (a crack when it broke).
        this.play(e.hit.shield === 0 ? 'shield_break' : 'shield_hit');
        this.ctx.haptics.pulse('hit');
      } else {
        this.play(e.hit.zone === 'head' ? 'headshot' : 'hit');
        this.ctx.haptics.pulse('hit');
      }
    } else if (e.blocked) {
      const trackId = p?.trackId ?? this.trackForPlayer(e.blocked.targetId);
      this.fx.blocked(trackId, (e.blocked.anchor ? wireAnchor(e.blocked.anchor, this.viewMirrored) : null) ?? p?.anchor ?? null);
      this.play('blocked');
    }
  }

  private onOtherShot(e: ShotEvent, myId: string | null): void {
    const shooter = this.who(e.shooterId);
    const shooterTrack = this.trackForPlayer(e.shooterId);
    let audible = false;
    if (shooterTrack !== null) {
      this.fx.remoteFire(shooterTrack, shooter.color);
      audible = true;
    }
    if (e.hit) {
      const shielded = e.hit.shielded ?? 0;
      if (myId !== null && e.hit.targetId === myId) {
        audible = true;
        this.onHurt(shooter, e.hit.damage, e.hit.killed, shielded, e.hit.shield === 0);
      } else {
        const tt = this.trackForPlayer(e.hit.targetId);
        if (tt !== null) {
          // Wire anchors are camera-frame oriented: convert to this phone's screen orientation (ADR-0024).
          const anchor = e.hit.anchor ? wireAnchor(e.hit.anchor, this.viewMirrored) : null;
          if (shielded > 0) this.fx.shieldHit(tt, anchor, shielded, e.hit.shield === 0);
          if (e.hit.damage > 0 || e.hit.killed || shielded === 0) this.fx.remoteImpact(tt, anchor, e.hit.zone, shooter.color, e.hit.killed);
          audible = true;
        }
      }
    }
    if (audible) this.play('remote_shot', 0.8);
  }

  private onHurt(shooter: { name: string; color: string }, damage: number, killed: boolean, shielded = 0, shieldBroke = false): void {
    const now = performance.now();
    // A hit the bonus shield took entirely: a soft pearl edge flash instead of the red damage effects.
    if (damage > 0 || killed) this.fx.damageTaken(damage, shooter.color);
    if (shielded > 0) this.fx.shieldTaken(shielded);
    this.hud.addHitNotice(shooter.name, shooter.color, damage, now, shielded);
    if (killed) {
      this.play('death');
      if (!this.paused) this.ctx.haptics.pulse('death');
      this.die(shooter);
    } else if (shielded > 0 && !(damage > 0)) {
      this.play(shieldBroke ? 'shield_break' : 'shield_hit');
      if (!this.paused) this.ctx.haptics.pulse('shield');
    } else {
      this.play('hurt');
      if (!this.paused) this.ctx.haptics.pulse('hurt');
    }
  }

  // =========================================================================================================
  // Bonus targets (ADR-0034)
  // =========================================================================================================

  /** Bonus targets are on (room setting online, practice option offline). */
  private bonusesOn(): boolean {
    if (this.practice) return this.practice.bonusesEnabled;
    return !!this.ctx.store.room?.settings.bonuses;
  }

  /** Effects of bonus / reward messages (the state itself lives in the store / practice authority). */
  private onBonusMessage(m: BonusMessage): void {
    const now = performance.now();
    const myId = this.myId();
    switch (m.t) {
      case 'bonus_spawn':
        // The target itself is placed by the next frame (stepBonus, after updateView refreshed the camera heading):
        // spawning here would use the heading of the last frame that needed it, possibly many seconds old.
        this.play('bonus_spawn', 0.8);
        if (!this.paused) this.ctx.haptics.pulse('bonus');
        break;
      case 'bonus_end':
        if (this.bonusField.active && this.bonusField.id === m.id) {
          if (m.reason === 'expired') this.startFizzle(now);
          else this.clearBonus();
        }
        break;
      case 'bonus_claimed': {
        if (m.playerId !== myId) break; // others: shown by their nameplate (no kill-feed rows, A11)
        if (this.bonusField.active && this.bonusField.id === m.id) {
          const v = this.bonusVisual;
          if (this.bonusOnScreen) this.fx.bonusClaimed(v.x, v.y, v.size);
          this.clearBonus();
        }
        const serverNow = this.serverNow();
        const r = m.reward;
        const kind = r.kind === 'shield' ? 'shield' : 'reward';
        this.hud.addRewardNotice(rewardText(r, m.points, serverNow), kind, now);
        this.play('bonus_claim');
        if (!this.paused) this.ctx.haptics.pulse('bonus');
        if (r.kind === 'weapon') {
          const untilLocal = now + (r.until - serverNow);
          this.specialSeededUntil = r.until;
          this.handleWeaponEvents(this.weapon.grantSpecial(r.weapon, r.charges, untilLocal, now), now);
          this.play('shot_nova', 0.35);
        } else if (r.kind === 'shield') {
          this.play('shield_up');
          if (this.practice) this.hud.addRewardNotice(practiceShieldNote(r.max), 'shield', now);
        } else {
          this.play('heal');
        }
        this.hudDirty = true;
        break;
      }
      case 'reward_end':
        if (m.playerId !== myId) break;
        if (m.kind === 'weapon') {
          this.handleWeaponEvents(this.weapon.endSpecial(now), now);
        } else {
          this.play('reward_end', 0.7);
          if (m.reason === 'depleted') this.hud.addRewardNotice('◇ SHIELD BROKEN', 'end', now);
        }
        this.hudDirty = true;
        break;
    }
  }

  /** Follows the authority's bonus (spawned while another screen was shown, or withdrawn by a death). */
  private syncBonus(b: ActiveBonus | null, serverNow: number): void {
    const f = this.bonusField;
    if (!b) {
      if (f.active && this.bonusVisual.state !== 'fizzle') this.clearBonus();
      return;
    }
    if ((f.active && f.id === b.id) || this.claims.isDone(b.id)) return;
    f.spawn(b.id, b.spawnAt, b.expiresAt, this.droneWorld ? 'world' : 'screen', this.droneView.headingAz, this.droneView.headingEl, this.width, this.height, serverNow);
    this.bonusVisual.state = 'idle';
    this.bonusVisual.fizzle = 0;
    this.claims.begin(b.id);
  }

  private startFizzle(now: number): void {
    if (!this.bonusField.active) return;
    this.bonusVisual.state = 'fizzle';
    this.fizzleStart = now;
    this.claims.end(this.bonusField.id);
    this.play('bonus_fizzle', 0.8);
  }

  private clearBonus(): void {
    if (this.bonusField.active) this.claims.end(this.bonusField.id);
    this.bonusField.clear();
    this.bonusVisual.active = false;
    this.bonusVisual.state = 'idle';
    this.bonusVisual.aimed = false;
    this.bonusPointer.active = false;
    this.bonusOnScreen = false;
    this.bonusAim = false;
  }

  /**
   * Places the bonus target for this frame (after people and drones are known): world mode through the camera
   * pose, screen mode clear of people's boxes; an edge chevron while it is off screen. No allocation.
   */
  private stepBonus(now: number, W: number, H: number, serverNow: number): void {
    this.syncBonus(this.authority.bonus(), serverNow);
    const f = this.bonusField;
    const v = this.bonusVisual;
    const ptr = this.bonusPointer;
    ptr.active = false;
    this.bonusOnScreen = false;
    if (!f.active) {
      v.active = false;
      return;
    }
    if (v.state === 'fizzle') {
      v.fizzle = Math.min(1, (now - this.fizzleStart) / BONUS_FIZZLE_MS);
      if (v.fizzle >= 1) {
        this.clearBonus();
        return;
      }
    } else if (serverNow >= f.expiresAt) {
      // Local hide at the expiry even if bonus_end is late.
      this.startFizzle(now);
    }
    const claim = this.claims.step(now);
    if (claim === 'retry' && v.state === 'claiming') v.state = 'idle';
    // Every claim went unanswered (rate limit, a skewed clock, packet loss): end it here rather than keep a gold
    // lock on a target this client will never claim.
    else if (claim === 'exhausted' && v.state !== 'fizzle') this.startFizzle(now);
    if (v.state !== 'fizzle') f.setMode(this.droneWorld ? 'world' : 'screen', serverNow, this.droneView.headingAz, this.droneView.headingEl);
    // People's boxes (not drones) for the screen-mode repulsion.
    const avoid = this.avoid;
    avoid.count = 0;
    for (let i = 0; i < this.targets.length; i++) {
      const t = this.targets[i];
      if (t.drone) continue;
      const b = t.body.bounds;
      pushAvoidBox(avoid, b.x, b.y, b.w, b.h);
    }
    const dt = this.lastStepAt > 0 ? Math.min(0.05, Math.max(0, (now - this.lastStepAt) / 1000)) : 0;
    f.update(serverNow, dt, W, H, avoid, this.reducedMotion);
    let x: number;
    let y: number;
    let size: number;
    if (f.mode === 'world') {
      dirFromAzEl(f.az, f.el, this.droneDir);
      const inFront = project(this.basis, this.droneDir, this.droneFocal, W / 2, H / 2, this.proj);
      size = inFront ? Math.min(220, Math.max(28, (2 * this.droneFocal * BONUS_RADIUS_M) / (f.dist * Math.max(0.05, this.proj.depth)))) : 0;
      x = this.proj.x;
      y = this.proj.y;
      const m = size * 0.5;
      this.bonusOnScreen = inFront && x >= -m && x <= W + m && y >= -m && y <= H + m;
      if (!this.bonusOnScreen && v.state !== 'fizzle') {
        toCamera(this.basis, this.droneDir, this.droneCam);
        edgePointer(this.droneCam.x, -this.droneCam.y, W, H, 28, ptr);
        ptr.alpha = 0.95;
        ptr.progress = f.life(serverNow);
      }
    } else {
      x = f.x;
      y = f.y;
      size = f.size(W, H, 1);
      this.bonusOnScreen = true;
    }
    v.active = this.bonusOnScreen;
    v.x = x;
    v.y = y;
    v.size = size;
    v.warp = f.warp(serverNow);
    v.life = f.life(serverNow);
    v.spin = this.reducedMotion ? 0 : (now / 1000) * BONUS_SPIN;
  }

  /** Decides whether the crosshair is on the bonus target (A7: a person always wins). Call after pickAimedTarget. */
  private aimBonus(W: number, H: number, serverNow: number, tol: number): void {
    const f = this.bonusField;
    const v = this.bonusVisual;
    let dist: number | null = null;
    if (f.active && this.bonusOnScreen && v.state !== 'fizzle' && f.hittable(serverNow) && !this.dead) {
      dist = bonusDistance(v.x, v.y, v.size, W / 2, H / 2);
    }
    // Public place: somebody without a name and without a question is no target, so they do not stand in the way.
    const t = this.aim ? this.targets[this.aim.index] : null;
    const person = this.aim && t && (this.place !== 'public' || t.label || this.identity.candidate(t.trackId) !== null) ? this.aim.hit.distance : null;
    this.bonusAim = bonusWinsAim(dist, tol, person);
    v.aimed = this.bonusAim;
  }

  /** A shot at the bonus target: the claim (one in flight per id, at most BONUS_CLAIM_TRIES). */
  private claimBonus(seq: number, weapon: AnyWeaponId, now: number): boolean {
    const f = this.bonusField;
    if (!f.active || !this.claims.canClaim(f.id)) return false;
    this.authority.sendShot(seq, weapon, null, f.id);
    this.claims.sent(now);
    this.bonusVisual.state = 'claiming';
    return true;
  }

  private onRespawn(e: RespawnEvent): void {
    if (e.playerId === this.myId()) this.respawnLocal();
    this.hudDirty = true;
  }

  private die(killer: { name: string; color: string } | null): void {
    if (killer) this.killer = killer;
    if (this.dead) return;
    this.dead = true;
    this.fx.death();
    this.handleWeaponEvents(this.weapon.setAlive(false, performance.now()), performance.now());
    this.setZoom(1);
    this.releaseTriggers();
    this.hudDirty = true;
  }

  private respawnLocal(): void {
    if (!this.dead) return;
    this.dead = false;
    this.killer = null;
    this.fx.respawn();
    this.play('respawn');
    this.handleWeaponEvents(this.weapon.setAlive(true, performance.now()), performance.now());
    this.hud.setDeath(null);
    this.hudDirty = true;
  }

  /**
   * Online: a bonus weapon the server still holds (claimed before this screen mounted: reload / resume within the
   * grace, back from Calibrate) is given to the fresh weapon state once, with the snapshot's charges and time left.
   */
  private syncSpecial(me: PlayerState | null, room: RoomSnapshot | null, serverNow: number, now: number): void {
    if (!me) return;
    const sp = specialToResume(me.special, me.alive && !this.dead, room ? room.phase : null, this.weapon.specialWeapon !== null, this.specialSeededUntil, serverNow);
    if (!sp || !isBonusWeaponId(sp.weapon)) return;
    this.specialSeededUntil = sp.until;
    this.handleWeaponEvents(this.weapon.grantSpecial(sp.weapon, sp.charges, now + (sp.until - serverNow), now), now);
    this.hudDirty = true;
  }

  /** Online: keeps local death state in line with the room snapshot (missed events, reconnects). */
  private syncSelf(): void {
    const me = this.me();
    if (!me) return;
    if (!me.alive && !this.dead) this.die(null);
    else if (me.alive && this.dead) this.respawnLocal();
  }

  private onPhaseChange(prev: string | null, next: string | null, now: number): void {
    if (next === 'countdown') {
      // A new match: fresh weapons, no stale shots or effects.
      this.pending.clear();
      this.fx.clear();
      this.clearBonus();
      this.weapon.refill();
      this.setZoom(1);
      this.hitsConfirmed = 0;
      this.lastCountdown = null;
      this.hud.setCenterMessage(null);
      this.hud.clearTransient();
    } else if (next === 'playing') {
      if (prev === 'countdown') {
        if (this.lastCountdown !== 'GO') this.play('go');
        this.lastCountdown = 'GO';
        this.goUntil = now + GO_SHOW_MS;
      }
      this.hud.setCenterMessage(null);
    } else if (next === 'ended') {
      this.releaseTriggers();
      this.setZoom(1);
      this.clearBonus();
      this.handleWeaponEvents(this.weapon.endSpecial(now), now);
      this.hud.setCenterMessage('MATCH OVER');
    } else {
      this.hud.setCenterMessage(null);
    }
  }

  // =========================================================================================================
  // Controls
  // =========================================================================================================

  private firingAllowed(): boolean {
    if (this.dead || this.paused || this.menu.isOpen || this.confirm.isOpen || this.ctx.orientation.blocked) return false;
    if (this.practice) return true;
    const room = this.ctx.store.room;
    const me = this.ctx.store.me();
    return !!room && room.phase === 'playing' && this.ctx.conn.status === 'open' && !!me && me.alive;
  }

  private fireDown(): void {
    if (this.disposed || this.menu.isOpen || this.confirm.isOpen || this.ctx.orientation.blocked) return;
    const now = performance.now();
    // The one place every way to fire goes through (button, mouse, keyboard). The trigger stays up: holding does not shoot.
    const person = this.prompt.press(now);
    if (person) {
      this.confirmPerson(person);
      return;
    }
    this.weapon.setEnabled(this.firingAllowed());
    this.handleWeaponEvents(this.weapon.pressTrigger(now), now);
  }

  private fireUp(): void {
    this.prompt.release(performance.now());
    this.weapon.releaseTrigger();
  }

  private releaseTriggers(): void {
    this.weapon.releaseTrigger();
    this.hud?.releaseFire();
    if (this.keyFiring) {
      this.keyFiring = false;
      this.hud?.setFirePressed(false);
    }
  }

  private reloadPressed(): void {
    if (this.dead) return;
    const now = performance.now();
    this.handleWeaponEvents(this.weapon.reload(now), now);
  }

  private switchPressed(): void {
    if (this.dead) return;
    const now = performance.now();
    this.handleWeaponEvents(this.weapon.switchTo(undefined, now), now);
  }

  private scopePressed(): void {
    if (this.dead) return;
    const target = this.zoom > 1.001 ? 1 : weaponDef(this.weapon.weapon).zoom;
    this.setZoom(target);
    this.play('ui_tap', 0.6);
  }

  private setZoom(z: number): void {
    if (this.zoom === z) return;
    this.zoom = z;
    this.hudDirty = true;
  }

  private handleWeaponEvents(events: WeaponEvent[], now: number): void {
    for (const e of events) {
      switch (e.type) {
        case 'shot':
          this.fireShot(e.weapon, now);
          break;
        case 'empty':
          this.play('empty');
          break;
        case 'reload_start':
          this.fx.reload(e.weapon, e.durationMs);
          this.play('reload');
          this.reloadId++;
          this.reloadStart = now;
          this.reloadDuration = e.durationMs;
          break;
        case 'switch_start':
          this.fx.switchWeapon(e.to);
          this.play('switch');
          this.setZoom(1);
          break;
        case 'special_end':
          // The bonus weapon ran out / expired: a soft blip, the panel cross-fades back (death has its own sound).
          if (!this.dead) this.play('reward_end', 0.7);
          break;
        case 'reload_done':
        case 'reload_cancel':
        case 'switch_done':
          break;
      }
    }
    if (events.length > 0) this.hudDirty = true;
  }

  private fireShot(weapon: AnyWeaponId, now: number): void {
    if (this.bonusAim) {
      // The crosshair is on the bonus target: this shot is a claim (or a plain miss while a claim is in flight).
      const seq = ++this.seq;
      this.pending.set(seq, { weapon, trackId: null, targetId: null, zone: null, anchor: null, at: now });
      if (!this.claimBonus(seq, weapon, now)) this.authority.sendShot(seq, weapon, null);
      this.fx.fire(weapon, { x: this.width / 2, y: this.height / 2 }, null, this.myColor());
      this.play(`shot_${weapon}` as SfxName);
      this.ctx.haptics.pulse('shot');
      this.lastShotSeq = seq;
      this.shotsFired++;
      this.hudDirty = true;
      return;
    }
    const aim = this.aim;
    const target = aim ? this.targets[aim.index] : undefined;
    const label = target?.label ?? null;
    const claim = buildShotClaim(aim, label);
    const seq = ++this.seq;
    const localHit: LocalHitInfo | null =
      claim && target && aim ? { trackId: target.trackId, anchor: claim.anchor ?? aim.hit.anchor, zone: claim.zone } : null;
    this.pending.set(seq, {
      weapon,
      trackId: target ? target.trackId : null,
      targetId: claim ? claim.targetId : null,
      zone: claim ? claim.zone : null,
      anchor: localHit ? localHit.anchor : null,
      at: now,
    });
    if (this.pending.size > MAX_PENDING) {
      const oldest = this.pending.keys().next().value;
      if (oldest !== undefined) this.pending.delete(oldest);
    }
    // Anchors go over the wire in camera-frame orientation (ADR-0024); locally they stay screen-relative.
    this.authority.sendShot(seq, weapon, claim && claim.anchor ? { ...claim, anchor: wireAnchor(claim.anchor, this.viewMirrored) } : claim);
    this.fx.fire(weapon, { x: this.width / 2, y: this.height / 2 }, localHit, this.myColor());
    this.play(`shot_${weapon}` as SfxName);
    this.ctx.haptics.pulse('shot');
    this.lastShotSeq = seq;
    this.shotsFired++;
    this.hudDirty = true;
  }

  private play(name: SfxName, volume?: number): void {
    // Hidden page (app in the background): shot events keep arriving, but nothing may sound over other apps.
    if (this.paused) return;
    this.ctx.sfx.play(name, volume !== undefined ? { volume } : undefined);
  }

  // =========================================================================================================
  // Menu
  // =========================================================================================================

  private openMenu(): void {
    if (this.disposed) return;
    this.releaseTriggers();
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
    if (this.practice) {
      if (this.drones && this.droneWorld) {
        items.push({
          id: 'recenter',
          label: 'Recenter targets',
          onSelect: () => {
            this.closeMenu();
            this.recenterDrones();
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
    if (this.practice) this.exitPractice();
    else void this.leaveMatch();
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
    this.frames++;
    const cam = this.ctx.camera;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (dpr !== this.dpr) {
      this.dpr = dpr;
      this.sizeDirty = true;
    }
    if (this.sizeDirty) {
      this.sizeDirty = false;
      this.fx.resize(this.width, this.height, this.dpr);
      this.fx.prepare(this.myColor(), this.drones ? DRONE_COLOR : null);
      this.root.dataset.orient = this.width > this.height ? 'landscape' : 'portrait';
      this.hudDirty = true;
    }
    const W = this.width;
    const H = this.height;

    // Camera health: restart a camera whose track ended while we were visible (e.g. taken by another app).
    if (this.cameraState === 'ok' && !cam.active && now >= this.cameraCheckAt) {
      this.cameraCheckAt = now + 2000;
      void this.startCamera();
    }

    // Viewport, video zoom / mirror, detection crop.
    const mirror = cam.facing === 'user';
    this.viewMirrored = mirror;
    this.viewport.configure({ screenW: W, screenH: H, videoW: cam.videoWidth, videoH: cam.videoHeight, zoom: this.zoom, mirror });
    const transform = `scale(${this.zoom})${mirror ? ' scaleX(-1)' : ''}`;
    if (transform !== this.appliedTransform) {
      cam.video.style.transform = transform;
      this.appliedTransform = transform;
    }
    if (this.pipeline && this.pipelineRunning) {
      const crop = this.zoom > 1.001 && cam.videoWidth > 0 ? this.viewport.visibleCrop() : FULL_FRAME;
      if (!sameCrop(crop, this.appliedCrop)) {
        this.pipeline.setCrop(crop);
        this.appliedCrop = crop;
      }
    }

    // Tracks → identities → bodies + labels.
    const serverNow = this.serverNow();
    const tracks = this.tracker.tracks(now);
    this.lastTracks = tracks;
    const room = this.room();
    const me = this.me();
    const myId = this.myId();
    if (this.practice) this.practice.syncTracks(tracks);
    else {
      if (this.place === 'public') this.movement?.step(now);
      this.identity.update(tracks, this.candidates, now);
    }
    this.buildTargets(tracks, room, me, myId, serverNow);
    // Whenever bonuses are on (not only while a target is live): a new target is placed beside the current heading.
    if (this.drones || this.bonusesOn()) this.updateView(now, W, H);
    if (this.drones) this.stepDrones(now, W, H, serverNow);
    this.stepBonus(now, W, H, serverNow);
    this.lastStepAt = now;

    // Aim (a person or drone always wins over the bonus target, A7).
    const tol = aimTolerancePx(this.weapon.weapon, W, H);
    this.aim = pickAimedTarget(this.bodies, { x: W / 2, y: H / 2 }, tol, this.layers);
    this.aimBonus(W, H, serverNow, tol);
    if (this.aim && !this.bonusAim) this.targets[this.aim.index].aimed = true;
    this.updatePrompt(now, room);

    // Authority + self state.
    if (this.practice) this.practice.update();
    else {
      this.syncSelf();
      this.syncSpecial(me, room, serverNow, now);
      const phase = room ? room.phase : null;
      if (phase !== this.prevPhase) {
        const prev = this.prevPhase;
        this.prevPhase = phase;
        this.onPhaseChange(prev, phase, now);
      }
      this.updateCountdown(room, serverNow, now);
    }

    // Weapon (automatic fire, buffered presses, timers).
    const allowed = this.firingAllowed();
    this.weapon.setEnabled(allowed);
    this.handleWeaponEvents(this.weapon.update(now), now);

    // Effects.
    const hs = this.hudState;
    const aimedLabel = this.aim ? this.targets[this.aim.index].label : null;
    hs.crosshair = this.dead ? 'idle' : this.bonusAim ? 'bonus' : crosshairState(!!this.aim, aimedLabel, this.place ?? undefined);
    hs.weapon = this.weapon.weapon;
    hs.zoom = this.zoom;
    hs.reloading = this.weapon.reloadProgress(now);
    hs.switching = this.weapon.switchProgress(now);
    const maxHealth = room ? room.settings.maxHealth : 100;
    const health = me ? me.health : maxHealth;
    hs.lowHealth = me ? lowHealthIntensity(health, maxHealth, me.alive) : 0;
    hs.dead = this.dead;
    hs.protected = !!me && me.alive && me.protectedUntil !== null && me.protectedUntil > serverNow;
    hs.showSkeleton = this.ctx.settings.showSkeleton;
    hs.showWeapon = true;
    hs.leftHanded = this.ctx.settings.leftHanded;
    hs.pointers = this.pointers;
    hs.bonus = this.bonusVisual;
    hs.shield = this.myShieldLife(me, serverNow);
    hs.reducedMotion = this.reducedMotion;
    this.fx.render(now, this.visibleTargets(), hs);

    // Low-health heartbeat (only touch the audio graph when the intensity changes noticeably).
    const lh = hs.lowHealth;
    if (Math.abs(lh - this.lastHeartbeat) > 0.05 || (lh === 0) !== (this.lastHeartbeat === 0)) {
      this.ctx.sfx.setHeartbeat(lh);
      this.lastHeartbeat = lh;
    }

    // DOM HUD at ≤ 10 Hz (or right after events).
    if (this.hudDirty || now - this.lastHudAt >= HUD_INTERVAL_MS) {
      this.hudDirty = false;
      this.lastHudAt = now;
      this.hud.update(this.buildHudView(now, serverNow, room, me, allowed));
      if (this.drones) this.hud.setMotion(this.motionView(now));
      this.hud.tick(now);
      this.updateDeathOverlay(room, me, serverNow);
    }

    if (now - this.lastPruneAt > 1000) {
      this.lastPruneAt = now;
      for (const [seq, p] of this.pending) if (now - p.at > PENDING_TTL_MS) this.pending.delete(seq);
    }
  }

  /** A stranger must not see a frame, a name or an effect on somebody else's screen: people without a name are left out. */
  private visibleTargets(): RenderTarget[] {
    if (this.place !== 'public') return this.targets;
    this.drawn.length = 0;
    for (const t of this.targets) if (t.label) this.drawn.push(t);
    return this.drawn;
  }

  private buildTargets(
    tracks: Track[],
    room: RoomSnapshot | null,
    me: PlayerState | null,
    myId: string | null,
    serverNow: number,
  ): void {
    const frame = this.frames;
    this.targets.length = 0;
    this.bodies.length = 0;
    this.layers.length = 0;
    for (const t of tracks) {
      const body = buildBody(t.landmarks, this.viewport);
      if (!body) continue;
      let slot = this.slots.get(t.id);
      if (!slot) {
        const label = dummyLabel({ playerId: '', name: '', color: '#FFFFFF', health: 0, maxHealth: 1, alive: true, respawnAt: null }, 0);
        slot = { target: { trackId: t.id, body, alpha: 1, label: null, aimed: false }, label, playerId: null, confidence: 0, frame };
        this.slots.set(t.id, slot);
      }
      slot.frame = frame;
      let label: TargetLabel | null = null;
      if (this.practice) {
        const dmy = this.practice.dummyForTrack(t.id);
        if (dmy) label = dummyLabel(dmy, serverNow, slot.label);
        slot.playerId = dmy ? dmy.playerId : null;
        slot.confidence = dmy ? 1 : 0;
      } else {
        const player = playerForIdentity(t.identity.playerId, myId, room);
        if (player && room) label = playerLabel(player, room, me, t.identity.confidence, serverNow, slot.label);
        slot.playerId = player ? player.id : null;
        slot.confidence = player ? t.identity.confidence : 0;
      }
      const target = slot.target;
      target.body = body;
      target.alpha = t.alpha;
      target.label = label;
      target.aimed = false;
      this.targets.push(target);
      this.bodies.push(body);
      this.layers.push(0);
    }
    // Forget slots of tracks that are gone.
    if (this.slots.size > this.targets.length) {
      for (const [id, slot] of this.slots) if (slot.frame !== frame) this.slots.delete(id);
    }
  }

  // =========================================================================================================
  // Practice drones (ADR-0031)
  // =========================================================================================================

  /** Registers the drones as virtual dummies and allocates their render data. */
  private setupDrones(practice: PracticeAuthority): void {
    const opts = (hookHost().__neontag?.practiceOptions ?? null) as PracticeTestOptions | null;
    this.fovDeg = resolveFov(opts?.fov);
    const count = typeof opts?.drones === 'number' && Number.isFinite(opts.drones) ? Math.max(0, Math.floor(opts.drones)) : DRONE_COUNT;
    if (count === 0) return;
    const field = new DroneField({
      count,
      seed: typeof opts?.seed === 'number' ? opts.seed : undefined,
      rejectSpawn: (az, el) => this.spawnCoversPerson(az, el),
    });
    this.drones = field;
    for (const d of field.drones) {
      const dmy = practice.addVirtual(d.playerId, d.name, DRONE_COLOR, DRONE_MAX_HEALTH);
      const body = createDroneBody();
      const label = dummyLabel(dmy, 0);
      const visual: DroneVisual = { bank: 0, warp: 0, damage: 0 };
      const pointer = createPointer();
      pointer.color = DRONE_COLOR;
      this.droneSlots.push({
        body,
        label,
        visual,
        pointer,
        target: { trackId: DRONE_TRACK_BASE + d.slot * 4096, body, alpha: 1, label, aimed: false, drone: visual },
        onScreen: false,
        x: 0,
        y: 0,
        size: 0,
      });
      this.droneAlive.push(true);
      this.pointers.push(pointer);
    }
    // Android / desktop: listen right away (no permission needed). iOS asked from the Practice tap already.
    this.startMotion();
  }

  private startMotion(): void {
    if (this.motionStarted) return;
    this.motionStarted = true;
    this.ctx.motion.start();
  }

  /**
   * Camera pose and projection for world-locked drones and the bonus target (motion sensors, or the fixed basis):
   * sets basis, droneWorld, droneFocal and droneView. No allocation.
   */
  private updateView(now: number, W: number, H: number): void {
    const cam = this.ctx.camera;
    const motion = this.ctx.motion;

    // Camera pose.
    const angle = motion.screenAngle();
    if (angle !== this.lastScreenAngle) {
      if (this.lastScreenAngle >= 0) this.dronesHiddenUntil = now + ROTATE_HIDE_MS;
      this.lastScreenAngle = angle;
    }
    const world = cam.facing === 'environment' && motion.state === 'active' && motion.readPose(now - CAMERA_LATENCY_MS, this.poseQ);
    if (world) cameraBasis(this.poseQ, angle, this.basis);
    else fixedBasis(this.basis);
    this.droneWorld = world;

    // Projection (the focal length includes the cover scale and the scope zoom).
    const cfg = this.viewport.config;
    const f = focalPx(cfg.videoW, cfg.videoH, this.viewport.pxPerVideoPx, this.fovDeg);
    this.droneFocal = f;
    const f1 = f / Math.max(1, cfg.zoom);
    const view = this.droneView;
    view.world = world;
    view.headingAz = world ? azimuthOf(this.basis.fwd) : 0;
    view.headingEl = world ? elevationOf(this.basis.fwd) : 0;
    view.basis = this.basis; // a frame change keeps drones where they are on screen (roll and pitch included)
    view.halfX = (Math.atan(W / 2 / f1) * 180) / Math.PI;
    view.halfY = (Math.atan(H / 2 / f1) * 180) / Math.PI;
  }

  /**
   * Places the drones for this frame: camera pose (motion sensors, or the fixed basis) → projection → synthetic
   * bodies appended to targets / bodies, or edge pointers for drones outside the view.
   */
  private stepDrones(now: number, W: number, H: number, serverNow: number): void {
    const field = this.drones;
    const practice = this.practice;
    if (!field || !practice) return;
    const f = this.droneFocal;
    const view = this.droneView;

    // Simulation follows the authority (alive / dead / revived).
    for (let i = 0; i < field.drones.length; i++) {
      const dmy = practice.dummy(field.drones[i].playerId);
      this.droneAlive[i] = !!dmy && dmy.alive;
    }
    field.setKills(practice.stats.kills);
    field.update(now, view, this.droneAlive);

    const hidden = now < this.dronesHiddenUntil;
    const firstDrone = this.targets.length;
    const cx = W / 2;
    const cy = H / 2;
    let anyOnScreen = false;
    for (let i = 0; i < field.drones.length; i++) {
      const d = field.drones[i];
      const slot = this.droneSlots[i];
      slot.onScreen = false;
      slot.pointer.active = false;
      if (d.state === 'destroyed' || hidden) continue;
      const pose = field.poseAt(i, now, this.dronePose);
      dirFromAzEl(pose.az, pose.el, this.droneDir);
      const inFront = project(this.basis, this.droneDir, f, cx, cy, this.proj);
      let size = 0;
      if (inFront) {
        size = Math.min(480, Math.max(16, (2 * f * DRONE_RADIUS_M) / (pose.dist * this.proj.depth)));
        const m = size * 0.5;
        slot.onScreen = this.proj.x >= -m && this.proj.x <= W + m && this.proj.y >= -m && this.proj.y <= H + m;
      }
      if (!slot.onScreen) {
        toCamera(this.basis, this.droneDir, this.droneCam);
        edgePointer(this.droneCam.x, -this.droneCam.y, W, H, 28, slot.pointer);
        slot.pointer.alpha = d.state === 'warping' ? 0.5 : 0.95;
        continue;
      }
      anyOnScreen = true;
      slot.x = this.proj.x;
      slot.y = this.proj.y;
      slot.size = size;
      buildDroneBody(this.proj.x, this.proj.y, size, pose.bank, slot.body);
      const dmy = practice.dummy(d.playerId);
      if (dmy) dummyLabel(dmy, serverNow, slot.label);
      const v = slot.visual;
      v.bank = pose.bank;
      v.warp = pose.warp;
      v.damage = dmy ? 1 - dmy.health / Math.max(1, dmy.maxHealth) : 0;
      const t = slot.target;
      t.trackId = DRONE_TRACK_BASE + d.slot * 4096 + (d.life % 4096);
      t.body = slot.body;
      t.alpha = 1;
      t.label = slot.label;
      t.aimed = false;
      // Drawn from the start of the warp-in, hittable only once it is mostly there (the sprite grows from ~1 %).
      const first = this.targets.length;
      this.targets.push(t);
      this.bodies.push(isDroneHittable(pose) ? slot.body : null);
      this.layers.push(1);
      // Keep the drones in ascending size order: the renderer draws them in target order, so the nearest (largest)
      // is drawn on top, as pickAimedTarget's tie-break assumes. Insertion step, no allocation (≤ 8 drones).
      for (let j = first; j > firstDrone && sizeOf(this.targets[j - 1]) > size; j--) {
        this.targets[j] = this.targets[j - 1];
        this.bodies[j] = this.bodies[j - 1];
        this.targets[j - 1] = t;
        this.bodies[j - 1] = isDroneHittable(pose) ? slot.body : null;
      }
    }
    if (anyOnScreen || !this.droneWorld) this.lastDroneSeenAt = now;
  }

  /** Spawn filter: a drone at (az, el) would cover a real person in view (people stay shootable). */
  private spawnCoversPerson(az: number, el: number): boolean {
    if (this.targets.length === 0) return false;
    dirFromAzEl(az, el, this.droneDir);
    const W = this.width;
    const H = this.height;
    if (!project(this.basis, this.droneDir, this.droneFocal, W / 2, H / 2, this.proj)) return false;
    const x = this.proj.x;
    const y = this.proj.y;
    for (const t of this.targets) {
      if (t.drone) continue;
      const b = t.body.bounds;
      if (x >= b.x - 20 && x <= b.x + b.w + 20 && y >= b.y - 20 && y <= b.y + b.h + 20) return true;
    }
    return false;
  }

  /** The practice motion chip: ask for the sensor (user gesture) or, in world mode, bring the drones back. */
  private motionTapped(): void {
    if (this.droneWorld) {
      this.recenterDrones();
      return;
    }
    // iOS: requestPermission() must run inside this tap; request() calls it first thing.
    this.ctx.motion
      .request()
      .then(() => {
        this.hudDirty = true;
      })
      .catch(() => undefined);
    this.hudDirty = true;
  }

  /** Turns the drone group so it is centred in front of the camera again (world mode). */
  private recenterDrones(): void {
    if (!this.drones || !this.droneWorld) return;
    this.drones.recenter(this.droneView.headingAz, this.droneView.headingEl);
    this.lastDroneSeenAt = performance.now();
    this.play('ui_tap', 0.6);
    this.hudDirty = true;
  }

  private practiceMotion(): GameDebugState['practiceMotion'] {
    if (!this.drones) return null;
    if (this.droneWorld) return 'motion';
    if (this.ctx.camera.facing === 'user') return 'fallback';
    const st = this.ctx.motion.state;
    if (st === 'denied') return this.touchDevice ? 'denied' : 'fallback';
    if (st === 'pending' || st === 'idle') return 'pending';
    return 'fallback';
  }

  private motionView(now: number): MotionHudView {
    const none: MotionHudView = { chip: null, chipMuted: false, recenter: false };
    if (!this.drones) return none;
    if (this.droneWorld) {
      const lost = now - this.lastDroneSeenAt > LOST_HINT_MS;
      return { chip: lost ? 'TARGETS ARE AROUND YOU · TAP TO BRING THEM BACK' : null, chipMuted: false, recenter: true };
    }
    if (this.ctx.camera.facing === 'user') return none;
    const m = this.ctx.motion;
    const st = m.state;
    if (st === 'denied') {
      if (!this.touchDevice) return none;
      return { chip: 'MOTION BLOCKED · TARGETS MOVE ON SCREEN. TO ALLOW MOTION, CLOSE AND REOPEN THE APP', chipMuted: true, recenter: false };
    }
    if (m.needsGesture && (st !== 'pending' || now - this.mountedAt > MOTION_CHIP_DELAY_MS)) {
      return { chip: 'MOTION OFF · TAP TO ENABLE', chipMuted: false, recenter: false };
    }
    return none;
  }

  private updateCountdown(room: RoomSnapshot | null, serverNow: number, now: number): void {
    let text: string | null = null;
    if (room && room.phase === 'countdown' && room.phaseEndsAt !== null) {
      text = countdownText(room.phaseEndsAt - serverNow);
      if (text !== this.lastCountdown) {
        this.play(text === 'GO' ? 'go' : 'countdown');
        if (text === 'GO') this.goUntil = now + GO_SHOW_MS;
        this.lastCountdown = text;
      }
    } else if (now < this.goUntil) {
      text = 'GO';
    }
    const motion = this.place === 'public' ? this.ctx.motion.state : null;
    this.hud.setCountdown(text, motion === 'active' || motion === 'pending');
  }

  private updateDeathOverlay(room: RoomSnapshot | null, me: PlayerState | null, serverNow: number): void {
    if (!this.dead) {
      this.hud.setDeath(null);
      return;
    }
    const respawnInMs = me && me.respawnAt !== null ? Math.max(0, me.respawnAt - serverNow) : null;
    const total = (room ? room.settings.respawnSec : 5) * 1000;
    this.hud.setDeath({
      killerName: this.killer ? this.killer.name : null,
      killerColor: this.killer ? this.killer.color : null,
      respawnInMs,
      respawnTotalMs: total,
    });
  }

  private buildHudView(now: number, serverNow: number, room: RoomSnapshot | null, me: PlayerState | null, allowed: boolean): HudView {
    const w = this.weapon;
    const reloading = w.isReloading(now);
    let fireState: FireState = 'ready';
    if (this.dead) fireState = 'dead';
    else if (reloading) fireState = 'reloading';
    else if (w.isSwitching(now)) fireState = 'switching';
    else if (!allowed) fireState = 'locked';
    let timerMs: number | null = null;
    if (room) {
      if (room.phase === 'playing' && room.phaseEndsAt !== null) timerMs = room.phaseEndsAt - serverNow;
      else if (room.phase === 'countdown') timerMs = room.settings.durationSec * 1000;
      else if (room.phase === 'ended') timerMs = 0;
    }
    const teams = room && room.settings.mode === 'teams' ? (room.teamScores ?? [0, 0]) : null;
    const stats = this.practice ? this.practice.stats : null;
    const bonuses = this.bonusesOn();
    const rewards = this.myRewardState(me);
    const sh = rewards.shield;
    const shieldMs = sh && (me ? me.alive : true) ? sh.until - serverNow : 0;
    const sp = w.specialWeapon;
    const f = this.bonusField;
    const bonusTimer = f.active && !this.bonusOnScreen && this.bonusVisual.state !== 'fizzle' ? secondsLeft(f.expiresAt - serverNow) : null;
    return {
      health: me ? me.health : 100,
      maxHealth: room ? room.settings.maxHealth : 100,
      alive: me ? me.alive : true,
      protectedMs: me && me.alive && me.protectedUntil !== null ? Math.max(0, me.protectedUntil - serverNow) : 0,
      weapon: w.weapon,
      ammo: w.ammo(),
      magazine: w.magazine(),
      reload: reloading ? { id: this.reloadId, durationMs: this.reloadDuration, elapsedMs: now - this.reloadStart } : null,
      nextWeapon: w.nextWeapon(),
      zoom: this.zoom,
      scopeZoom: weaponDef(w.weapon).zoom,
      kills: me ? me.kills : 0,
      deaths: me ? me.deaths : 0,
      timerMs,
      teamScores: teams,
      myTeam: me ? me.team : null,
      pingMs: this.practice ? null : this.ctx.conn.rttMs,
      connectionLost: !this.practice && this.ctx.conn.status !== 'open',
      practice: stats ? { shots: stats.shots, hits: stats.hits, kills: stats.kills } : null,
      fireState,
      shield: sh && shieldMs > 0 && sh.hp > 0 ? { hp: sh.hp, max: sh.max, msLeft: shieldMs } : null,
      special: sp
        ? {
            weapon: sp.weapon,
            msLeft: Math.max(0, sp.until - now),
            totalMs: BONUS_WEAPONS[sp.weapon].durationMs,
            charges: w.ammo(sp.weapon),
            maxCharges: BONUS_WEAPONS[sp.weapon].charges,
            selected: w.weapon === sp.weapon,
          }
        : null,
      bonusPoints: bonuses ? rewards.bonusPoints : null,
      bonusTimer,
      teamPoints: room && room.settings.mode === 'teams' && room.teamPoints ? room.teamPoints : null,
      confirmName: this.playerName(this.prompt.current),
      confirmReady: this.promptReady,
      undoName: this.playerName(this.undo),
    };
  }

  /** The local player's bonus rewards: the room snapshot online, the practice authority offline. */
  private myRewardState(me: PlayerState | null): { shield: ShieldState | null; special: SpecialWeaponState | null; bonusPoints: number; bonusClaims: number } {
    if (this.practice) return this.practice.myRewards;
    return me ?? NO_REWARDS;
  }

  /** Life left 0..1 of the local player's bonus shield (pearl hairline), 0 = none. */
  private myShieldLife(me: PlayerState | null, serverNow: number): number {
    if (me && !me.alive) return 0;
    const sh = this.myRewardState(me).shield;
    if (!sh || sh.hp <= 0 || sh.until <= serverNow) return 0;
    return Math.min(1, (sh.until - serverNow) / SHIELD_MS);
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
    const centre = (): boolean => {
      if (!this.bonusField.active) return false;
      this.bonusField.centre();
      return true;
    };
    this.centerFn = centre;
    host.__neontag.centerBonus = centre;
    if (this.practice) {
      // Tuning on real phones: window.__neontag.setPracticeFov(deg) (also ?fov= in the URL).
      const setFov = (deg: number): void => {
        if (Number.isFinite(deg) && deg >= 20 && deg <= 130) this.fovDeg = deg;
      };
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
    const now = performance.now();
    const room = this.room();
    const me = this.me();
    const stats = this.pipeline ? this.pipeline.stats : { fps: 0, inferenceMs: 0, latencyMs: 0 };
    const tracks = this.lastTracks.map((t) => {
      const slot = this.slots.get(t.id);
      const target = slot && slot.frame === this.frames ? slot.target : null;
      let x: number;
      let y: number;
      if (target) {
        x = target.body.origin.x;
        y = target.body.origin.y;
      } else {
        const ls = t.landmarks[LM.LEFT_SHOULDER];
        const rs = t.landmarks[LM.RIGHT_SHOULDER];
        const p = this.viewport.toScreen({ x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 });
        x = p.x;
        y = p.y;
      }
      return {
        id: t.id,
        playerId: slot ? slot.playerId : this.practice ? null : t.identity.playerId,
        confidence: slot ? slot.confidence : t.identity.confidence,
        aimed: !!target && target.aimed,
        x: round1(x),
        y: round1(y),
      };
    });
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
      phase: this.practice ? 'practice' : room ? room.phase : null,
      myHealth: me ? me.health : this.practice ? 100 : 0,
      alive: this.practice ? true : !!me && me.alive,
      weapon: this.weapon.weapon,
      ammo: this.weapon.ammo(),
      tracks,
      lastShotSeq: this.lastShotSeq,
      hitsConfirmed: this.hitsConfirmed,
      visionFps: round1(stats.fps),
      inferenceMs: round1(stats.inferenceMs),
      delegate: this.visionInfo ? this.visionInfo.delegate : null,
      inWorker: this.visionInfo ? this.visionInfo.inWorker : null,
      mode: this.mode,
      myId: this.myId(),
      magazine: this.weapon.magazine(),
      reloading: this.weapon.isReloading(now),
      switching: this.weapon.isSwitching(now),
      zoom: this.zoom,
      shotsFired: this.shotsFired,
      pendingShots: this.pending.size,
      kills: me ? me.kills : (this.practice?.stats.kills ?? 0),
      deaths: me ? me.deaths : 0,
      countdown: this.lastCountdown !== null && room?.phase === 'countdown' ? this.lastCountdown : null,
      overlay,
      errorKind: this.error.kind,
      firingAllowed: this.firingAllowed(),
      inputBlocked: this.ctx.orientation.blocked,
      connection: this.practice ? 'practice' : this.ctx.conn.status,
      frames: this.frames,
      detections: this.detections,
      renderErrors: this.renderErrors,
      screen: { w: this.width, h: this.height },
      targets: this.targets.map((t) => ({
        trackId: t.trackId,
        playerId: t.label ? t.label.playerId : '',
        name: t.label ? t.label.name : '',
        relation: t.label ? t.label.relation : 'unknown',
        health: t.label ? t.label.health : 0,
        maxHealth: t.label ? t.label.maxHealth : 0,
        alive: t.label ? t.label.alive : false,
        protected: t.label ? t.label.protected : false,
        confidence: t.label ? round2(t.label.confidence) : 0,
        aimed: t.aimed,
        headTop: { x: round1(t.body.headTop.x), y: round1(t.body.headTop.y) },
        origin: { x: round1(t.body.origin.x), y: round1(t.body.origin.y) },
        shield: !!t.label?.shield,
        special: t.label?.special ?? null,
      })),
      practice: this.practice ? { ...this.practice.stats } : null,
      bonus: this.bonusField.active
        ? {
            id: this.bonusField.id,
            state: this.bonusVisual.state,
            onScreen: this.bonusOnScreen,
            hittable: this.bonusField.hittable(this.serverNow()),
            aimed: this.bonusAim,
            x: round1(this.bonusVisual.x),
            y: round1(this.bonusVisual.y),
            world: this.bonusField.mode === 'world',
          }
        : null,
      rewards: (() => {
        const r = this.myRewardState(me);
        const sp = this.weapon.specialWeapon;
        return { shield: r.shield, special: r.special, bonusPoints: r.bonusPoints, bonusClaims: r.bonusClaims, weaponSpecial: sp ? sp.weapon : null };
      })(),
      bonuses: this.bonusesOn(),
      place: this.place,
      crosshair: this.hudState.crosshair,
      prompt: this.prompt.current,
      undo: this.undo,
      drawn: this.visibleTargets().length,
      movement: this.movement ? { sent: this.movement.sent, received: this.movement.received } : null,
      practiceMotion: this.practiceMotion(),
      motionState: this.drones || this.place === 'public' ? this.ctx.motion.state : null,
      fov: this.fovDeg,
      focal: round1(this.droneFocal),
      heading: { az: round1(this.droneView.headingAz), el: round1(this.droneView.headingEl) },
      drones: this.drones
        ? this.drones.drones.map((d, i) => {
            const slot = this.droneSlots[i];
            const pose = this.drones!.poseAt(i, now, createPose());
            return {
              playerId: d.playerId,
              name: d.name,
              state: d.state,
              life: d.life,
              trackId: slot.target.trackId,
              onScreen: slot.onScreen,
              pointer: slot.pointer.active,
              x: round1(slot.x),
              y: round1(slot.y),
              size: round1(slot.size),
              az: round1(pose.az),
              el: round1(pose.el),
            };
          })
        : [],
    };
  }
}

const NO_REWARDS = { shield: null, special: null, bonusPoints: 0, bonusClaims: 0 } as const;

function sameCrop(a: CropRect, b: CropRect): boolean {
  return Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.w - b.w) < 1e-4 && Math.abs(a.h - b.h) < 1e-4;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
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
