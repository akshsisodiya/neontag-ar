// One match, seen from one phone (SPEC §7.3): people from the pose detector → tracker → identities → bodies → aiming / firing
// (WeaponState) → authority (network or practice simulation) → effects, sounds, haptics and HUD data. The same code runs behind the
// web page (GameController) and in the native app: no DOM, no React; everything from the outside comes in through MatchPorts.
//
// The owner calls frame() once per display frame and onDetection() whenever the detector has a result, so drawing never waits for
// detection. pause() / resume() follow the page or app going to the background; stop() releases everything start() acquired.
//
// Practice mode adds virtual drones (ADR-0031, DroneStage): world-locked with the motion sensors (screen-locked patrols without
// them), turned into synthetic bodies and appended to the same target list.
//
// Bonus targets (ADR-0034, BonusStage): the local player's bonus target follows the authority's state (`authority.bonus()`, checked
// every frame) and is drawn by the effects; world-locked with the motion sensors, else on screen away from people. A shot aimed at
// it (a person always wins the aim) is a claim: `sendShot(seq, weapon, null, id)`. Rewards come back as bonus_claimed: the bonus
// weapon is granted to WeaponState, the shield and points are shown in the HUD panels.
//
// Names (docs/design/recognition.md): in a private place, the default, the best fitting person has the name, and shots at them count, sure or
// not. Public place (ADR-0044): a name appears when the person moves like that player's phone (MovementLink feeds IdentityResolver) or when the
// user picks it. A person without a name is aimed at, but never handed to the effects: nothing is drawn on strangers.
//
// FIRE always shoots, in both places, and never answers a question. WHO? / NOT ANNA (WhoButton) corrects names. So that somebody who just
// keeps shooting in a public place hits something: a shot at a person without a name counts for the player whom the outfit clearly points
// to (IdentityResolver.countsFor). It gives no name, and a person whose outfit was not read or does not fit is still a miss.

import { BONUS_WEAPONS, SHIELD_MS } from '../../../shared/constants';
import type { AnyWeaponId, HitZone, Place } from '../../../shared/constants';
import { MOTION_BATCH_MS, MOTION_SAMPLE_MS } from '../../../shared/motionWire';
import type { BodyAnchor, PlayerState, RespawnEvent, RoomSnapshot, ShieldState, ShotEvent, SpecialWeaponState } from '../../../shared/protocol';
import { isBonusWeaponId, weaponDef } from '../../../shared/rules';
import { buildBody, wireAnchor } from '../ar/BodyModel';
import { FOV_DEFAULT_DEG } from '../ar/devicePose';
import { IdentityResolver } from '../ar/IdentityResolver';
import { GUESSED_TORSO } from '../ar/personFinder';
import { Tracker } from '../ar/Tracker';
import { Viewport } from '../ar/Viewport';
import type {
  BonusMessage,
  CropRect,
  DetectionFrame,
  FoundBy,
  GameAuthority,
  HudRenderState,
  IdentityCandidate,
  LocalHitInfo,
  PersonIdentity,
  RenderTarget,
  ScreenPointer,
  SfxName,
  TargetLabel,
  Track,
} from '../types';
import { FULL_FRAME, LM } from '../types';
import { ArView, type Scene } from './arView';
import { specialToResume } from './bonusClaim';
import { BonusStage } from './bonusStage';
import { Cleanup, safeRun } from './cleanup';
import { createPose, DRONE_COLOR, DRONE_COUNT } from './drones';
import { DroneStage } from './droneStage';
import { countdownText, lowHealthIntensity, practiceShieldNote, rewardText, secondsLeft } from './hudFormat';
import type { FireState, HudView, MatchHint, MotionHudView, WhoChoice, WhoView } from './hudView';
import type { MatchHud, MatchPorts } from './matchPorts';
import { MovementLink } from './movementLink';
import { PracticeAuthority, type PracticeBonusOptions } from './PracticeAuthority';
import {
  aimTolerancePx,
  buildShotClaim,
  crosshairState,
  dummyLabel,
  identityCandidates,
  isShootable,
  pickAimedTarget,
  playerColor,
  playerForIdentity,
  playerLabel,
  type AimResult,
} from './targeting';
import { WeaponState, type WeaponEvent } from './WeaponState';
import { WhoButton } from './whoButton';

export type PlayMode = 'online' | 'practice';

export interface MatchOptions {
  mode: PlayMode;
  /** Practice: people in the picture become dummies to shoot at (default true). False: drones and bonus targets only; the detector is not needed. */
  practicePeople?: boolean;
  /** Practice: number of drones (default DRONE_COUNT; 0 = none, people only) and their seed. */
  drones?: number;
  seed?: number;
  /** Practice: bonus targets: false = off; or timing / reward overrides. */
  bonus?: false | PracticeBonusOptions;
  /** Camera field of view (degrees along the picture's long side). */
  fovDeg?: number;
  /** The player asked the system for less motion. */
  reducedMotion?: boolean;
  /**
   * Phones and tablets have motion sensors (default true). Desktop Chromium also has DeviceOrientationEvent.requestPermission and
   * answers 'denied' (no sensors): there a denial is not news to the player, so no "motion blocked" hint.
   */
  touchDevice?: boolean;
}

/** One person in view, for the report of testers. Numbers only; the player ids are this room's and must not leave the phone. */
export interface PersonInView extends PersonIdentity {
  trackId: number;
  /** Not detected in the newest picture: still shown where they were. */
  lost: boolean;
  /** How the person was found. */
  foundBy: FoundBy;
  /** Height of the body points in the picture, 0..1. */
  height: number;
  outfit: 'full' | 'partial' | 'none';
  /** A shot counts for this player. */
  countsFor: string | null;
  aimed: boolean;
}

