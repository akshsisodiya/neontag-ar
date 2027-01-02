// Client-side module contracts. Every module implements / consumes these interfaces.
// CONTRACT FILE: see SPEC.md for behaviour. Do not change signatures without updating every user.

import type { AnyWeaponId, BonusWeaponId, GameSettings, HitZone, Place, TeamId, WeaponId } from '../../shared/constants';
import type { ClockSync } from './ar/clockSync';
import type {
  BodyAnchor,
  BonusEndReason,
  ClientMessage,
  LeftReason,
  PlayerState,
  RespawnEvent,
  Reward,
  RewardEndReason,
  RoomSnapshot,
  ServerMessage,
  ShotEvent,
  ShotClaim,
} from '../../shared/protocol';

export type { AnyWeaponId, BodyAnchor, BonusWeaponId, GameSettings, HitZone, TeamId, WeaponId };

// ===========================================================================
// Geometry
// ===========================================================================
export interface Vec2 {
  x: number;
  y: number;
}

/** Normalized rectangle in [0,1] camera-frame coordinates. */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL_FRAME: Readonly<CropRect> = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

// ===========================================================================
// Vision (owned by the vision module: client/src/ar/*)
// ===========================================================================

/**
 * A pose landmark in normalized FULL camera-frame coordinates: x,y in [0,1] (may go slightly
 * outside for body parts out of frame), origin top-left of the UN-MIRRORED camera image.
 * v = min(visibility, presence) in [0,1]. z = MediaPipe relative depth (smaller = closer).
 */
export interface Landmark {
  x: number;
  y: number;
  z: number;
  v: number;
}

/** BlazePose landmark indices (33 landmarks). */
export const LM = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  MOUTH_LEFT: 9,
  MOUTH_RIGHT: 10,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;
export const NUM_LANDMARKS = 33;

export interface DetectedPose {
  /** 33 landmarks in full-frame normalized coordinates (already mapped back from any crop). */
  landmarks: Landmark[];
  /** Outfit colour descriptor for this pose (length DESCRIPTOR_LENGTH) or null if not computable. */
  descriptor: number[] | null;
  /** The descriptor covers only part of the shirt (torso cut off by the picture edge, SPEC §5.3). Local only. */
  descriptorPartial?: boolean;
  /** Newer outfit description (outfit.ts, OUTFIT_BYTES); only together with `descriptor`, and partial like it. */
  outfit?: Uint8Array | null;
  /** How much light there is at this person, 0..1 (outfit.ts pictureLight), or null. */
  light?: number | null;
  /** The person in the picture (personFinder.ts), 0..1 of the full frame. Absent when the person detector does not run. */
  box?: CropRect;
  /** Found by the pose model only in a closer look at this person. */
  cropped?: boolean;
  /**
   * Only a box was found: shoulders and hips are guessed (visibility 0.6), the other landmarks have visibility 0. Can be tracked, named and
   * hit; not for the movement comparison nor the outfit scan.
   */
  guessed?: boolean;
}

/** How a person was found: by the pose model in the whole picture / in a closer look / only as a box by the person detector. */
export type FoundBy = 'skeleton' | 'crop' | 'box';

/** Work of the person detector, smoothed. */
export interface FinderStats {
  /** It runs in every picture (1), every second or third one, or not at all (0: too slow here). */
  every: number;
  /** Milliseconds per picture of the pose model; of one run of the detector; of one closer look. */
  poseMs: number;
  detectorMs: number;
  cropMs: number;
}

export interface DetectionFrame {
  poses: DetectedPose[];
  /** performance.now() when the frame was grabbed from the video element. */
  captureTime: number;
  /** Intrinsic camera frame size in pixels. */
  videoWidth: number;
  videoHeight: number;
  /** Region of the camera frame that was analysed (FULL_FRAME unless zoomed). */
  crop: CropRect;
  /** Everything together: pose model, person detector and closer look. */
  inferenceMs: number;
}

export type FacingMode = 'environment' | 'user';
export type CameraErrorCode =
  | 'denied'
  | 'not_found'
  | 'insecure_context'
  | 'in_use'
  | 'unsupported'
  | 'unknown';

