// Persists the player's outfit signature (calibration result) in localStorage under 'neontag.signature', so a
// scan survives reloads and can be uploaded again when joining a new room.

import { DESCRIPTOR_LENGTH } from '../../../shared/constants';

export const SIGNATURE_STORAGE_KEY = 'neontag.signature';

export interface SavedSignature {
  signature: number[];
  swatch: string;
}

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

/** Stores a calibration result. Returns false when it is invalid or storage is unavailable / full. */
export function saveSignature(
  result: { signature: number[]; swatch: string },
  storage: SignatureStorage | null = defaultStorage(),
): boolean {
  if (!storage || !isValidSignature(result.signature) || !isValidSwatch(result.swatch)) return false;
  const value: SavedSignature & { savedAt: number } = {
    signature: result.signature.slice(),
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
    const { signature, swatch } = parsed as { signature?: unknown; swatch?: unknown };
    if (!isValidSignature(signature) || !isValidSwatch(swatch)) return null;
    return { signature: signature.slice(), swatch };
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