/** Snapshot of the match for tests and tuning (SPEC §3). */
export interface MatchDebugState {
  phase: string | null;
  myHealth: number;
  alive: boolean;
  weapon: AnyWeaponId;
  ammo: number;
  tracks: Array<{ id: number; playerId: string | null; confidence: number; aimed: boolean; x: number; y: number; foundBy: FoundBy }>;
  lastShotSeq: number;
  hitsConfirmed: number;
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
  firingAllowed: boolean;
  connection: string;
  frames: number;
  detections: number;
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
    sure: boolean;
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
  /** Room setting (null in practice), what the crosshair shows, the button beside it and the person it is about. */
  place: Place | null;
  crosshair: string;
  who: ({ trackId: number } & WhoView) | null;
  hint: MatchHint | null;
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

const PRACTICE_COLOR = '#8FD3CA';
const UNKNOWN_COLOR = '#E5867A';
const HUD_INTERVAL_MS = 100;
/** This many shots in a row at nobody: the detector does not find the person. */
const SHOTS_AT_NOBODY = 5;
const NOBODY_HINT_EVERY_MS = 30_000;
/** Somebody found within this share of the screen width from the crosshair was simply missed. */
const NEAR_MISS = 0.25;
/** WHO? waits at most this long for the picture that may give a new person their name. */
const WHO_WAIT_MS = 400;
const HINT_MS = 4000;
const DOUBLE_TAP_MS = 400;
const GO_SHOW_MS = 900;
const MAX_PENDING = 64;
const PENDING_TTL_MS = 10_000;
/** Torso-centre anchor used when the server echoes no anchor. */
const DEFAULT_ANCHOR: BodyAnchor = { u: 0, v: 0.6 };
/** Every drone off screen this long (world mode) → the chip offers to bring them back. */
const LOST_HINT_MS = 8000;
/** Before showing "MOTION OFF · TAP TO ENABLE", give the sensor this long to start on its own. */
const MOTION_CHIP_DELAY_MS = 1500;

export class MatchEngine {
  private readonly p: MatchPorts;
  private readonly fx: MatchPorts['fx'];
  private readonly hud: MatchHud;
  private readonly mode: PlayMode;
  private readonly opts: MatchOptions;
  private readonly practicePeople: boolean;
  private readonly touchDevice: boolean;
  private readonly reducedMotion: boolean;
  /** Undoes what start() set up, last first. */
  private readonly d = new Cleanup();
  private stopped = false;
  private _paused = false;

  // Vision.
  private readonly tracker = new Tracker();
  private readonly identity = new IdentityResolver();
  private readonly viewport = new Viewport();
  /** The camera view is mirrored (selfie camera): anchors are converted at the network boundary (ADR-0024). */
  private viewMirrored = false;
  private appliedCrop: CropRect = FULL_FRAME;

  // Game state.
  private readonly weapon = new WeaponState();
  private readonly practice: PracticeAuthority | null;
  private readonly authority: GameAuthority;
  private candidates: IdentityCandidate[] = [];
  private readonly slots = new Map<number, TrackSlot>();
  /** Who and what can be aimed at this frame. */
  private readonly scene: Scene = { targets: [], bodies: [], layers: [] };
  /** What the effects get: in a public place without the people who have no name. */
  private readonly drawn: RenderTarget[] = [];
  private lastTracks: Track[] = [];
  /** Per target: what a shot at it claims, and whether that can count. */
  private readonly claims: Array<TargetLabel | null> = [];
  private readonly shootable: boolean[] = [];
  private readonly movement: MovementLink | null;
  private _place: Place | null = null;
  private roomCode: string | null = null;
  // Correcting names.
  private readonly whoButton = new WhoButton();
  private whoShown: WhoView | null = null;
  private whoPressedAt = Number.NEGATIVE_INFINITY;
  private hint: MatchHint | null = null;
  private hintUntil = 0;
  private saidDifferent = false;
  /** All names were forgotten at this time. */
  private freshAt = 0;
  private shotsAtNobody = 0;
  /** Not before this time again. */
  private nobodyHintAt = 0;
  private aim: AimResult | null = null;
  /** The crosshair and how far beside somebody it still counts (px), this frame. */
  private readonly centre = { x: 0, y: 0 };
  private tolerance = 0;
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

  // Frames.
  private frames = 0;
  private detections = 0;
  private loggedEventError = false;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private sizeDirty = true;
  private hudDirty = true;
  private lastHudAt = 0;
  private lastHeartbeat = 0;
  private lastPruneAt = 0;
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

  /** Camera pose and projection for the drones and the bonus target. */
  private readonly ar: ArView;
  // Bonus target (ADR-0034).
  private readonly bonus: BonusStage;
  /** `until` (authority ms) of the server's bonus weapon last given to WeaponState (resume / remount seeding). */
  private specialSeededUntil = 0;
  private motionStarted = false;

  // Practice drones (ADR-0031).
  private drones: DroneStage | null = null;
  private readonly pointers: ScreenPointer[] = [];
  private startedAt = 0;

