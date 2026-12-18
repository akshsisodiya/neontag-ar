import { describe, expect, it } from 'vitest';
import {
  calibrationPrompt,
  cameraHelp,
  countdownText,
  detectPlatform,
  formatAccuracy,
  formatClock,
  formatPing,
  healthLevel,
  lowHealthIntensity,
  pingLevel,
  qualityHint,
  weaponName,
  weaponShortName,
} from './hudFormat';

describe('hudFormat', () => {
  it('formats the match clock rounding seconds up', () => {
    expect(formatClock(300_000)).toBe('5:00');
    expect(formatClock(59_001)).toBe('1:00');
    expect(formatClock(9_500)).toBe('0:10');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });

  it('classifies ping', () => {
    expect(pingLevel(0)).toBe('none');
    expect(pingLevel(40)).toBe('good');
    expect(pingLevel(180)).toBe('ok');
    expect(pingLevel(400)).toBe('bad');
    expect(formatPing(0)).toBe('-- ms');
    expect(formatPing(41.6)).toBe('42 ms');
  });

  it('computes health level and low-health intensity', () => {
    expect(healthLevel(100, 100)).toBe('high');
    expect(healthLevel(50, 100)).toBe('mid');
    expect(healthLevel(20, 100)).toBe('low');
    expect(lowHealthIntensity(100, 100, true)).toBe(0);
    expect(lowHealthIntensity(40, 100, true)).toBeCloseTo(0);
    expect(lowHealthIntensity(25, 100, true)).toBeCloseTo(0.5);
    expect(lowHealthIntensity(5, 100, true)).toBe(1);
    expect(lowHealthIntensity(5, 100, false)).toBe(0);
  });

  it('counts down 3-2-1-GO', () => {
    expect(countdownText(3000)).toBe('3');
    expect(countdownText(2001)).toBe('3');
    expect(countdownText(2000)).toBe('2');
    expect(countdownText(999)).toBe('1');
    expect(countdownText(0)).toBe('GO');
    expect(countdownText(-200)).toBe('GO');
    expect(countdownText(Number.NaN)).toBe('GO');
  });

  it('names weapons and formats accuracy', () => {
    expect(weaponShortName('rail')).toBe('RAIL');
    expect(weaponName('blaster')).toBe('VOLT PISTOL');
    expect(formatAccuracy(0, 0)).toBe('0%');
    expect(formatAccuracy(3, 2)).toBe('67%');
  });

  it('detects the platform and gives camera help per error code', () => {
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe('android');
    const ios = cameraHelp('denied', 'ios');
    expect(ios.title).toMatch(/blocked/i);
    expect(ios.lines[1]).toMatch(/Safari/);
    expect(cameraHelp('denied', 'android').lines[1]).toMatch(/Chrome/);
    expect(cameraHelp('insecure_context', 'other').lines.join(' ')).toMatch(/https:\/\//);
    expect(cameraHelp('in_use', 'other').title).toMatch(/busy/i);
    expect(cameraHelp('not_found', 'other').title).toMatch(/No camera/);
    expect(cameraHelp('unknown', 'other', 'boom').lines[0]).toBe('boom');
  });

  it('has a prompt for every calibration status and a quality hint', () => {
    for (const s of ['no_person', 'multiple_people', 'too_close', 'too_far', 'hold_still', 'capturing', 'done'] as const) {
      expect(calibrationPrompt(s).length).toBeGreaterThan(3);
    }
    expect(qualityHint(0.9).good).toBe(true);
    expect(qualityHint(0.2).good).toBe(false);
  });
});
