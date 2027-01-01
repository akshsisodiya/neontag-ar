// The reuse map in code: every module of the web app that the native app runs unchanged. Import game logic from here,
// never by a path into ../client or ../shared, and never copy it. A module may only be added when it needs no browser API,
// or gets it by injection (docs/design/native-app.md, "Reuse map").

import * as palette from '../../../client/src/fx/palette';

// Rules, constants and protocol shared with the server.
export * from '../../../shared/constants';
export * from '../../../shared/protocol';
export * from '../../../shared/rules';
export * from '../../../shared/bonus';
export * from '../../../client/src/types';

// Connection, room state and settings.
export * from '../../../client/src/net/Connection';
export * from '../../../client/src/net/serverClock';
export * from '../../../client/src/state/RoomStore';
export {
  readRelaunch,
  type KeyValueStorage,
  type SlotClaim,
  type SlotLock,
  type StoredSession,
} from '../../../client/src/state/roomSession';
export * from '../../../client/src/state/settings';

// Vision after detection: descriptors, tracking, identity, outfit scan, body shapes, screen mapping.
export * from '../../../client/src/ar/descriptor';
export * from '../../../client/src/ar/outfit';
export * from '../../../client/src/ar/frameMath';
export * from '../../../client/src/ar/Tracker';
export * from '../../../client/src/ar/IdentityResolver';
export * from '../../../client/src/ar/Calibration';
export * from '../../../client/src/ar/BodyModel';
export * from '../../../client/src/ar/Viewport';
export * from '../../../client/src/ar/devicePose';

// Movement of the phones: names in a public place.
export * from '../../../client/src/ar/phoneMotion';
export * from '../../../client/src/ar/movement';
export * from '../../../client/src/ar/clockSync';
export * from '../../../client/src/game/movementLink';
export * from '../../../client/src/ui/motionConsent';

// Game.
export * from '../../../client/src/game/WeaponState';
export {
  aimTolerancePx,
  buildShotClaim,
  crosshairState,
  dummyLabel,
  identityCandidates,
  isLegacyClient,
  isShootable,
  pickAimedTarget,
  playerColor,
  playerForIdentity,
  playerLabel,
  relationTo,
  shieldLabel,
  specialLabel,
  type AimResult,
  type DummyInfo,
} from '../../../client/src/game/targeting';
export {
  clearSavedSignature,
  isOldScan,
  loadSavedSignature,
  saveSignature,
  scanToSend,
  signatureMessage,
  wantsBetterScan,
  SCAN_MAX_AGE_MS,
  type SavedSignature,
} from '../../../client/src/game/signatureStore';
export * from '../../../client/src/game/PracticeAuthority';
export * from '../../../client/src/game/bonusClaim';
export * from '../../../client/src/game/bonusTarget';
export * from '../../../client/src/game/drones';
export * from '../../../client/src/game/droneBody';
export * from '../../../client/src/game/pointers';
export * from '../../../client/src/game/hudFormat';
export * from '../../../client/src/game/hudView';
export * from '../../../client/src/game/hudRows';
export * from '../../../client/src/game/arView';
export * from '../../../client/src/game/droneStage';
export * from '../../../client/src/game/bonusStage';
export * from '../../../client/src/game/whoButton';
export * from '../../../client/src/game/scanGuide';
export * from '../../../client/src/game/lookAlikes';
export * from '../../../client/src/game/recognitionReport';
export * from '../../../client/src/game/matchPorts';
export * from '../../../client/src/game/MatchEngine';

// The match graphics (ADR-0055): the web app's own engine, drawing on src/draw/skiaCanvas.ts.
export { FxEngine } from '../../../client/src/fx/FxEngine';
export { GfxStore, type GfxManifest } from '../../../client/src/fx/gfx';

// Colours, curves, nameplate numbers, places on a body. Names of the sounds. And which vibration belongs to what.
export { palette };
export { healthColorCss } from '../../../client/src/fx/color';
export { clamp, clamp01, easeOutCubic, easeOutQuad, heartbeatPulse, lerp, springStep, type Spring } from '../../../client/src/fx/easing';
export { anchorToScreen, plateScale } from '../../../client/src/fx/anchor';
export * from '../../../client/src/fx/plate';
export * from '../../../client/src/fx/aimState';
export * from '../../../client/src/audio/Haptics';
export * from '../../../client/src/audio/names';

// Texts and routing.
export * from '../../../client/src/ui/errors';
export * from '../../../client/src/ui/format';
export * from '../../../client/src/ui/routing';
export * from '../../../client/src/ui/steady';

// The squad stage of the lobby: who stands where, labels, characters, words of the bars and sheets.
export * from '../../../client/src/ui/lobby/looks';
export * from '../../../client/src/ui/lobby/squad';
export * from '../../../client/src/ui/lobby/lobbyView';
export { qrGeometry } from '../../../client/src/ui/qrGeometry';