  constructor(ports: MatchPorts, opts: MatchOptions) {
    this.p = ports;
    this.fx = ports.fx;
    this.hud = ports.hud;
    this.opts = opts;
    this.mode = opts.mode;
    this.practicePeople = opts.practicePeople ?? true;
    this.touchDevice = opts.touchDevice ?? true;
    this.reducedMotion = opts.reducedMotion ?? false;
    if (opts.mode === 'practice') {
      const practice = new PracticeAuthority({ bonus: opts.bonus });
      this.practice = practice;
      this.authority = practice;
      this.movement = null;
    } else {
      this.practice = null;
      this.movement = new MovementLink(
        ports.motion,
        ports.clock,
        (batch) => ports.conn.send({ t: 'motion', ...batch }),
        () => ports.now(),
        () => ports.movementRefused(),
      );
      this.authority = {
        sendShot: (seq, weapon, hit, bonus) => {
          ports.conn.send(bonus !== undefined ? { t: 'shot', seq, weapon, hit, bonus } : { t: 'shot', seq, weapon, hit });
        },
        bonus: () => ports.store.myBonus,
        onBonus: (cb) => ports.store.onBonus(cb),
      };
    }
    this.ar = new ArView(this.viewport, ports.motion);
    this.ar.fovDeg = opts.fovDeg ?? FOV_DEFAULT_DEG;
    this.bonus = new BonusStage(this.ar, this.scene, this.authority, (name, volume) => this.play(name, volume));
    this.bonus.reducedMotion = this.reducedMotion;
  }

  // =========================================================================================================
  // Lifecycle
  // =========================================================================================================

  /** Once, with the screen size already set. Listens to the authority and reflects the current room state (countdown, death, ...). */
  start(): void {
    this.subscribe();
    this.startedAt = this.p.now();
    this.pointers.push(this.bonus.pointer);
    if (this.practice) this.setupDrones(this.practice, this.opts);
    // Online bonus targets are world-locked with the motion sensors when they run (iOS asked in the lobby).
    if (this.bonusesOn()) this.startMotion();
    if (this.movement) this.bindMovement(this.movement);
    this.syncPlace();
    this.refreshCandidates();
    this.prevPhase = null;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    // A port that fails here must not keep the rest running.
    this.d.dispose();
    this.weapon.releaseTrigger();
    safeRun(() => this.p.sfx.setHeartbeat(0));
    safeRun(() => this.practice?.dispose());
    if (this.motionStarted) safeRun(() => this.p.motion.stop());
    this.slots.clear();
    this.scene.targets = [];
    this.pending.clear();
  }

  /** The page or app goes to the background: no frames, no sound. The match goes on without this player's input. */
  pause(): void {
    if (this._paused || this.stopped) return;
    this._paused = true;
    this.releaseTriggers();
    this.p.sfx.setHeartbeat(0);
    this.lastHeartbeat = 0;
  }

  resume(): void {
    if (!this._paused || this.stopped) return;
    this._paused = false;
    this.forgetPeople();
    // The sensor's yaw reference may have moved while hidden: drop old samples. Drones keep their place on screen
    // while the sensor restarts (screen mode) and are re-expressed in the new frame once samples flow (ADR-0031).
    if (this.motionStarted) this.p.motion.clearSamples();
    // Effects queued while hidden (impacts on stale tracks, damage flashes) would all play in the first frame.
    this.fx.clear();
    this.hudDirty = true;
  }

  get paused(): boolean {
    return this._paused;
  }

  /** The room setting (ADR-0044); null in practice. */
  get place(): Place | null {
    return this._place;
  }

  /** Practice with sensors: recenter() would do something. */
  get canRecenter(): boolean {
    return this.drones !== null && this.ar.world;
  }

  /** Size of the camera view (CSS px or dp) and pixels per unit. The effects follow with the next frame. */
  setScreen(width: number, height: number, pixelRatio: number): void {
    if (width === this.width && height === this.height && pixelRatio === this.dpr) return;
    this.width = width;
    this.height = height;
    this.dpr = pixelRatio;
    this.sizeDirty = true;
  }

  /** The detector started anew, maybe with a crop from elsewhere: tell it again with the next frame. */
  resendCrop(): void {
    this.appliedCrop = { x: -1, y: -1, w: 0, h: 0 };
  }

  /** A result of the pose detector. Runs on its own pace: drawing never waits for it. */
  onDetection(frame: DetectionFrame): void {
    if (this.stopped || this.paused || (this.practice && !this.practicePeople)) return;
    this.tracker.update(frame);
    this.detections++;
    if (this.movement && this.place === 'public') this.movement.addFrame(frame, this.tracker.tracks(this.p.now()));
  }

  /** Nobody in view is known any more (new camera stream, the page was hidden). */
  forgetPeople(): void {
    this.tracker.reset();
    this.identity.forgetPeople();
    this.movement?.reset();
    this.whoButton.clear();
  }

  /** The end of a match, another room: also what the user said about people is over. */
  private forgetNames(): void {
    this.identity.reset();
    this.whoButton.clear();
    this.hint = null;
    this.saidDifferent = false;
    this.shotsAtNobody = 0;
    this.nobodyHintAt = 0;
    this.freshAt = this.p.now();
  }

  // =========================================================================================================
  // Public place (ADR-0044)
  // =========================================================================================================

  private bindMovement(link: MovementLink): void {
    if (this.p.compass) this.d.add(link.listen(this.p.compass));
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
      this.p.conn.onMessage((msg) => {
        if (msg.t !== 'motions' || this.place !== 'public' || this.paused) return;
        link.receive(msg.from, (id) => this.candidates.some((c) => c.playerId === id));
      }),
    );
  }

  /** This phone's movement leaves it only during a match (and its countdown) in a public place. */
  private sharesMovement(): boolean {
    const phase = this.p.store.room?.phase;
    return this.place === 'public' && !this.paused && (phase === 'countdown' || phase === 'playing') && this.p.conn.status === 'open';
  }

  /** Follows the room setting; the host can change it between matches. */
  private syncPlace(): void {
    const room = this.room();
    if (room && room.code !== this.roomCode) {
      if (this.roomCode !== null) this.forgetNames();
      this.roomCode = room.code;
    }
    const place = room?.settings.place;
    if (!place || place === this.place) return;
    this._place = place;
    this.identity.setPlace(place);
    this.identity.setMovement(place === 'public' ? (this.movement?.evidence ?? null) : null);
    this.movement?.reset();
    this.whoButton.clear();
    if (place === 'public') this.startMotion();
  }

