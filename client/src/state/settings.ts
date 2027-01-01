// Local (per-device) preferences persisted in localStorage['neontag.settings'].

import { MAX_NAME_LENGTH } from '../../../shared/constants';
import { isValidLook } from '../../../shared/rules';
import type { LocalSettings, ModelVariant } from '../types';
import type { KeyValueStorage } from './roomSession';

export const SETTINGS_STORAGE_KEY = 'neontag.settings';

export const DEFAULT_LOCAL_SETTINGS: Readonly<LocalSettings> = Object.freeze({
  name: '',
  // The lite model runs ~3x faster on phones; 'full' is more robust at distance.
  model: 'lite',
  muted: false,
  haptics: true,
  showSkeleton: false,
  leftHanded: false,
  motionRefused: false,
  look: null,
  testerReport: false,
});

function defaultLocalStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Keeps a typed name within MAX_NAME_LENGTH code points (the server sanitizes it fully). */
export function clampName(raw: string): string {
  const noControls = raw.replace(/[\u0000-\u001f\u007f]/g, '');
  const cps = Array.from(noControls);
  return cps.length > MAX_NAME_LENGTH ? cps.slice(0, MAX_NAME_LENGTH).join('') : noControls;
}

function isModel(x: unknown): x is ModelVariant {
  return x === 'lite' || x === 'full';
}

/** Validated subset of a settings patch (unknown keys and wrong types are dropped). */
export function sanitizeSettingsPatch(patch: unknown): Partial<LocalSettings> {
  if (typeof patch !== 'object' || patch === null) return {};
  const p = patch as Record<string, unknown>;
  const out: Partial<LocalSettings> = {};
  if (typeof p.name === 'string') out.name = clampName(p.name);
  if (isModel(p.model)) out.model = p.model;
  if (typeof p.muted === 'boolean') out.muted = p.muted;
  if (typeof p.haptics === 'boolean') out.haptics = p.haptics;
  if (typeof p.showSkeleton === 'boolean') out.showSkeleton = p.showSkeleton;
  if (typeof p.leftHanded === 'boolean') out.leftHanded = p.leftHanded;
  if (typeof p.motionRefused === 'boolean') out.motionRefused = p.motionRefused;
  if (typeof p.testerReport === 'boolean') out.testerReport = p.testerReport;
  if (p.look === null || isValidLook(p.look)) out.look = p.look;
  return out;
}

/** Parses stored settings; anything missing or invalid falls back to the defaults. */
export function parseSettings(raw: string | null): LocalSettings {
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  return { ...DEFAULT_LOCAL_SETTINGS, ...sanitizeSettingsPatch(parsed) };
}

export function loadSettings(storage: KeyValueStorage | null = defaultLocalStorage()): LocalSettings {
  if (!storage) return { ...DEFAULT_LOCAL_SETTINGS };
  try {
    return parseSettings(storage.getItem(SETTINGS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_LOCAL_SETTINGS };
  }
}

export function storeSettings(settings: LocalSettings, storage: KeyValueStorage | null = defaultLocalStorage()): void {
  try {
    storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Quota exceeded / storage blocked: settings stay in memory for this session.
  }
}