export interface CameraController {
  /**
   * The <video> element showing the stream (playsinline, muted, autoplay). Owned by the controller. Not stable: each
   * new stream gets a fresh element, swapped into the old one's DOM position with its class and inline style
   * (ADR-0030); read it after start() resolves.
   */
  readonly video: HTMLVideoElement;
  /** Starts (or switches to) the given camera. Must be called from a user gesture the first time on iOS. Throws CameraError. */
  start(facing: FacingMode): Promise<void>;
  stop(): void;
  readonly facing: FacingMode;
  readonly active: boolean;
  readonly videoWidth: number;
  readonly videoHeight: number;
}

export type ModelVariant = 'lite' | 'full';

export interface VisionOptions {
  model: ModelVariant;
  /** Max simultaneous people to detect (default 4). */
  maxPoses: number;
  /** Longest side (px) of the frame handed to the detector (default 640). */
  detectMaxSize: number;
  /** Also look for people with the person detector (default true). Never needed: without its file everything else works. */
  finder?: boolean;
}

export interface VisionInitResult {
  delegate: 'GPU' | 'CPU';
  inWorker: boolean;
  model: ModelVariant;
}

export interface VisionStats {
  /** Detection frames per second (rolling). */
  fps: number;
  inferenceMs: number;
  /** Time from frame capture to result delivery (rolling). */
  latencyMs: number;
  /** Null or absent while the person detector is not loaded. */
  finder?: FinderStats | null;
}

/**
 * Runs pose detection continuously on a video element (in a Web Worker when possible),
 * computing an outfit descriptor for every detected pose.
 */
export interface VisionPipelineApi {
  /** Loads WASM + model. Idempotent; safe to call again (returns the same promise). */
  init(onProgress?: (stage: string, fraction: number) => void): Promise<VisionInitResult>;
  /** Start analysing frames from this video. Replaces any previous video. */
  start(video: HTMLVideoElement): void;
  stop(): void;
  readonly running: boolean;
  /** Analyse only this region of the camera frame (used while zoomed). Results stay in full-frame coords. */
  setCrop(crop: CropRect): void;
  /** Subscribe to detection results. Returns an unsubscribe function. */
  onFrame(cb: (frame: DetectionFrame) => void): () => void;
  readonly stats: VisionStats;
  /** Switch model variant (re-initialises the detector). */
  setModel(model: ModelVariant): Promise<void>;
  /**
   * Detection stopped for good after init() had succeeded: the detector kept failing (crash / hang recovery
   * budget exhausted) or could not be restarted. Screens show their "AR could not start" overlay; Retry calls
   * init() again, which starts a fresh detector (ADR-0023).
   */
  onError(cb: (err: Error) => void): () => void;
  dispose(): void;
}

/**
 * Motion sensor state (client/src/ar/MotionSensor.ts, ADR-0031): decided from the events that arrive, not from the
 * permission answer. 'pending' = listening and waiting; 'unavailable' = no valid events (or they stalled).
 */
export type MotionState = 'idle' | 'pending' | 'active' | 'denied' | 'unavailable';
export type MotionPermission = 'unknown' | 'requesting' | 'granted' | 'denied' | 'prompt' | 'error' | 'not_needed';

/** Device orientation for world-locked practice drones (SPEC §5.10). */
export interface MotionSensorApi {
  readonly state: MotionState;
  readonly permission: MotionPermission;
  /** The browser has an iOS-style permission API that has not been answered from a user gesture yet. */
  readonly needsGesture: boolean;
  /**
   * The phone has no question of its own, so the game asks (native app). `permission` is then the player's answer about sharing
   * movement: 'unknown' until answered, and only 'granted' allows sharing. The readings themselves work without it.
   */
  readonly askedByGame?: boolean;
  /**
   * Asks for permission (when the browser has the API) and starts listening. Call it synchronously as the first
   * statement of a user-gesture handler. Resolves with the state after the permission answer.
   */
  request(): Promise<MotionState>;
  /** Starts listening without asking (idempotent). */
  start(): void;
  /** Stops listening and forgets samples (the permission answer is kept). */
  stop(): void;
  /** Forgets buffered samples (after the page was hidden the sensor's yaw reference may have changed). */
  clearSamples(): void;
  /** Device → earth rotation (unit quaternion) at time `at` (performance.now() ms) into out; false when no sample. */
  readPose(at: number, out: { x: number; y: number; z: number; w: number }): boolean;
  /** Current screen orientation angle (0 / 90 / 180 / 270). */
  screenAngle(): number;
}