  // =========================================================================================================
  // WHO? / NOT ANNA
  // =========================================================================================================

  /** Which person the button is about, after the targets of this frame are known. */
  private updateWho(now: number, room: RoomSnapshot | null): void {
    const before = this.whoShown;
    const { whoButton } = this;
    const running = room?.phase === 'countdown' || room?.phase === 'playing';
    if (!running || this.dead || this.candidates.length === 0) whoButton.clear();
    else {
      // The person who is really nearest, not the one who gets the shot: a stranger with the name beside the player without one.
      const near = this.bonus.aimed ? null : pickAimedTarget(this.scene.bodies, this.centre, this.tolerance, this.scene.layers);
      whoButton.aim(near ? this.scene.targets[near.index].trackId : null, now);
      if (whoButton.aimed !== null && !this.inView(whoButton.aimed)) whoButton.lost();
    }
    const id = whoButton.trackId;
    // Right after somebody appears the next picture gives the name: no button that flashes up. But never for longer, whatever the reason:
    // a person without a name must not be without the button too.
    const appeared = Math.max(this.freshAt, this.lastTracks.find((t) => t.id === id)?.firstSeen ?? 0);
    const waiting = id !== null && !whoButton.open && now - appeared < WHO_WAIT_MS && this.identity.fit(id)?.reason === 'second_reading';
    this.whoShown = id === null || waiting ? null : this.whoView(id, before);
    if (this.whoShown?.kind !== before?.kind || this.whoShown?.name !== before?.name || this.whoShown?.choices !== before?.choices) this.hudDirty = true;

    if (id !== null && !this.saidDifferent && this.identity.fit(id)?.reason === 'too_far') {
      this.saidDifferent = true;
      this.showHint('looks_different', now);
    }
    if (this.hint && now >= this.hintUntil) {
      this.hint = null;
      this.hudDirty = true;
    }
  }

  private inView(trackId: number): boolean {
    return this.scene.targets.some((t) => t.trackId === trackId);
  }

  private whoView(trackId: number, before: WhoView | null): WhoView {
    // While the list is open, button and list stay as they were when it opened.
    if (this.whoButton.open && before?.choices) return before;
    const named = this.lastTracks.find((t) => t.id === trackId)?.identity;
    const guess = named?.playerId ?? this.identity.countsFor(trackId) ?? this.identity.candidate(trackId);
    const name = guess === null ? null : (this.p.store.player(guess)?.name ?? null);
    // A guess among several players: the list can confirm it as well as correct it.
    const kind = named?.playerId && name !== null && (named.sure !== false || this.candidates.length === 1) ? 'not' : 'who';
    return { kind, name, choices: null };
  }

  /**
   * The button was pressed. WHO?: names the person when there is only one other player, else opens the list. NOT ANNA: takes the name away at
   * once; with more players the list opens to say who it is instead. Again while the list is open: closes it.
   */
  pressWho(): void {
    const { whoShown: who, whoButton } = this;
    const id = whoButton.trackId;
    const now = this.p.now();
    // A double tap: NOT ANNA must not become WHO? and bring her back.
    if (!who || id === null || this.stopped || now - this.whoPressedAt < DOUBLE_TAP_MS) return;
    this.whoPressedAt = now;
    if (whoButton.open) {
      this.closeWho();
      return;
    }
    let not: string | null = null;
    if (who.kind === 'not') {
      not = this.lastTracks.find((t) => t.id === id)?.identity.playerId ?? null;
      if (not !== null) this.identity.dismiss(id, not);
      if (this.candidates.length === 1) whoButton.lost();
    } else if (this.candidates.length === 1) this.identity.pick(id, this.candidates[0].playerId);
    if (this.candidates.length > 1) {
      whoButton.openList(now);
      this.whoShown = { ...who, choices: this.choices(id, not) };
    }
    this.tapped();
  }

  /** NOT ANNA without opening the list. Nothing happens when the button says WHO?. */
  dismiss(): void {
    const id = this.whoButton.trackId;
    const playerId = this.lastTracks.find((t) => t.id === id)?.identity.playerId;
    if (this.whoShown?.kind !== 'not' || this.whoButton.open || id === null || !playerId) return;
    this.identity.dismiss(id, playerId);
    this.whoButton.lost();
    this.tapped();
  }

  /**
   * A player from the open list. False when nobody can get the name right now: the person is out of view and nobody is under the
   * crosshair. The list stays open then, for another try.
   */
  pickWho(playerId: string): boolean {
    const { whoButton } = this;
    if (!whoButton.open || this.stopped) return false;
    const id = whoButton.trackId;
    const other = whoButton.aimed;
    const done = (id !== null && this.identity.pick(id, playerId)) || (other !== null && this.identity.pick(other, playerId));
    if (done) whoButton.close();
    this.tapped();
    return done;
  }

  closeWho(): void {
    if (!this.whoButton.open) return;
    this.whoButton.close();
    this.tapped();
  }

  private tapped(): void {
    this.play('ui_tap', 0.6);
    this.p.haptics.pulse('tap');
    this.hudDirty = true;
  }

  /** The players of the list, the likeliest first; `not` was just ruled out. */
  private choices(trackId: number, not: string | null): WhoChoice[] {
    const room = this.room();
    const distances = new Map(this.identity.describe(trackId)?.distances.map((d) => [d.playerId, d.distance ?? 1]));
    const out: WhoChoice[] = [];
    for (const { playerId } of this.candidates) {
      const p = playerId === not ? null : this.p.store.player(playerId);
      if (p && room) out.push({ playerId, name: p.name, color: playerColor(p, room.settings.mode) });
    }
    return out.sort((a, b) => (distances.get(a.playerId) ?? 1) - (distances.get(b.playerId) ?? 1));
  }

