// Crypto-random identifiers: player ids, resume tokens and room codes.

import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from '../shared/constants';

/** Source of fresh identifiers (injectable so tests can make them deterministic). */
export interface IdSource {
  playerId(): string;
  token(): string;
  roomCode(): string;
}

/** 9 random bytes -> 12 url-safe base64 characters (72 bits). */
export function newPlayerId(): string {
  return randomBytes(9).toString('base64url');
}

/** 18 random bytes -> 24 url-safe base64 characters (144 bits). */
export function newToken(): string {
  return randomBytes(18).toString('base64url');
}

/** ROOM_CODE_LENGTH characters of ROOM_CODE_ALPHABET, each drawn uniformly (randomInt is unbiased). */
export function newRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  return code;
}

export const cryptoIds: IdSource = {
  playerId: newPlayerId,
  token: newToken,
  roomCode: newRoomCode,
};

/** Constant-time string comparison (for resume tokens). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    // Still spend comparable time so the length is not trivially observable.
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}