export interface TrackIdentity {
  /** Player id this person is believed to be, or null (unidentified). */
  playerId: string | null;
  /** 0..1 */
  confidence: number;
  /** False: this name is a guess (light nameplate); shots count all the same. Absent = true. */
  sure?: boolean;
}

/** A person followed across frames. */
export interface Track {
  /** Stable id, unique for the lifetime of the Tracker. */
  id: number;
  /** Smoothed landmarks (full-frame normalized coords). */
  landmarks: Landmark[];
  /** Running average of recent descriptors (or null): full views once there was one, else partial views. */
  descriptor: number[] | null;
  /** Running average of the newer description. Changed in place: copy it to keep it. */
  outfit?: Uint8Array | null;
  /** `descriptor` and `outfit` come from partial views only. */
  descriptorPartial: boolean;
  /** +1 whenever `descriptor` and `outfit` took in a new view. */
  descriptorSeq: number;
  firstSeen: number;
  lastSeen: number;
  /** Number of detection frames this track was matched in. */
  matchedFrames: number;
  /** True while the track is coasting (not matched in the latest detection frame). */
  stale: boolean;
  /** Render opacity 0..1 (1 when fresh, fades to 0 while coasting before removal). */
  alpha: number;
  /** In the last picture in which this person was found. 'box': the landmarks are guessed. Absent = 'skeleton'. */
  foundBy?: FoundBy;
  identity: TrackIdentity;
}

export interface TrackerApi {
  update(frame: DetectionFrame): void;
  /** Current tracks at time `now` (performance.now()); removes expired ones. Do not mutate. */
  tracks(now: number): Track[];
  reset(): void;
}

export interface IdentityCandidate {
  playerId: string;
  signature: number[] | null;
  /** The newer description of the scan as text, as it came from the server; not there from older apps. */
  outfit?: string | null;
  /** On my team: a name needs better evidence, because shots at a teammate do not count. */
  ally?: boolean;
  /** Has no connection right now, so shots at them do not count either. */
  away?: boolean;
}

/** Why a person has a name, or has none. */
export type NameReason =
  /** Has the name: by outfit, place or movement / because the user picked it. */
  | 'named'
  | 'picked'
  /** No outfit seen yet. */
  | 'not_read'
  /** The outfit is too far from every scan. */
  | 'too_far'
  /** Somebody else fits better and has the name. */
  | 'better_elsewhere'
  /** Found at the place of somebody who has a name: probably the same person twice. */
  | 'same_place'
  /** Waiting for the next picture to say the same. */
  | 'second_reading'
  /** The user said that this is not them. */
  | 'dismissed'
  /** Nobody in the room has a scan to compare with. */
  | 'no_scan'
  /** Public place: fits, but nothing has confirmed it yet. */
  | 'not_confirmed'
  | 'no_players';

/** The player a person is named as, or else fits best. */
export interface TrackFit {
  playerId: string;
  /** Log likelihood ratio: above 0 = rather this player than somebody else. */
  fit: number;
  sure: boolean;
  reason: NameReason;
}

/** What the naming knows about one person, for the report of testers. */
export interface PersonIdentity {
  playerId: string | null;
  sure: boolean;
  reason: NameReason;
  /** Largest outfit distance that gives a name. */
  limit: number;
  /** Every other player in the room; null = cannot be compared. On one scale for old and new descriptions (clothes.ts). */
  distances: Array<{ playerId: string; distance: number | null }>;
}