  private showHint(hint: MatchHint, now: number): void {
    this.hint = hint;
    this.hintUntil = now + HINT_MS;
    this.hudDirty = true;
  }

  /** Everybody in view with what the naming knows about them. Only for the report of testers: nothing is worked out until it is called. */
  peopleInView(): PersonInView[] {
    const out: PersonInView[] = [];
    if (this.practice) return out;
    for (const t of this.lastTracks) {
      const known = this.identity.describe(t.id);
      if (!known) continue;
      let top = Infinity;
      let bottom = -Infinity;
      for (const l of t.landmarks) {
        if (l.v < 0.3) continue;
        top = Math.min(top, l.y);
        bottom = Math.max(bottom, l.y);
      }
      out.push({
        ...known,
        trackId: t.id,
        lost: t.stale,
        foundBy: t.foundBy ?? 'skeleton',
        // Of a guessed body only shoulders and hips count as seen.
        height: Math.min(1, Math.max(0, bottom - top) / (t.foundBy === 'box' ? GUESSED_TORSO : 1)),
        outfit: !t.descriptor ? 'none' : t.descriptorPartial ? 'partial' : 'full',
        countsFor: this.identity.countsFor(t.id),
        aimed: this.aim !== null && this.scene.targets[this.aim.index]?.trackId === t.id,
      });
    }
    return out;
  }

  // =========================================================================================================
  // Subscriptions (server / practice events)
  // =========================================================================================================

