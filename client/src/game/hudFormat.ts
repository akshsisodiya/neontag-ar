// Pure formatting / text helpers for the game HUD and the calibration screen (unit-tested, no DOM).

import { WEAPONS } from '../../../shared/constants';
import type { WeaponId } from '../../../shared/constants';
import type { CalibrationStatus, CameraErrorCode } from '../types';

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

const SHORT_NAMES: Record<WeaponId, string> = { blaster: 'PISTOL', rifle: 'RIFLE', rail: 'RAIL' };

/** Short weapon label for buttons and the kill feed. */
export function weaponShortName(id: WeaponId): string {
  return SHORT_NAMES[id] ?? id.toUpperCase();
}

export function weaponName(id: WeaponId): string {
  return (WEAPONS[id]?.name ?? id).toUpperCase();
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
        lines: ['NeonTag needs your camera to see the other players.', ...steps, 'Then tap Retry.'],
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

/** Quality hint shown with the scan result. */
export function qualityHint(quality: number): { good: boolean; text: string } {
  return quality >= 0.55
    ? { good: true, text: 'Good scan' }
    : { good: false, text: 'Try better light (or hold still) and rescan' };
}
