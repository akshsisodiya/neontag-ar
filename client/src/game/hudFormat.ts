// Pure formatting / text helpers for the game HUD and the calibration screen (unit-tested, no DOM).

import { BONUS_POINTS, WEAPONS } from '../../../shared/constants';
import type { AnyWeaponId } from '../../../shared/constants';
import type { Reward } from '../../../shared/protocol';
import { isBonusWeaponId, weaponDef } from '../../../shared/rules';
import type { CalibrationStatus, CameraErrorCode } from '../types';
import type { FireState, MatchHint, WhoView } from './hudView';

/** Match clock "m:ss" (seconds rounded up so 0:00 means time is up). */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export type PingLevel = 'none' | 'good' | 'ok' | 'bad';

export function pingLevel(rttMs: number): PingLevel {
  if (!Number.isFinite(rttMs) || rttMs <= 0) return 'none';
  if (rttMs < 120) return 'good';
  if (rttMs < 250) return 'ok';
  return 'bad';
}

export function formatPing(rttMs: number): string {
  return pingLevel(rttMs) === 'none' ? '-- ms' : `${Math.round(rttMs)} ms`;
}

export type HealthLevel = 'high' | 'mid' | 'low';

export function healthLevel(health: number, maxHealth: number): HealthLevel {
  const f = maxHealth > 0 ? health / maxHealth : 0;
  if (f > 0.6) return 'high';
  if (f > 0.3) return 'mid';
  return 'low';
}

/** Low-health screen effect intensity 0..1 (starts below 40 % health, full at 10 %). */
export function lowHealthIntensity(health: number, maxHealth: number, alive: boolean): number {
  if (!alive || maxHealth <= 0) return 0;
  const f = health / maxHealth;
  return Math.max(0, Math.min(1, (0.4 - f) / 0.3));
}

/** Countdown overlay text for the time left until the match starts. */
export function countdownText(remainingMs: number): '3' | '2' | '1' | 'GO' {
  if (!(remainingMs > 0)) return 'GO';
  const n = Math.ceil(remainingMs / 1000);
  return n >= 3 ? '3' : n === 2 ? '2' : '1';
}

const SHORT_NAMES: Record<AnyWeaponId, string> = { blaster: 'PISTOL', rifle: 'RIFLE', rail: 'RAIL', nova: 'NOVA' };

/** Short weapon label for buttons and the kill feed. */
export function weaponShortName(id: AnyWeaponId): string {
  return SHORT_NAMES[id] ?? String(id).toUpperCase();
}

export function weaponName(id: AnyWeaponId): string {
  return weaponTitle(id).toUpperCase();
}

function isKnownWeapon(id: AnyWeaponId): boolean {
  return isBonusWeaponId(id) || Object.prototype.hasOwnProperty.call(WEAPONS, id);
}

/** Weapon panel title in the weapon's own casing ("Pulse Rifle"). */
export function weaponTitle(id: AnyWeaponId): string {
  return isKnownWeapon(id) ? weaponDef(id).name : String(id);
}

/** Weapon panel caption: fire mode and body-hit damage ("Auto · 10 dmg", "Bonus · 70 dmg"). */
export function weaponCaption(id: AnyWeaponId): string {
  if (!isKnownWeapon(id)) return '';
  const def = weaponDef(id);
  const mode = isBonusWeaponId(id) ? 'Bonus' : def.automatic ? 'Auto' : 'Semi';
  return `${mode} · ${def.damage.torso} dmg`;
}

/** Magazine meter: one cell per round up to 10 cells; `filled` rounds up so the last round still shows a cell. */
export function ammoCells(ammo: number, magazine: number): { cells: number; filled: number } {
  const mag = Number.isFinite(magazine) ? Math.max(0, Math.floor(magazine)) : 0;
  if (mag <= 0) return { cells: 1, filled: 0 };
  const cells = Math.min(10, mag);
  const a = Math.max(0, Math.min(mag, Number.isFinite(ammo) ? ammo : 0));
  return { cells, filled: Math.max(0, Math.min(cells, Math.ceil((a / mag) * cells - 1e-9))) };
}

/** The magazine is nearly empty (a quarter, at least one round). */
export function isLowAmmo(ammo: number, magazine: number): boolean {
  return ammo <= Math.max(1, Math.floor(magazine * 0.25));
}