export interface IdentityResolverApi {
  /** Assigns track.identity for each track (mutates). Call once per detection frame or render frame. */
  update(tracks: Track[], candidates: IdentityCandidate[], now: number): void;
  /** Forgets everything, also what the user said (end of a match, another room). */
  reset(): void;
  /** The people in view are new ones; the outfits that the user taught with pick() stay. */
  forgetPeople(): void;
  /** Default 'private': best fit. 'public': a name needs a confirmation by movement or tap. A change forgets everybody. */
  setPlace(place: Place): void;
  /**
   * The user says who this person is. Takes the name from whoever had it, clears a dismiss() for that player and keeps the outfit as
   * seen now as a second reference. Shown at once. False when the person or the player is gone.
   */
  pick(trackId: number, playerId: string): boolean;
  /** The user says that this person is not `playerId`. Holds until the person is lost or picked. */
  dismiss(trackId: number, playerId: string): void;
  fit(trackId: number): TrackFit | null;
  /** The player a shot at this person counts for: the name; in a public place also the one the outfit clearly points to. */
  countsFor(trackId: number): string | null;
  describe(trackId: number): PersonIdentity | null;
  /** Public: the player this unnamed person might be ("Anna?"), or null. Goes with the public rules (step 3e). */
  candidate(trackId: number): string | null;
  /** Public: like pick(), but only for the candidate. */
  confirmByTap(trackId: number, playerId: string): boolean;
}

/** Outfit scan result (calibration). */
export interface SignatureResult {
  signature: number[];
  /** The newer description as text; null when it could not be read. */
  outfit: string | null;
  /** Representative outfit colour (#RRGGBB) for UI. */
  swatch: string;
  /** 0..1 consistency of the samples (low = moving / bad light). */
  quality: number;
  samples: number;
  /** Why the scan could be better: too dark, legs not seen, the person or the phone was shaking. */
  weak?: 'dark' | 'legs' | 'shaky' | null;
}

// ===========================================================================
// Screen mapping & body model (vision module)
// ===========================================================================

export interface ViewportConfig {
  /** Screen (CSS px) size of the full-screen camera view. */
  screenW: number;
  screenH: number;
  /** Intrinsic camera frame size (px). */
  videoW: number;
  videoH: number;
  /** Digital zoom around the screen centre (1 = none). */
  zoom: number;
  /** True for the selfie camera (displayed mirrored). */
  mirror: boolean;
}

/**
 * Maps between normalized full-frame camera coordinates and screen CSS pixels, for a video
 * displayed with `object-fit: cover`, scaled by `zoom` around the screen centre, optionally mirrored.
 */
export interface ViewportApi {
  configure(cfg: ViewportConfig): void;
  readonly config: Readonly<ViewportConfig>;
  toScreen(p: { x: number; y: number }): Vec2;
  toVideo(p: Vec2): Vec2;
  /** Normalized camera-frame region currently visible on screen (clamped to [0,1]). */
  visibleCrop(): CropRect;
  /** CSS px per camera-frame pixel (includes zoom). */
  readonly pxPerVideoPx: number;
}

export interface Circle {
  c: Vec2;
  r: number;
}

export interface Capsule {
  a: Vec2;
  b: Vec2;
  r: number;
  zone: HitZone;
}

/** Body hit-shapes and reference frame of one person, in screen CSS px. */
export interface BodyShapes {
  head: Circle;
  /** Torso polygon (convex quad: left shoulder, right shoulder, right hip, left hip as seen on screen). */
  torso: Vec2[];
  /** Neck, arms and legs. Neck capsule uses zone 'torso'. */
  limbs: Capsule[];
  /** Shoulder width in px (with robust fallbacks; never below a small minimum). */
  scale: number;
  /** Body frame origin (shoulder midpoint). */
  origin: Vec2;
  /** Unit vector along +u (screen-left shoulder -> screen-right shoulder). */
  right: Vec2;
  /** Unit vector along +v (from shoulders towards hips). */
  down: Vec2;
  /** Where the nameplate goes: just above the top of the head. */
  headTop: Vec2;
  /** Axis-aligned bounds of all shapes. */
  bounds: { x: number; y: number; w: number; h: number };
  /** Wrist positions (where an opponent's phone/"gun" is). */
  hands: Vec2[];
}

export interface BodyHit {
  zone: HitZone;
  /** Screen point that was hit. */
  point: Vec2;
  anchor: BodyAnchor;
  /** Distance (px) from the shape boundary; 0 when inside. */
  distance: number;
}

