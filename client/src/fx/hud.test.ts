import { describe, expect, it } from 'vitest';
import type { TargetLabel } from '../types';
import { CROSSHAIR_COLORS, crosshairCaption } from './crosshair';
import { damageIntensity, shakeAmplitude } from './screenFx';

const label = (patch: Partial<TargetLabel> = {}): TargetLabel => ({
  playerId: 'p1',
  name: 'Bob',
  color: '#FF2BD6',
  health: 100,
  maxHealth: 100,
  alive: true,
  protected: false,
  respawnInMs: null,
  relation: 'enemy',
  confidence: 1,
  ...patch,
});

describe('crosshair captions', () => {
  it('shows LOCKED with the enemy name', () => {
    expect(crosshairCaption('enemy', label())).toBe('LOCKED · BOB');
    expect(crosshairCaption('enemy', null)).toBe('LOCKED');
  });

  it('a guess is a question, not a lock', () => {
    expect(crosshairCaption('enemy', label({ sure: false }))).toBe('BOB?');
  });

  it('labels allies, unknown people and blocked targets', () => {
    expect(crosshairCaption('ally', label({ name: 'Ann', relation: 'ally' }))).toBe('ALLY · ANN');
    expect(crosshairCaption('unknown', null)).toBe('UNIDENTIFIED');
    // Public place: nothing is said about a stranger (ADR-0044).
    expect(crosshairCaption('unnamed', null)).toBe('');
    expect(crosshairCaption('blocked', label({ protected: true }))).toBe('SHIELDED');
    expect(crosshairCaption('blocked', label({ alive: false }))).toBe('DOWN');
    expect(crosshairCaption('blocked', null)).toBe('BLOCKED');
    expect(crosshairCaption('idle', label())).toBe('');
    // The bonus target brings its own tag, beside its ring (bonus.ts).
    expect(crosshairCaption('bonus', null)).toBe('');
  });

  it('uses the Graphite state colours (white cross, the teal accent for a lock, OK green for allies)', () => {
    expect(CROSSHAIR_COLORS.idle).toBe('#F1F3F4');
    expect(CROSSHAIR_COLORS.enemy.toUpperCase()).toBe('#8FD3CA');
    expect(CROSSHAIR_COLORS.ally.toUpperCase()).toBe('#9FD39A');
    // The colour of every shield; blue belongs to team B.
    expect(CROSSHAIR_COLORS.blocked.toUpperCase()).toBe('#8FD3CA');
    expect(CROSSHAIR_COLORS.bonus.toUpperCase()).toBe('#E2C48F');
  });
});

describe('damage feedback scaling', () => {
  it('vignette intensity grows with damage and is clamped', () => {
    expect(damageIntensity(0)).toBeCloseTo(0.35, 9);
    expect(damageIntensity(20)).toBeGreaterThan(damageIntensity(10));
    expect(damageIntensity(1000)).toBe(1);
    expect(damageIntensity(Number.NaN)).toBeCloseTo(0.35, 9);
  });

  it('shake amplitude grows with damage within 4..16 px', () => {
    expect(shakeAmplitude(0)).toBe(4);
    expect(shakeAmplitude(34)).toBeGreaterThan(shakeAmplitude(10));
    expect(shakeAmplitude(100)).toBe(16);
  });
});