  private subscribe(): void {
    // Wraps a callback so a throwing handler can neither break the emitter nor spam the console.
    const guard = <A extends unknown[]>(fn: (...args: A) => void) => (...args: A): void => {
      if (this.stopped) return;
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
    const { store, conn } = this.p;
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
    const next = identityCandidates(this.p.store.room, this.p.store.myId);
    const prev = this.candidates;
    const same =
      next.length === prev.length &&
      next.every((c, i) => c.playerId === prev[i].playerId && c.signature === prev[i].signature && c.outfit === prev[i].outfit && c.ally === prev[i].ally && c.away === prev[i].away);
    if (same) return;
    this.candidates = next;
    this.movement?.evidence.setPlayers(next.map((c) => c.playerId));
  }

  private myId(): string | null {
    return this.practice ? this.practice.myId : this.p.store.myId;
  }

  private serverNow(): number {
    return this.practice ? this.practice.serverNow() : this.p.store.serverNow();
  }

  private room(): RoomSnapshot | null {
    return this.practice ? null : this.p.store.room;
  }

  private me(): PlayerState | null {
    return this.practice ? null : this.p.store.me();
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
    const p = this.p.store.player(id);
    const room = this.room();
    return p && room ? { name: p.name, color: playerColor(p, room.settings.mode) } : { name: '?', color: UNKNOWN_COLOR };
  }

  /** The visible track showing a player this frame (highest identity confidence), or null. */
  private trackForPlayer(playerId: string): number | null {
    const drone = this.drones ? this.drones.trackOf(playerId) : null;
    if (drone !== null) return drone;
    let best: number | null = null;
    let bestConf = -1;
    for (const t of this.scene.targets) {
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
        this.p.now(),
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
        this.p.haptics.pulse('kill');
      } else if (shielded > 0 && !(e.hit.damage > 0)) {
        // Fully absorbed by a bonus shield: a muted glassy tap (a crack when it broke).
        this.play(e.hit.shield === 0 ? 'shield_break' : 'shield_hit');
        this.p.haptics.pulse('hit');
      } else {
        this.play(e.hit.zone === 'head' ? 'headshot' : 'hit');
        this.p.haptics.pulse('hit');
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
    const now = this.p.now();
    // A hit the bonus shield took entirely: a soft pearl edge flash instead of the red damage effects.
    if (damage > 0 || killed) this.fx.damageTaken(damage, shooter.color);
    if (shielded > 0) this.fx.shieldTaken(shielded);
    this.hud.addHitNotice(shooter.name, shooter.color, damage, now, shielded);
    if (killed) {
      this.play('death');
      if (!this.paused) this.p.haptics.pulse('death');
      this.die(shooter);
    } else if (shielded > 0 && !(damage > 0)) {
      this.play(shieldBroke ? 'shield_break' : 'shield_hit');
      if (!this.paused) this.p.haptics.pulse('shield');
    } else {
      this.play('hurt');
      if (!this.paused) this.p.haptics.pulse('hurt');
    }
  }

  // =========================================================================================================
  // Bonus targets (ADR-0034)
  // =========================================================================================================

  /** Bonus targets are on (room setting online, practice option offline). */
  private bonusesOn(): boolean {
    if (this.practice) return this.practice.bonusesEnabled;
    return !!this.p.store.room?.settings.bonuses;
  }

  /** Effects of bonus / reward messages (the state itself lives in the store / practice authority). */
  private onBonusMessage(m: BonusMessage): void {
    const now = this.p.now();
    const myId = this.myId();
    switch (m.t) {
      case 'bonus_spawn':
        // The target itself is placed by the next frame (BonusStage.step, after ArView.update refreshed the camera heading):
        // spawning here would use the heading of the last frame that needed it, possibly many seconds old.
        this.play('bonus_spawn', 0.8);
        if (!this.paused) this.p.haptics.pulse('bonus');
        break;
      case 'bonus_end':
        if (this.bonus.field.active && this.bonus.field.id === m.id) {
          if (m.reason === 'expired') this.bonus.startFizzle(now);
          else this.bonus.clear();
        }
        break;
      case 'bonus_claimed': {
        if (m.playerId !== myId) break; // others: shown by their nameplate (no kill-feed rows, A11)
        if (this.bonus.field.active && this.bonus.field.id === m.id) {
          const v = this.bonus.visual;
          if (this.bonus.onScreen) this.fx.bonusClaimed(v.x, v.y, v.size);
          this.bonus.clear();
        }
        const serverNow = this.serverNow();
        const r = m.reward;
        const kind = r.kind === 'shield' ? 'shield' : 'reward';
        this.hud.addRewardNotice(rewardText(r, m.points, serverNow), kind, now);
        this.play('bonus_claim');
        if (!this.paused) this.p.haptics.pulse('bonus');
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

  private onRespawn(e: RespawnEvent): void {
    if (e.playerId === this.myId()) this.respawnLocal();
    this.hudDirty = true;
  }

  private die(killer: { name: string; color: string } | null): void {
    if (killer) this.killer = killer;
    if (this.dead) return;
    this.dead = true;
    this.fx.death();
    this.handleWeaponEvents(this.weapon.setAlive(false, this.p.now()), this.p.now());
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
    this.handleWeaponEvents(this.weapon.setAlive(true, this.p.now()), this.p.now());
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
      this.forgetNames();
      this.fx.clear();
      this.bonus.clear();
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
      this.forgetNames();
      this.releaseTriggers();
      this.setZoom(1);
      this.bonus.clear();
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
    if (this.dead || this.paused || this.p.inputBlocked()) return false;
    if (this.practice) return true;
    const room = this.p.store.room;
    const me = this.p.store.me();
    return !!room && room.phase === 'playing' && this.p.conn.status === 'open' && !!me && me.alive;
  }

  /** FIRE was pressed. It always shoots: who somebody is, is the business of the WHO? button. */
  fireDown(): void {
    if (this.stopped || this.p.inputBlocked()) return;
    const now = this.p.now();
    this.weapon.setEnabled(this.firingAllowed());
    this.handleWeaponEvents(this.weapon.pressTrigger(now), now);
  }

  fireUp(): void {
    this.weapon.releaseTrigger();
  }

  /** Lets FIRE go, whoever holds it. */
  releaseTriggers(): void {
    this.weapon.releaseTrigger();
    this.p.releaseControls();
  }

  reload(): void {
    if (this.dead) return;
    const now = this.p.now();
    this.handleWeaponEvents(this.weapon.reload(now), now);
  }

  switchWeapon(): void {
    if (this.dead) return;
    const now = this.p.now();
    this.handleWeaponEvents(this.weapon.switchTo(undefined, now), now);
  }

  /** Scope on or off. */
  scope(): void {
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

  /** Somebody was found beside the crosshair: the shot missed them, so nothing is wrong with distance or light. */
  private someoneNear(): boolean {
    return pickAimedTarget(this.scene.bodies, this.centre, NEAR_MISS * this.width) !== null;
  }

  private fireShot(weapon: AnyWeaponId, now: number): void {
    if (this.bonus.aimed) {
      // The crosshair is on the bonus target: this shot is a claim (or a plain miss while a claim is in flight).
      const seq = ++this.seq;
      this.pending.set(seq, { weapon, trackId: null, targetId: null, zone: null, anchor: null, at: now });
      if (!this.bonus.claim(seq, weapon, now)) this.authority.sendShot(seq, weapon, null);
      this.fx.fire(weapon, { x: this.width / 2, y: this.height / 2 }, null, this.myColor());
      this.play(`shot_${weapon}` as SfxName);
      this.p.haptics.pulse('shot');
      this.lastShotSeq = seq;
      this.shotsFired++;
      this.hudDirty = true;
      return;
    }
    const aim = this.aim;
    const target = aim ? this.scene.targets[aim.index] : undefined;
    const label = aim ? this.claims[aim.index] : null;
    if (aim || this.practice || this.someoneNear()) this.shotsAtNobody = 0;
    else if (++this.shotsAtNobody >= SHOTS_AT_NOBODY && now >= this.nobodyHintAt) {
      this.shotsAtNobody = 0;
      this.nobodyHintAt = now + NOBODY_HINT_EVERY_MS;
      this.showHint('nobody_found', now);
    }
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
    this.p.haptics.pulse('shot');
    this.lastShotSeq = seq;
    this.shotsFired++;
    this.hudDirty = true;
  }

  private play(name: SfxName, volume?: number): void {
    // Hidden page (app in the background): shot events keep arriving, but nothing may sound over other apps.
    if (this.paused) return;
    this.p.sfx.play(name, volume !== undefined ? { volume } : undefined);
  }

  /**
   * One picture. The order matters: camera → people → names → drones → bonus target → aim → authority → weapon → drawing → HUD.
   * `now` is on the clock of MatchPorts.now. An exception leaves the engine usable: call it again for the next picture.
   */
  frame(now: number): void {
    if (this.stopped || this.paused) return;
    this.frames++;
    const cam = this.p.camera;
    if (this.sizeDirty) {
      this.sizeDirty = false;
      this.fx.resize(this.width, this.height, this.dpr);
      this.fx.prepare(this.myColor(), this.drones ? DRONE_COLOR : null);
      this.hudDirty = true;
    }
    const W = this.width;
    const H = this.height;

    // Viewport, video zoom / mirror, detection crop.
    const mirror = cam.facing === 'user';
    this.viewMirrored = mirror;
    this.viewport.configure({ screenW: W, screenH: H, videoW: cam.videoWidth, videoH: cam.videoHeight, zoom: this.zoom, mirror });
    this.p.showCamera(this.zoom, mirror);
    const { detector } = this.p;
    if (detector.running()) {
      const crop = this.zoom > 1.001 && cam.videoWidth > 0 ? this.viewport.visibleCrop() : FULL_FRAME;
      if (!sameCrop(crop, this.appliedCrop)) {
        detector.setCrop(crop);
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
    if (this.drones || this.bonusesOn()) this.ar.update(now, W, H, cam.facing);
    if (this.drones) this.drones.step(now, W, H, serverNow);
    this.bonus.step(now, W, H, serverNow);

    // Aim (a person or drone always wins over the bonus target, A7).
    const tol = aimTolerancePx(this.weapon.weapon, W, H);
    this.centre.x = W / 2;
    this.centre.y = H / 2;
    this.tolerance = tol;
    this.updateClaims(room, me, myId, serverNow);
    this.aim = pickAimedTarget(this.scene.bodies, this.centre, tol, this.scene.layers, this.shootable);
    this.bonus.aim(W, H, serverNow, tol, this.aimedDistance(), this.dead);
    if (this.aim && !this.bonus.aimed) this.scene.targets[this.aim.index].aimed = true;
    this.updateWho(now, room);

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
    const aimedLabel = this.aim ? this.claims[this.aim.index] : null;
    hs.crosshair = this.dead ? 'idle' : this.bonus.aimed ? 'bonus' : crosshairState(!!this.aim, aimedLabel, this.place ?? undefined);
    hs.weapon = this.weapon.weapon;
    hs.zoom = this.zoom;
    hs.reloading = this.weapon.reloadProgress(now);
    hs.switching = this.weapon.switchProgress(now);
    const maxHealth = room ? room.settings.maxHealth : 100;
    const health = me ? me.health : maxHealth;
    hs.lowHealth = me ? lowHealthIntensity(health, maxHealth, me.alive) : 0;
    hs.dead = this.dead;
    hs.protected = !!me && me.alive && me.protectedUntil !== null && me.protectedUntil > serverNow;
    hs.showSkeleton = this.p.settings.showSkeleton;
    hs.showWeapon = true;
    hs.leftHanded = this.p.settings.leftHanded;
    hs.pointers = this.pointers;
    hs.bonus = this.bonus.visual;
    hs.shield = this.myShieldLife(me, serverNow);
    hs.reducedMotion = this.reducedMotion;
    this.fx.render(now, this.visibleTargets(), hs);

    // Low-health heartbeat (only touch the audio graph when the intensity changes noticeably).
    const lh = hs.lowHealth;
    if (Math.abs(lh - this.lastHeartbeat) > 0.05 || (lh === 0) !== (this.lastHeartbeat === 0)) {
      this.p.sfx.setHeartbeat(lh);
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

  /** Distance (px) of the person or drone that keeps the crosshair from the bonus target, or null. */
  private aimedDistance(): number | null {
    // Public place: somebody at whom no shot can count is no target, so they do not stand in the way.
    return this.aim && (this.place !== 'public' || this.claims[this.aim.index]) ? this.aim.hit.distance : null;
  }

  /** What a shot at each target claims: its label; in a public place also the player whom an unnamed person's outfit points to. */
  private updateClaims(room: RoomSnapshot | null, me: PlayerState | null, myId: string | null, serverNow: number): void {
    const { targets } = this.scene;
    this.claims.length = targets.length;
    this.shootable.length = targets.length;
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      let label = t.label;
      if (!label && this.place === 'public' && room) {
        const player = playerForIdentity(this.identity.countsFor(t.trackId), myId, room);
        const slot = this.slots.get(t.trackId);
        // The label object of the slot is free: nothing is drawn on this person.
        if (player && slot) label = playerLabel(player, room, me, 0.5, serverNow, slot.label, false);
      }
      this.claims[i] = label;
      this.shootable[i] = isShootable(label);
    }
  }

  /** A stranger must not see a frame, a name or an effect on somebody else's screen: people without a name are left out. */
  private visibleTargets(): RenderTarget[] {
    if (this.place !== 'public') return this.scene.targets;
    this.drawn.length = 0;
    for (const t of this.scene.targets) if (t.label) this.drawn.push(t);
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
    this.scene.targets.length = 0;
    this.scene.bodies.length = 0;
    this.scene.layers.length = 0;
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
        if (player && room) label = playerLabel(player, room, me, t.identity.confidence, serverNow, slot.label, t.identity.sure !== false);
        slot.playerId = player ? player.id : null;
        slot.confidence = player ? t.identity.confidence : 0;
      }
      const target = slot.target;
      target.body = body;
      target.alpha = t.alpha;
      target.label = label;
      target.aimed = false;
      this.scene.targets.push(target);
      this.scene.bodies.push(body);
      this.scene.layers.push(0);
    }
    // Forget slots of tracks that are gone.
    if (this.slots.size > this.scene.targets.length) {
      for (const [id, slot] of this.slots) if (slot.frame !== frame) this.slots.delete(id);
    }
  }

  // =========================================================================================================
  // Practice drones (ADR-0031)
  // =========================================================================================================

  private setupDrones(practice: PracticeAuthority, opts: MatchOptions): void {
    const count = typeof opts.drones === 'number' && Number.isFinite(opts.drones) ? Math.max(0, Math.floor(opts.drones)) : DRONE_COUNT;
    if (count === 0) return;
    this.drones = new DroneStage(this.ar, this.scene, practice, this.startedAt, { count, seed: opts.seed });
    for (const slot of this.drones.slots) this.pointers.push(slot.pointer);
    // Android / desktop: listen right away (no permission needed). iOS asked from the Practice tap already.
    this.startMotion();
  }

  private startMotion(): void {
    if (this.motionStarted) return;
    this.motionStarted = true;
    this.p.motion.start();
  }

  /** The practice motion chip: ask for the sensor (user gesture) or, in world mode, bring the drones back. */
  motionTapped(): void {
    if (this.ar.world) {
      this.recenter();
      return;
    }
    // iOS: requestPermission() must run inside this tap; request() calls it first thing.
    this.p.motion
      .request()
      .then(() => {
        this.hudDirty = true;
      })
      .catch(() => undefined);
    this.hudDirty = true;
  }

  /** Turns the drone group so it is centred in front of the camera again (world mode). */
  recenter(): void {
    if (!this.drones || !this.ar.world) return;
    this.drones.recenter(this.p.now());
    this.play('ui_tap', 0.6);
    this.hudDirty = true;
  }

  private practiceMotion(): MatchDebugState['practiceMotion'] {
    if (!this.drones) return null;
    if (this.ar.world) return 'motion';
    if (this.p.camera.facing === 'user') return 'fallback';
    const st = this.p.motion.state;
    if (st === 'denied') return this.touchDevice ? 'denied' : 'fallback';
    if (st === 'pending' || st === 'idle') return 'pending';
    return 'fallback';
  }

  private motionView(now: number): MotionHudView {
    const none: MotionHudView = { chip: null, chipMuted: false, recenter: false };
    if (!this.drones) return none;
    if (this.ar.world) {
      const lost = now - this.drones.lastSeenAt > LOST_HINT_MS;
      return { chip: lost ? 'TARGETS ARE AROUND YOU · TAP TO BRING THEM BACK' : null, chipMuted: false, recenter: true };
    }
    if (this.p.camera.facing === 'user') return none;
    const m = this.p.motion;
    const st = m.state;
    if (st === 'denied') {
      if (!this.touchDevice) return none;
      return { chip: 'MOTION BLOCKED · TARGETS MOVE ON SCREEN. TO ALLOW MOTION, CLOSE AND REOPEN THE APP', chipMuted: true, recenter: false };
    }
    if (m.needsGesture && (st !== 'pending' || now - this.startedAt > MOTION_CHIP_DELAY_MS)) {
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
    const motion = this.place === 'public' && !this.p.movementRefused() ? this.p.motion.state : null;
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
    const f = this.bonus.field;
    const bonusTimer = f.active && !this.bonus.onScreen && this.bonus.visual.state !== 'fizzle' ? secondsLeft(f.expiresAt - serverNow) : null;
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
      pingMs: this.practice ? null : this.p.conn.rttMs,
      connectionLost: !this.practice && this.p.conn.status !== 'open',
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
      who: this.whoShown,
      hint: this.hint,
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
  // Debug data and hooks for tests
  // =========================================================================================================

  /** Tests: moves the screen-mode bonus target under the crosshair (true when there was one). */
  centerBonus(): boolean {
    if (!this.bonus.field.active) return false;
    this.bonus.field.centre();
    return true;
  }

  /** Tuning on real phones: camera field of view (degrees along the picture's long side). */
  setFov(deg: number): void {
    if (Number.isFinite(deg) && deg >= 20 && deg <= 130) this.ar.fovDeg = deg;
  }

  debug(): MatchDebugState {
    const now = this.p.now();
    const room = this.room();
    const me = this.me();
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
        foundBy: t.foundBy ?? 'skeleton',
      };
    });
    return {
      phase: this.practice ? 'practice' : room ? room.phase : null,
      myHealth: me ? me.health : this.practice ? 100 : 0,
      alive: this.practice ? true : !!me && me.alive,
      weapon: this.weapon.weapon,
      ammo: this.weapon.ammo(),
      tracks,
      lastShotSeq: this.lastShotSeq,
      hitsConfirmed: this.hitsConfirmed,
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
      firingAllowed: this.firingAllowed(),
      connection: this.practice ? 'practice' : this.p.conn.status,
      frames: this.frames,
      detections: this.detections,
      screen: { w: this.width, h: this.height },
      targets: this.scene.targets.map((t) => ({
        trackId: t.trackId,
        playerId: t.label ? t.label.playerId : '',
        name: t.label ? t.label.name : '',
        relation: t.label ? t.label.relation : 'unknown',
        health: t.label ? t.label.health : 0,
        maxHealth: t.label ? t.label.maxHealth : 0,
        alive: t.label ? t.label.alive : false,
        protected: t.label ? t.label.protected : false,
        confidence: t.label ? round2(t.label.confidence) : 0,
        sure: t.label ? t.label.sure !== false : false,
        aimed: t.aimed,
        headTop: { x: round1(t.body.headTop.x), y: round1(t.body.headTop.y) },
        origin: { x: round1(t.body.origin.x), y: round1(t.body.origin.y) },
        shield: !!t.label?.shield,
        special: t.label?.special ?? null,
      })),
      practice: this.practice ? { ...this.practice.stats } : null,
      bonus: this.bonus.field.active
        ? {
            id: this.bonus.field.id,
            state: this.bonus.visual.state,
            onScreen: this.bonus.onScreen,
            hittable: this.bonus.field.hittable(this.serverNow()),
            aimed: this.bonus.aimed,
            x: round1(this.bonus.visual.x),
            y: round1(this.bonus.visual.y),
            world: this.bonus.field.mode === 'world',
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
      who: this.whoShown && this.whoButton.trackId !== null ? { trackId: this.whoButton.trackId, ...this.whoShown } : null,
      hint: this.hint,
      drawn: this.visibleTargets().length,
      movement: this.movement ? { sent: this.movement.sent, received: this.movement.received } : null,
      practiceMotion: this.practiceMotion(),
      motionState: this.drones || this.place === 'public' ? this.p.motion.state : null,
      fov: this.ar.fovDeg,
      focal: round1(this.ar.focal),
      heading: { az: round1(this.ar.view.headingAz), el: round1(this.ar.view.headingEl) },
      drones: this.drones
        ? this.drones.field.drones.map((d, i) => {
            const slot = this.drones!.slots[i];
            const pose = this.drones!.field.poseAt(i, now, createPose());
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