// ===========================================================================
// Effects & audio (owned by the fx module: client/src/fx/*, client/src/audio/*)
// ===========================================================================

export type Relation = 'enemy' | 'ally' | 'dummy';

export interface TargetLabel {
  playerId: string;
  name: string;
  /** Nameplate colour (player colour in FFA, team colour in teams mode). */
  color: string;
  health: number;
  maxHealth: number;
  alive: boolean;
  /** Spawn protection active (draw a shield). */
  protected: boolean;
  /** ms until respawn when dead, else null. */
  respawnInMs: number | null;
  relation: Relation;
  /** Identity confidence 0..1. */
  confidence: number;
  /** False: the name is a guess, drawn as "Anna?" in a lighter style. Can be hit like any other. Absent = true. */
  sure?: boolean;
  /**
   * Bonus shield (ADR-0034): `frac` = shield HP / its max, `timeFrac` = time left / its duration (pearl arc above
   * the health bar and a hex shell on the body). Absent / null = none.
   */
  shield?: { frac: number; timeFrac: number } | null;
  /** Bonus weapon this player holds (gold "NOVA" tag on the nameplate). Absent / null = none. */
  special?: BonusWeaponId | null;
}

/** One person to draw this frame. */
export interface RenderTarget {
  trackId: number;
  body: BodyShapes;
  alpha: number;
  /** null = person not identified as a player (drawn as a neutral '?' marker). */
  label: TargetLabel | null;
  /** The crosshair is on this person. */
  aimed: boolean;
  /**
   * Set for a virtual practice drone (ADR-0031): its body is synthetic (core = head, hull = torso, rotor arms =
   * limbs) and the renderer draws the drone itself instead of relying on the camera image. Absent / null = a person.
   */
  drone?: DroneVisual | null;
}

/** Per-frame drawing state of a practice drone. */
export interface DroneVisual {
  /** Visual tilt (radians) towards the direction of motion. */
  bank: number;
  /** Warp-in progress 0..1 (1 = fully materialised). */
  warp: number;
  /** 0 = undamaged, 1 = about to be destroyed (sparks and smoke above 0.5). */
  damage: number;
}

/** An edge-of-screen chevron pointing at a practice drone outside the view. */
export interface ScreenPointer {
  /** Draw this pointer (pool entries are reused; inactive ones are skipped). */
  active: boolean;
  /** 'bonus' = the gold chevron (with a progress arc) of a bonus target; default a drone chevron. */
  kind?: 'drone' | 'bonus';
  /** Bonus pointer: life left 0..1 (progress arc). */
  progress?: number;
  /** Position on screen (CSS px). */
  x: number;
  y: number;
  /** Direction it points (radians, screen coordinates: 0 = right, π/2 = down). */
  angle: number;
  color: string;
  alpha: number;
}

/** 'unknown': a person without a name in a private place; 'unnamed': in a public place, where nothing points to a player (hollow ring, shots do not count). */
export type CrosshairState = 'idle' | 'enemy' | 'ally' | 'unknown' | 'unnamed' | 'blocked' | 'bonus';

/**
 * Per-frame drawing state of the local player's bonus target (ADR-0034): a faceted gold crystal with a countdown
 * ring. Written in place by the game every frame (no allocation).
 */
export interface BonusVisual {
  /** Draw it this frame (on screen, not hidden). */
  active: boolean;
  /** Centre (CSS px) and hull width (CSS px). */
  x: number;
  y: number;
  size: number;
  /** Warp-in progress 0..1. */
  warp: number;
  /** Life left 0..1 (countdown ring). */
  life: number;
  /** idle = waiting; claiming = a claim shot is pending; fizzle = expired (grey, shrinking). */
  state: 'idle' | 'claiming' | 'fizzle';
  /** Fizzle progress 0..1 (state 'fizzle'). */
  fizzle: number;
  /** Spin angle (radians; the renderer cross-fades its rotation frames from it). */
  spin: number;
  /** The crosshair is on it. */
  aimed: boolean;
}