/** The button beside the crosshair: "WHO?" or "NOT ANNA". */
export function whoLabel(who: Pick<WhoView, 'kind' | 'name'>): string {
  return who.kind === 'not' ? `NOT ${(who.name ?? '').toUpperCase()}`.trim() : 'WHO?';
}

const HINTS: Record<MatchHint, string> = {
  looks_different: 'Looks different from the scan. Tap WHO?',
  nobody_found: 'Step closer or find more light',
};

export function hintText(hint: MatchHint): string {
  return HINTS[hint];
}

/** Text on the FIRE button. `confirm` is never true any more; it goes with HudView.confirmReady. */
export function fireLabel(state: FireState, confirm = false): string {
  if (confirm) return 'YES';
  switch (state) {
    case 'reloading':
      return 'RELOAD';
    case 'switching':
      return 'SWITCH';
    case 'dead':
      return '—';
    default:
      return 'FIRE';
  }
}

/** Text on the SCOPE button: the zoom that a press brings. */
export function scopeLabel(zoom: number, scopeZoom: number): string {
  return zoom > 1.001 ? '×1' : `×${scopeZoom}`;
}

// ---------------------------------------------------------------------------------------------------------
// Bonus targets (ADR-0034). ◆ is the one bonus glyph; ◇ marks the bonus shield.
// ---------------------------------------------------------------------------------------------------------

export const BONUS_GLYPH = '◆';
export const SHIELD_GLYPH = '◇';

/** "◆ 75": bonus points next to K/D. */
export function formatBonusPoints(points: number): string {
  return `${BONUS_GLYPH} ${Math.max(0, Math.round(Number.isFinite(points) ? points : 0))}`;
}

/** Whole seconds left (rounded up, never negative). */
export function secondsLeft(ms: number): number {
  return Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000));
}

/**
 * Timer pill text: the match clock, plus " · ◆ 8" while the local bonus target is alive but off screen.
 * No clock (practice): just "◆ 8".
 */
export function timerText(timerMs: number | null, bonusSec: number | null): string {
  const clock = timerMs === null ? '' : formatClock(timerMs);
  if (bonusSec === null) return clock;
  const suffix = `${BONUS_GLYPH} ${Math.max(0, Math.round(bonusSec))}`;
  return clock ? `${clock} · ${suffix}` : suffix;
}

/** "◇ 7s": the bonus shield's seconds left after HP. */
export function shieldText(msLeft: number): string {
  return `${SHIELD_GLYPH} ${secondsLeft(msLeft)}s`;
}

/** Notice-slot line for a claimed bonus: "◆ NOVA CANNON · 15 s · +25", "◆ SHIELD · 10 s · +25", "◆ +40 HEALTH · +25". */
export function rewardText(reward: Reward, points: number = BONUS_POINTS, serverNow?: number): string {
  const pts = `+${Math.max(0, Math.round(points))}`;
  switch (reward.kind) {
    case 'weapon': {
      const name = weaponName(reward.weapon);
      const secs = serverNow !== undefined ? ` · ${secondsLeft(reward.until - serverNow)} s` : '';
      return `${BONUS_GLYPH} ${name}${secs} · ${pts}`;
    }
    case 'shield': {
      const secs = serverNow !== undefined ? ` · ${secondsLeft(reward.until - serverNow)} s` : '';
      return `${BONUS_GLYPH} SHIELD${secs} · ${pts}`;
    }
    case 'heal':
      return `${BONUS_GLYPH} +${Math.round(reward.amount)} HEALTH · ${pts}`;
  }
}

/**
 * Practice: nothing there can damage the player, so the shield is a preview of the match reward; this second
 * notice says so ("◇ PREVIEW · BLOCKS 50 IN MATCHES").
 */
export function practiceShieldNote(hp: number): string {
  return `${SHIELD_GLYPH} PREVIEW · BLOCKS ${Math.max(0, Math.round(hp))} IN MATCHES`;
}

/** Badge on the SWITCH button while a bonus weapon is held but not selected: "NOVA 9s". */
export function specialBadge(weapon: AnyWeaponId, msLeft: number): string {
  return `${weaponShortName(weapon)} ${secondsLeft(msLeft)}s`;
}

/** Diamond pips for bonus-weapon charges: filled for charges left, hollow for used ones. */
export function chargePips(charges: number, max: number): string {
  const n = Math.max(0, Math.min(max, Math.round(charges)));
  return BONUS_GLYPH.repeat(n) + SHIELD_GLYPH.repeat(Math.max(0, max - n));
}

