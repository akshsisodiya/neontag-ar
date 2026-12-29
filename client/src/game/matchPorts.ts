// What MatchEngine needs from the outside (SPEC §7.3). The web page (GameController) and the native app each pass in their own.

import type { AbsoluteRotations, CompassEvents } from '../ar/phoneMotion';
import type {
  CameraController,
  ConnectionApi,
  CropRect,
  FxEngineApi,
  HapticsApi,
  LocalSettings,
  MotionSensorApi,
  RoomStoreApi,
  SfxEngineApi,
} from '../types';
import type { HudView, KillFeedEntry, MotionHudView } from './hudView';
import type { ServerClock } from './movementLink';

/** Shows the numbers, names and messages. Implemented by the web page's `Hud`. Times are on the clock of MatchPorts.now. */
export interface MatchHud {
  /** At most every 100 ms, and in the next frame after something important. */
  update(v: HudView): void;
  /** Practice: the motion sensor hint. */
  setMotion(v: MotionHudView): void;
  /** After update(): kill feed rows and notices that are old enough go away. */
  tick(now: number): void;
  addKill(entry: KillFeedEntry, now: number): void;
  addHitNotice(shooter: string, color: string, amount: number, now: number, shielded?: number): void;
  addRewardNotice(text: string, kind: 'reward' | 'shield' | 'end', now: number): void;
  /** A new match: no kill feed rows and notices from the last one. */
  clearTransient(): void;
  setCountdown(text: string | null, tilt?: boolean): void;
  setCenterMessage(text: string | null): void;
  setDeath(info: { killerName: string | null; killerColor: string | null; respawnInMs: number | null; respawnTotalMs: number } | null): void;
}

export interface MatchPorts {
  readonly store: RoomStoreApi;
  readonly conn: Pick<ConnectionApi, 'send' | 'status' | 'rttMs' | 'onMessage' | 'onStatus'>;
  /** Server time of now() values, for comparing movement (ADR-0044). */
  readonly clock: ServerClock;
  readonly motion: MotionSensorApi;
  /** Where the compass comes from (the browser's window, or the native sensor); without it this phone sends no compass. */
  readonly compass?: CompassEvents | AbsoluteRotations;
  readonly camera: Pick<CameraController, 'facing' | 'videoWidth' | 'videoHeight'>;
  /** The pose detector. Its frames come in through MatchEngine.onDetection(). */
  readonly detector: { running(): boolean; setCrop(crop: CropRect): void };
  readonly fx: Pick<
    FxEngineApi,
    | 'resize'
    | 'prepare'
    | 'render'
    | 'fire'
    | 'confirmHit'
    | 'blocked'
    | 'remoteFire'
    | 'remoteImpact'
    | 'shieldHit'
    | 'damageTaken'
    | 'shieldTaken'
    | 'bonusClaimed'
    | 'death'
    | 'respawn'
    | 'reload'
    | 'switchWeapon'
    | 'clear'
  >;
  readonly hud: MatchHud;
  readonly sfx: Pick<SfxEngineApi, 'play' | 'setHeartbeat'>;
  readonly haptics: Pick<HapticsApi, 'pulse'>;
  readonly settings: Pick<LocalSettings, 'showSkeleton' | 'leftHanded'>;
  /** Milliseconds, the same clock as DetectionFrame.captureTime and the `now` of frame(): performance.now(). */
  now(): number;
  /** Something covers the game (menu, question, "turn your phone"): no shots and no "Anna?". The match goes on. */
  inputBlocked(): boolean;
  /** The player does not want to share movement (motionConsent.ts). Nothing is sent then. */
  movementRefused(): boolean;
  /** A held FIRE counts as let go (out, page hidden, match over): its button has to look like it. */
  releaseControls(): void;
  /** Every frame: how the camera picture is shown. */
  showCamera(zoom: number, mirror: boolean): void;
}
