// Runtime validation of every message a client sends. Never trust input shapes: the result is a
// fully typed ClientMessage built from scratch (unknown extra fields are dropped).

import { LOOK_COUNT, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION, type TeamId } from '../shared/constants';
import { parseMotionBatch } from '../shared/motionWire';
import type { ClientMessage, ErrorCode, ShotClaim } from '../shared/protocol';
import {
  clampAnchor,
  isHitZone,
  isValidSettingsPatch,
  isValidOutfit,
  isValidSignature,
  isAnyWeaponId,
  isValidLook,
  isValidSwatch,
} from '../shared/rules';

export type ParseResult =
  | { ok: true; msg: ClientMessage }
  | { ok: false; code: ErrorCode; message: string };

/** Raw names longer than this are rejected outright (sanitizeName keeps 16 code points anyway). */
export const MAX_RAW_NAME_LENGTH = 256;
const MAX_CODE_LENGTH = 32;
const MAX_ID_LENGTH = 64;
const MAX_TOKEN_LENGTH = 128;

class ValidationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const bad = (message: string): never => {
  throw new ValidationError('BAD_REQUEST', message);
};

type Obj = Record<string, unknown>;

function str(o: Obj, key: string, maxLength: number): string {
  const v = o[key];
  if (typeof v !== 'string') return bad(`"${key}" must be a string`);
  if (v.length > maxLength) return bad(`"${key}" is too long`);
  return v;
}

function finiteNumber(o: Obj, key: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`"${key}" must be a finite number`);
  return v;
}

function bool(o: Obj, key: string): boolean {
  const v = o[key];
  if (typeof v !== 'boolean') return bad(`"${key}" must be a boolean`);
  return v;
}

/**
 * create / join / resume carry the protocol version: an integer in [MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]
 * is accepted and returned (older clients keep working, ADR-0034); anything else is a mismatch.
 */
function checkVersion(o: Obj): number {
  const v = o.v;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_PROTOCOL_VERSION || v > PROTOCOL_VERSION) {
    throw new ValidationError(
      'VERSION_MISMATCH',
      `Protocol version mismatch (server speaks v${PROTOCOL_VERSION}). Please reload the page.`,
    );
  }
  return v;
}

function shotClaim(raw: unknown): ShotClaim | null {
  // A missing `hit` is treated like an explicit null (a miss).
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return bad('"hit" must be an object or null');
  const h = raw as Obj;
  const targetId = str(h, 'targetId', MAX_ID_LENGTH);
  if (!isHitZone(h.zone)) return bad('"hit.zone" must be head, torso or limb');
  // Anchors are cosmetic: anything invalid becomes null instead of failing the shot (SPEC 4.3).
  return { targetId, zone: h.zone, anchor: clampAnchor(h.anchor) };
}

function build(o: Obj, t: string): ClientMessage {
  switch (t) {
    case 'create':
      return { t, v: checkVersion(o), name: str(o, 'name', MAX_RAW_NAME_LENGTH) };
    case 'join':
      return {
        t,
        v: checkVersion(o),
        code: str(o, 'code', MAX_CODE_LENGTH),
        name: str(o, 'name', MAX_RAW_NAME_LENGTH),
      };
    case 'resume':
      return {
        t,
        v: checkVersion(o),
        code: str(o, 'code', MAX_CODE_LENGTH),
        playerId: str(o, 'playerId', MAX_ID_LENGTH),
        token: str(o, 'token', MAX_TOKEN_LENGTH),
      };
    case 'leave':
    case 'start':
    case 'end':
    case 'lobby':
      return { t };
    case 'name':
      if (o.look === undefined) return { t, name: str(o, 'name', MAX_RAW_NAME_LENGTH) };
      if (!isValidLook(o.look)) return bad(`"look" must be a whole number from 0 to ${LOOK_COUNT - 1}`);
      return { t, name: str(o, 'name', MAX_RAW_NAME_LENGTH), look: o.look };
    case 'ready':
      // `motion` is a hint for the lobby: absent (older clients) = nothing said.
      return o.motion === undefined ? { t, ready: bool(o, 'ready') } : { t, ready: bool(o, 'ready'), motion: bool(o, 'motion') };
    case 'team': {
      const team = o.team;
      if (team !== 0 && team !== 1) return bad('"team" must be 0 or 1');
      return { t, team: team as TeamId };
    }
    case 'signature': {
      const signature = o.signature;
      const swatch = o.swatch;
      if (signature !== null && !isValidSignature(signature)) {
        return bad('"signature" must be null or an array of finite numbers in [0, 1] of the descriptor length');
      }
      if (swatch !== null && !isValidSwatch(swatch)) return bad('"swatch" must be null or #RRGGBB');
      // Absent (older clients) = no newer description.
      const outfit = o.outfit ?? null;
      if (outfit !== null && !isValidOutfit(outfit)) return bad('"outfit" must be null or "1:" and 96 base64 characters');
      return { t, signature, swatch, outfit };
    }
    case 'settings': {
      const settings = o.settings;
      if (!isValidSettingsPatch(settings)) return bad('"settings" contains unknown keys or values');
      return { t, settings: { ...settings } };
    }
    case 'kick':
      return { t, playerId: str(o, 'playerId', MAX_ID_LENGTH) };
    case 'shot': {
      const seq = finiteNumber(o, 'seq');
      if (!Number.isSafeInteger(seq) || seq < 0) return bad('"seq" must be a non-negative integer');
      const weapon = o.weapon;
      if (!isAnyWeaponId(weapon)) return bad('"weapon" is not a known weapon');
      const hit = shotClaim(o.hit);
      if (o.bonus === undefined) return { t, seq, weapon, hit };
      const bonus = o.bonus;
      if (typeof bonus !== 'number' || !Number.isSafeInteger(bonus) || bonus < 1) {
        return bad('"bonus" must be a positive integer');
      }
      if (hit !== null) return bad('"bonus" requires "hit": null');
      return { t, seq, weapon, hit, bonus };
    }
    case 'motion': {
      const batch = parseMotionBatch(o);
      return batch ? { t, ...batch } : bad('"motion" is not a valid batch');
    }
    case 'ping':
      return { t, id: finiteNumber(o, 'id'), clientTime: finiteNumber(o, 'clientTime') };
    default:
      return bad(`Unknown message type "${t}"`);
  }
}

/** Validates an already-parsed JSON value. */
export function validateClientMessage(value: unknown): ParseResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'Message must be a JSON object' };
  }
  const o = value as Obj;
  if (typeof o.t !== 'string') return { ok: false, code: 'BAD_REQUEST', message: 'Message type "t" is missing' };
  try {
    return { ok: true, msg: build(o, o.t) };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, code: err.code, message: err.message };
    throw err;
  }
}

/** Parses and validates one text frame. */
export function parseClientMessage(text: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, code: 'BAD_REQUEST', message: 'Malformed JSON' };
  }
  return validateClientMessage(value);
}