export function formatAccuracy(shots: number, hits: number): string {
  if (shots <= 0) return '0%';
  return `${Math.round((Math.min(hits, shots) / shots) * 100)}%`;
}

// ---------------------------------------------------------------------------------------------------------
// Camera error help
// ---------------------------------------------------------------------------------------------------------

export type Platform = 'ios' | 'android' | 'other';

/** Best-effort platform detection for help texts (iPadOS reports itself as a Mac with touch). */
export function detectPlatform(userAgent: string, maxTouchPoints: number): Platform {
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(userAgent)) return 'android';
  return 'other';
}

export interface CameraHelp {
  title: string;
  /** Paragraphs / steps, most relevant first. */
  lines: string[];
}

const IOS_ALLOW =
  'iPhone / iPad (Safari): tap "aA" in the address bar → Website Settings → Camera → Allow. ' +
  'Still blocked? Open the Settings app → Safari → Camera → Allow.';
const ANDROID_ALLOW =
  'Android (Chrome): tap the icon left of the address → Permissions → Camera → Allow. ' +
  'Or Chrome menu ⋮ → Settings → Site settings → Camera.';

/** Friendly explanation + fix for a camera error, tailored to the platform. */
export function cameraHelp(code: CameraErrorCode, platform: Platform, detail = ''): CameraHelp {
  switch (code) {
    case 'denied': {
      const steps = platform === 'android' ? [ANDROID_ALLOW, IOS_ALLOW] : platform === 'ios' ? [IOS_ALLOW, ANDROID_ALLOW] : [IOS_ALLOW, ANDROID_ALLOW];
      return {
        title: 'Camera access is blocked',
        lines: ['Light Ops needs your camera to see the other players.', ...steps, 'Then tap Retry.'],
      };
    }
    case 'insecure_context':
      return {
        title: 'Secure connection needed',
        lines: [
          'Browsers only allow the camera on secure (https://) pages.',
          'Open the game with its https:// address (the LAN address printed by the game server), accept the certificate warning, and try again.',
        ],
      };
    case 'not_found':
      return {
        title: 'No camera found',
        lines: [
          'The browser cannot find a usable camera on this device.',
          'Check that the camera is not disabled in the system settings, then tap Retry.',
        ],
      };
    case 'in_use':
      return {
        title: 'Camera is busy',
        lines: [
          'Another app or browser tab (video call, camera app) may be using the camera.',
          'Close it and tap Retry. If it keeps failing, restart the browser.',
        ],
      };
    case 'unsupported':
      return {
        title: 'Camera not supported',
        lines: ['This browser cannot use the camera.', 'Use Chrome on Android or Safari on iOS 16.4 or newer.'],
      };
    default:
      return {
        title: 'Camera problem',
        lines: [detail || 'The camera could not be started.', 'Tap Retry. If it keeps failing, reload the page.'],
      };
  }
}

// ---------------------------------------------------------------------------------------------------------
// Calibration
// ---------------------------------------------------------------------------------------------------------

const PROMPTS: Record<CalibrationStatus, string> = {
  no_person: 'Step into view: head to hips visible',
  multiple_people: 'Only one person in view, please',
  too_close: 'Step back a little',
  too_far: 'Come a bit closer',
  hold_still: 'Hold still…',
  capturing: 'Scanning… keep still',
  done: 'Scan complete',
};

export function calibrationPrompt(status: CalibrationStatus): string {
  return PROMPTS[status] ?? '';
}

/** Accent of the scan guide, progress ring and skeleton per status (Graphite palette). */
export function calibrationColor(status: CalibrationStatus): string {
  switch (status) {
    case 'done':
      return '#9FD39A';
    case 'too_close':
    case 'too_far':
      return '#E2C48F';
    case 'multiple_people':
      return '#E5867A';
    default:
      return '#8FD3CA';
  }
}

/** Scan quality as a 4-step meter (1..4 lit bars; 3+ = a good scan, matching qualityHint). */
export function qualityBars(quality: number): number {
  const q = Number.isFinite(quality) ? quality : 0;
  if (q >= 0.8) return 4;
  if (q >= 0.55) return 3;
  if (q >= 0.3) return 2;
  return 1;
}

/** Quality hint shown with the scan result. */
export function qualityHint(quality: number): { good: boolean; text: string } {
  return quality >= 0.55
    ? { good: true, text: 'Good scan' }
    : { good: false, text: 'Try better light (or hold still) and rescan' };
}
