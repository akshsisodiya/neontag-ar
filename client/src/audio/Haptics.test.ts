import { describe, expect, it } from 'vitest';
import { HAPTIC_PATTERNS, Haptics, patternDuration } from './Haptics';
import type { VibrateTarget } from './Haptics';

/** Behaves like navigator: vibrate only works when called as a method of the object. */
class FakeNavigator implements VibrateTarget {
  readonly calls: Array<number | number[]> = [];
  private readonly brand = 'navigator';
  vibrate(pattern: number | number[]): boolean {
    if (this.brand !== 'navigator') throw new TypeError('Illegal invocation');
    this.calls.push(pattern);
    return true;
  }
}

function setup() {
  const nav = new FakeNavigator();
  let now = 1000;
  const haptics = new Haptics(nav, () => now);
  return { nav, haptics, advance: (ms: number) => (now += ms) };
}

describe('Haptics', () => {
  it('is a no-op without a vibration API', () => {
    const h = new Haptics(null);
    expect(h.supported).toBe(false);
    expect(() => h.pulse('death')).not.toThrow();
    const h2 = new Haptics({});
    expect(h2.supported).toBe(false);
    expect(() => h2.pulse('hit')).not.toThrow();
    expect(() => h2.setEnabled(false)).not.toThrow();
  });

  it('defaults to the global navigator safely in node', () => {
    const h = new Haptics();
    expect(() => h.pulse('tap')).not.toThrow();
  });

  it('sends the pattern for each kind', () => {
    const { nav, haptics, advance } = setup();
    for (const p of ['tap', 'shot', 'hit', 'hurt', 'kill', 'death'] as const) {
      haptics.pulse(p);
      advance(2000);
    }
    expect(nav.calls).toEqual([8, 12, [10, 28, 16], [45, 35, 70], [22, 40, 22, 40, 90], [160, 80, 260]]);
    // The shared pattern table is not handed out (callers cannot mutate it).
    expect(nav.calls[2]).not.toBe(HAPTIC_PATTERNS.hit);
  });

  it('throttles rapid repeats of the same pattern', () => {
    const { nav, haptics, advance } = setup();
    haptics.pulse('shot');
    advance(30);
    haptics.pulse('shot');
    expect(nav.calls.length).toBe(1);
    advance(80);
    haptics.pulse('shot');
    expect(nav.calls.length).toBe(2);
  });

  it('does not cut a stronger pattern short with a weaker one', () => {
    const { nav, haptics, advance } = setup();
    haptics.pulse('death');
    advance(100);
    haptics.pulse('shot');
    haptics.pulse('tap');
    expect(nav.calls.length).toBe(1);
    advance(600);
    haptics.pulse('shot');
    expect(nav.calls.length).toBe(2);
    // Stronger feedback interrupts weaker feedback.
    haptics.pulse('hurt');
    expect(nav.calls.length).toBe(3);
  });

  it('respects the enabled setting and cancels running vibration when disabled', () => {
    const { nav, haptics, advance } = setup();
    haptics.setEnabled(false);
    expect(nav.calls).toEqual([0]);
    haptics.pulse('kill');
    expect(nav.calls).toEqual([0]);
    haptics.setEnabled(true);
    advance(500);
    haptics.pulse('kill');
    expect(nav.calls.length).toBe(2);
  });

  it('swallows errors thrown by vibrate()', () => {
    const h = new Haptics({
      vibrate: () => {
        throw new Error('blocked: no user activation');
      },
    });
    expect(() => h.pulse('hit')).not.toThrow();
  });

  it('computes pattern durations', () => {
    expect(patternDuration(12)).toBe(12);
    expect(patternDuration([10, 20, 30])).toBe(60);
  });
});
