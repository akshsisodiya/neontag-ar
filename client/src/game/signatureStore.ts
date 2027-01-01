// Persists the player's outfit signature (calibration result) in localStorage under 'neontag.signature', so a
// scan survives reloads and can be uploaded again when joining a new room.

import { DESCRIPTOR_LENGTH } from '../../../shared/constants';
import type { ClientMessage, PlayerState } from '../../../shared/protocol';
import { isValidOutfit } from '../../../shared/rules';

export const SIGNATURE_STORAGE_KEY = 'neontag.signature';

export interface SavedSignature {
  signature: number[];
  /** The newer description as text; null in a scan saved by an older version: it stays usable, but a new one is better. */
  outfit: string | null;
  swatch: string;
  /** Date.now() of the scan, or of the last "Still wearing this? Yes". 0 = not known (saved by an old version). */
  savedAt: number;
}

/** After this long the clothes are probably others: ask "Still wearing this?" before the scan is used again. */
export const SCAN_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** True when the player has to be asked first. A time in the future (the phone's clock was changed) says nothing, so it counts as old. */
export function isOldScan(scan: Pick<SavedSignature, 'savedAt'>, now = Date.now()): boolean {
  const age = now - scan.savedAt;
  return !(age >= 0 && age < SCAN_MAX_AGE_MS);
}

/**
 * After joining or a reconnect: the saved scan when the server should get it, else null. That is when the server has none or another
 * one (a scan made without a connection), and it is not too old. `me` = my PlayerState.
 */
export function scanToSend(saved: SavedSignature | null, me: Pick<PlayerState, 'signature' | 'outfit'> | null, now = Date.now()): SavedSignature | null {
  if (!saved || isOldScan(saved, now)) return null;
  const signature = me?.signature;
  const same = signature?.length === saved.signature.length && saved.signature.every((v, i) => Math.abs(v - signature[i]) < SERVER_ROUNDING);
  // An older server does not know the newer description, and a saved scan without it has nothing to add.
  const sameOutfit = !saved.outfit || me?.outfit === undefined || me.outfit === saved.outfit;
  return same && sameOutfit ? null : saved;
}

/** Scanned, but with an older version of the app: recognised by the old description only. The lobby suggests a new scan. */
export function wantsBetterScan(me: Pick<PlayerState, 'signature' | 'outfit'> | null | undefined): boolean {
  return !!me?.signature && me.outfit === null;
}

/** The message that gives a scan to the room. */
export function signatureMessage(scan: Pick<SavedSignature, 'signature' | 'outfit' | 'swatch'>): ClientMessage {
  const { signature, swatch, outfit } = scan;
  return { t: 'signature', signature, swatch, outfit };
}

/** The server rounds the numbers of a scan to fewer digits. */
const SERVER_ROUNDING = 1e-3;

/** The subset of the Storage API used here (injectable for tests). */
export type SignatureStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SWATCH_RE = /^#[0-9a-fA-F]{6}$/;

function defaultStorage(): SignatureStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    // Accessing localStorage throws when storage is blocked (privacy settings, sandboxed frames).
    return null;
  }
}

/** Same rule as the server: exactly DESCRIPTOR_LENGTH finite numbers in [0, 1]. */
export function isValidSignature(sig: unknown): sig is number[] {
  return (
    Array.isArray(sig) &&
    sig.length === DESCRIPTOR_LENGTH &&
    sig.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)
  );
}

export function isValidSwatch(swatch: unknown): swatch is string {
  return typeof swatch === 'string' && SWATCH_RE.test(swatch);
}

/** Stores a calibration result with the time of now; also for "Still wearing this? Yes" with the saved scan. Returns false when it is invalid or storage is unavailable / full. */
export function saveSignature(
  result: { signature: number[]; swatch: string; outfit?: string | null },
  storage: SignatureStorage | null = defaultStorage(),
): boolean {
  if (!storage || !isValidSignature(result.signature) || !isValidSwatch(result.swatch)) return false;
  const value: SavedSignature = {
    signature: result.signature.slice(),
    outfit: isValidOutfit(result.outfit) ? result.outfit : null,
    swatch: result.swatch,
    savedAt: Date.now(),
  };
  try {
    storage.setItem(SIGNATURE_STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** The stored signature, or null when there is none or it is unreadable / invalid. */
export function loadSavedSignature(storage: SignatureStorage | null = defaultStorage()): SavedSignature | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(SIGNATURE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { signature, outfit, swatch, savedAt } = parsed as { signature?: unknown; outfit?: unknown; swatch?: unknown; savedAt?: unknown };
    if (!isValidSignature(signature) || !isValidSwatch(swatch)) return null;
    return { signature: signature.slice(), outfit: isValidOutfit(outfit) ? outfit : null, swatch, savedAt: typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : 0 };
  } catch {
    return null;
  }
}

export function clearSavedSignature(storage: SignatureStorage | null = defaultStorage()): void {
  try {
    storage?.removeItem(SIGNATURE_STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing to clear.
  }
}