export interface HudRenderState {
  crosshair: CrosshairState;
  weapon: AnyWeaponId;
  /** Current zoom (1 = none). */
  zoom: number;
  /** Reload progress 0..1, or null when not reloading. */
  reloading: number | null;
  /** Weapon switch progress 0..1, or null. */
  switching: number | null;
  /** 0..1 low-health screen effect intensity. */
  lowHealth: number;
  dead: boolean;
  /** Local player is spawn-protected. */
  protected: boolean;
  /** Debug: draw pose skeletons. */
  showSkeleton: boolean;
  /** Draw the first-person weapon. */
  showWeapon: boolean;
  /** Left-handed HUD layout: the first-person weapon is mirrored to the bottom-left corner (default false). */
  leftHanded?: boolean;
  /** Practice: pointers towards drones outside the view (inactive entries are skipped). */
  pointers?: readonly ScreenPointer[];
  /** The local player's bonus target (ADR-0034), or null / absent. */
  bonus?: BonusVisual | null;
  /** The local player's bonus shield: life left 0..1 (pearl hairline in the vignette), 0 = none. */
  shield?: number;
  /** Respect prefers-reduced-motion (no spin, no pulse). */
  reducedMotion?: boolean;
}

/** A part of the HUD that lies over the canvas, in CSS px of the canvas. */
export interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LocalHitInfo {
  trackId: number;
  anchor: BodyAnchor;
  zone: HitZone;
}

/**
 * Canvas overlay renderer for everything drawn over the camera image:
 * nameplates + health bars over heads, shot effects on bodies, crosshair, first-person weapon,
 * screen-space damage effects. Effects referencing a trackId stay attached to that person's body
 * (positions recomputed from the latest RenderTarget each frame via the anchor).
 */
export interface FxEngineApi {
  /** Call on layout change. cssW/cssH = canvas CSS size, dpr = devicePixelRatio (cap 2). */
  resize(cssW: number, cssH: number, dpr: number): void;
  /**
   * The local player's colour is known: its effect pictures are tinted over the next frames, not on the first shot.
   * `droneColor`: practice drones will appear in this colour, prepare them too (without it their pictures
   * are freed: a match has none).
   */
  prepare(color: string, droneColor?: string | null): void;
  /** The match is over: frees every picture tinted for its players. The next match starts the preparation again. */
  releaseSprites(): void;
  /** Parts of the HUD that lie over the canvas (clock, scores, health): nameplates stay clear of them. */
  setPanels(panels: readonly PanelRect[]): void;
  /** Draw one frame. `now` = performance.now(). */
  render(now: number, targets: RenderTarget[], hud: HudRenderState): void;

  /** Local player fired: recoil, muzzle flash, tracer to aimPoint, and an immediate (predicted) impact on the body or a miss spark. */
  fire(weapon: AnyWeaponId, aimPoint: Vec2, hit: LocalHitInfo | null, color: string): void;
  /**
   * Server confirmed the local player's hit: hit marker + floating damage number (+ kill burst). `shielded` = damage
   * a bonus shield absorbed (pearl flare / "◇N"; a fully absorbed hit shows a hollow diamond marker).
   */
  confirmHit(hit: LocalHitInfo | null, damage: number, killed: boolean, shielded?: number): void;
  /** Local player's shot was blocked (spawn shield etc.): shield ripple on that body. */
  blocked(trackId: number | null, anchor: BodyAnchor | null): void;
  /** Another player fired (they are visible as track `trackId`): muzzle flash at their hands. */
  remoteFire(trackId: number, color: string): void;
  /** Another player's shot hit someone visible as track `trackId`. */
  remoteImpact(trackId: number, anchor: BodyAnchor | null, zone: HitZone, color: string, killed: boolean): void;
  /** A bonus shield on a visible track absorbed a hit (shell flare, ripple; `broke` = shards). */
  shieldHit(trackId: number, anchor: BodyAnchor | null, absorbed: number, broke: boolean): void;
  /** The local player took damage: red vignette, screen shake, crack flash. */
  damageTaken(amount: number, attackerColor: string): void;
  /** The local player's bonus shield absorbed a hit: soft pearl edge flash instead of the red one. */
  shieldTaken(absorbed: number): void;
  /** The local player's bonus target was claimed (shards + ring at its last screen position). */
  bonusClaimed(x: number, y: number, size: number): void;
  /** The local player was eliminated. */
  death(): void;
  /** The local player respawned. */
  respawn(): void;
  /** Reload / weapon-switch animations of the first-person weapon. */
  reload(weapon: AnyWeaponId, durationMs: number): void;
  switchWeapon(weapon: AnyWeaponId): void;
  /** Remove all transient effects. */
  clear(): void;
}

