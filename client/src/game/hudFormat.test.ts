import { describe, expect, it } from 'vitest';
import {
  chargePips,
  formatBonusPoints,
  practiceShieldNote,
  rewardText,
  shieldText,
  specialBadge,
  timerText,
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
  ammoCells,
  calibrationColor,
  qualityBars,
  weaponCaption,
  weaponTitle,
  hintText,
  whoLabel,
} from './hudFormat';

describe('hudFormat', () => {
  it('the button that corrects a name, and the hints', () => {
    expect(whoLabel({ kind: 'not', name: 'Anna' })).toBe('NOT ANNA');
    expect(whoLabel({ kind: 'who', name: 'Anna' })).toBe('WHO?');
    expect(whoLabel({ kind: 'who', name: null })).toBe('WHO?');
    expect(hintText('looks_different')).toBe('Looks different from the scan. Tap WHO?');
    expect(hintText('nobody_found')).toBe('Step closer or find more light');
  });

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

describe('Graphite HUD helpers', () => {
  it('titles and captions weapons', () => {
    expect(weaponTitle('rifle')).toBe('Pulse Rifle');
    expect(weaponTitle('nova')).toBe('Nova Cannon');
    expect(weaponCaption('rifle')).toBe('Auto · 10 dmg');
    expect(weaponCaption('blaster')).toBe('Semi · 20 dmg');
    expect(weaponCaption('nova')).toBe('Bonus · 70 dmg');
  });

  it('splits the magazine into at most 10 cells, the last round still lit', () => {
    expect(ammoCells(24, 30)).toEqual({ cells: 10, filled: 8 });
    expect(ammoCells(30, 30)).toEqual({ cells: 10, filled: 10 });
    expect(ammoCells(1, 30)).toEqual({ cells: 10, filled: 1 });
    expect(ammoCells(0, 30)).toEqual({ cells: 10, filled: 0 });
    expect(ammoCells(3, 5)).toEqual({ cells: 5, filled: 3 });
    expect(ammoCells(7, 12)).toEqual({ cells: 10, filled: 6 });
    expect(ammoCells(99, 12)).toEqual({ cells: 10, filled: 10 });
    expect(ammoCells(5, 0)).toEqual({ cells: 1, filled: 0 });
    expect(ammoCells(Number.NaN, 12)).toEqual({ cells: 10, filled: 0 });
  });

  it('colours the scan by status and rates quality in four steps', () => {
    expect(calibrationColor('capturing')).toBe('#8FD3CA');
    expect(calibrationColor('no_person')).toBe('#8FD3CA');
    expect(calibrationColor('done')).toBe('#9FD39A');
    expect(calibrationColor('too_far')).toBe('#E2C48F');
    expect(calibrationColor('multiple_people')).toBe('#E5867A');
    expect(qualityBars(0.1)).toBe(1);
    expect(qualityBars(0.3)).toBe(2);
    expect(qualityBars(0.55)).toBe(3);
    expect(qualityBars(0.95)).toBe(4);
    expect(qualityBars(Number.NaN)).toBe(1);
    // A "good scan" (qualityHint) always shows at least three bars.
    expect(qualityBars(0.55) >= 3).toBe(qualityHint(0.55).good);
  });
});

describe('bonus HUD text (ADR-0034)', () => {
  it('formats points, the timer suffix and the shield seconds', () => {
    expect(formatBonusPoints(75)).toBe('◆ 75');
    expect(formatBonusPoints(-3)).toBe('◆ 0');
    expect(timerText(252_000, 8)).toBe('4:12 · ◆ 8');
    expect(timerText(252_000, null)).toBe('4:12');
    expect(timerText(null, 8)).toBe('◆ 8');
    expect(timerText(null, null)).toBe('');
    expect(shieldText(6_100)).toBe('◇ 7s');
    expect(specialBadge('nova', 8_200)).toBe('NOVA 9s');
    expect(chargePips(4, 6)).toBe('◆◆◆◆◇◇');
    expect(chargePips(9, 6)).toBe('◆◆◆◆◆◆');
  });

  it('names rewards for the notice slot', () => {
    expect(rewardText({ kind: 'weapon', weapon: 'nova', until: 16_000, charges: 6 }, 25, 1_000)).toBe('◆ NOVA CANNON · 15 s · +25');
    expect(rewardText({ kind: 'shield', hp: 50, max: 50, until: 11_000 }, 25, 1_000)).toBe('◆ SHIELD · 10 s · +25');
    expect(rewardText({ kind: 'heal', amount: 40, health: 90 })).toBe('◆ +40 HEALTH · +25');
    expect(practiceShieldNote(50)).toBe('◇ PREVIEW · BLOCKS 50 IN MATCHES');
  });

  it('knows the bonus weapon', () => {
    expect(weaponName('nova')).toBe('NOVA CANNON');
    expect(weaponShortName('nova')).toBe('NOVA');
  });
});