export type SfxName =
  | 'shot_blaster'
  | 'shot_rifle'
  | 'shot_rail'
  | 'remote_shot'
  | 'hit'
  | 'headshot'
  | 'kill'
  | 'blocked'
  | 'hurt'
  | 'death'
  | 'respawn'
  | 'reload'
  | 'empty'
  | 'switch'
  | 'countdown'
  | 'go'
  | 'victory'
  | 'defeat'
  | 'ui_tap'
  | 'ui_join'
  | 'scan_done'
  | 'shot_nova'
  | 'bonus_spawn'
  | 'bonus_claim'
  | 'bonus_fizzle'
  | 'shield_up'
  | 'shield_hit'
  | 'shield_break'
  | 'heal'
  | 'reward_end';

export interface SfxEngineApi {
  /** Must be called from a user gesture (iOS) before sounds can play. */
  unlock(): Promise<void>;
  play(name: SfxName, opts?: { volume?: number; detune?: number }): void;
  /** Continuous heartbeat while health is low; intensity 0 stops it. */
  setHeartbeat(intensity: number): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
}

export type HapticPattern = 'shot' | 'hit' | 'hurt' | 'kill' | 'death' | 'tap' | 'bonus' | 'shield';

export interface HapticsApi {
  pulse(pattern: HapticPattern): void;
  setEnabled(enabled: boolean): void;
}

// ===========================================================================
// Networking & state (owned by the app module: client/src/net/*, client/src/state/*)
// ===========================================================================

export type ConnectionStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ConnectionApi {
  /** Opens the socket (no-op if already open/connecting). Reconnects automatically with backoff until close(). */
  connect(): void;
  close(): void;
  /** Sends if open; returns false (and drops the message) otherwise. */
  send(msg: ClientMessage): boolean;
  readonly status: ConnectionStatus;
  onMessage(cb: (msg: ServerMessage) => void): () => void;
  onStatus(cb: (s: ConnectionStatus) => void): () => void;
  /** Smoothed round-trip time in ms (0 until measured). */
  readonly rttMs: number;
  /** Estimated current server time (epoch ms). */
  serverNow(): number;
  /** Why the last connection ended: its close code. null while connected, or when the server did not close it. */
  readonly lastCloseCode: number | null;
}

/** Why the player is no longer in the room: the server's reasons, or 'restarted' (the server was updated and lost its rooms). */
export type RoomEndReason = LeftReason | 'restarted';

/** Client mirror of the server room state. Applies server messages; emits changes. */
export interface RoomStoreApi {
  readonly room: RoomSnapshot | null;
  readonly myId: string | null;
  me(): PlayerState | null;
  player(id: string): PlayerState | undefined;
  isHost(): boolean;
  /** Any state change (snapshot, health change, respawn, ...). */
  subscribe(cb: () => void): () => void;
  onShot(cb: (e: ShotEvent) => void): () => void;
  onRespawn(cb: (e: RespawnEvent) => void): () => void;
  /** Bonus / reward messages (ADR-0034), after they were applied to the snapshot. */
  onBonus(cb: (msg: BonusMessage) => void): () => void;
  /** The local player's active bonus target (kept as state: survives screen changes), or null. */
  readonly myBonus: ActiveBonus | null;
  /** Estimated server time (epoch ms). */
  serverNow(): number;
}

/**
 * The local player's active bonus target (ADR-0034). Times are in the authority's clock (server epoch ms online,
 * the practice clock offline): the game compares them with `serverNow()`, so the clock offset is applied once.
 */
export interface ActiveBonus {
  id: number;
  /** Spawn and expiry (authority clock). */
  spawnAt: number;
  expiresAt: number;
}

/** Bonus / reward messages (ADR-0034), the same shapes online (server) and in practice (PracticeAuthority). */
export type BonusMessage = Extract<ServerMessage, { t: 'bonus_spawn' } | { t: 'bonus_end' } | { t: 'bonus_claimed' } | { t: 'reward_end' }>;
export type { BonusEndReason, Reward, RewardEndReason };

/**
 * Where shots are sent: the network (online) or a local simulation (practice mode).
 * Results come back as ShotEvent / RespawnEvent through RoomStoreApi-like callbacks.
 * `bonus` claims the local player's own bonus target (requires hit === null, ADR-0034).
 */
export interface GameAuthority {
  sendShot(seq: number, weapon: AnyWeaponId, hit: ShotClaim | null, bonus?: number): void;
  /** The local player's active bonus target, or null. */
  bonus(): ActiveBonus | null;
  /** Bonus / reward messages, after they were applied to the state. Returns an unsubscribe function. */
  onBonus(cb: (msg: BonusMessage) => void): () => void;
}

// ===========================================================================
// App shell (owned by the app module)
// ===========================================================================

export interface LocalSettings {
  name: string;
  model: ModelVariant;
  muted: boolean;
  haptics: boolean;
  showSkeleton: boolean;
  /** Mirror HUD buttons for left-handed play. */
  leftHanded: boolean;
  /** The player refused motion access: not asked again except by a tap on "Allow" (ADR-0044). */
  motionRefused: boolean;
  /** The lobby character the player picked (ADR-0056), null = the one the server gives. */
  look: number | null;
  /** Report for testers during a match: why people in view have a name or none (recognitionReport.ts). */
  testerReport: boolean;
}

export type Route =
  | { name: 'home' }
  | { name: 'lobby' }
  | { name: 'calibrate'; returnTo: 'lobby' | 'home' }
  | { name: 'game'; mode: 'online' | 'practice' }
  | { name: 'results' };

export interface Screen {
  mount(root: HTMLElement): void | Promise<void>;
  unmount(): void;
  /**
   * The system back button / back gesture while this screen is shown (main.ts keeps a history guard entry on
   * room screens, ADR-0021). Optional: e.g. ask before leaving the room, close an in-screen dialog.
   */
  onBack?(): void;
}

/**
 * Landscape-only app (ADR-0033, `ui/orientation.ts`): `blocked` is true while the "Turn your phone sideways" prompt
 * covers the app (a phone / tablet showing a portrait viewport). Screens stay mounted under it but take no input.
 * Never on the outfit scan, which also works upright (ADR-0038).
 */
export interface OrientationApi {
  readonly blocked: boolean;
  /** Called with the new value whenever `blocked` changes; returns an unsubscribe function. */
  onChange(cb: (blocked: boolean) => void): () => void;
  /**
   * Call synchronously in a user gesture: fullscreen + `screen.orientation.lock('landscape')` where the browser
   * allows it (Android). Resolves true when locked; never rejects.
   */
  requestLandscape(): Promise<boolean>;
}

/** Shared services handed to every screen. Created once by main.ts. */
export interface AppContext {
  conn: ConnectionApi;
  store: RoomStoreApi;
  camera: CameraController;
  /**
   * Device motion sensors for world-locked practice drones (ADR-0031). Home's Practice button calls
   * `motion.request()` as the first statement of its click handler (iOS asks for permission only in a user gesture).
   */
  motion: MotionSensorApi;
  /** Server time of performance.now() readings, for comparing movement (ADR-0044). */
  clock: Pick<ClockSync, 'toServer' | 'errorMs' | 'ready'>;
  /** Rotate prompt / landscape lock (ADR-0033). */
  orientation: OrientationApi;
  /** Lazily initialises the vision pipeline (shows progress via the callback). */
  ensureVision(onProgress?: (stage: string, fraction: number) => void): Promise<VisionPipelineApi>;
  sfx: SfxEngineApi;
  haptics: HapticsApi;
  settings: LocalSettings;
  saveSettings(patch: Partial<LocalSettings>): void;
  navigate(route: Route): void;
  /** Transient message at the top of the screen. */
  toast(message: string, kind?: 'info' | 'error' | 'success'): void;
}
