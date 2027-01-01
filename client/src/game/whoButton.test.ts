import { describe, expect, it } from 'vitest';
import { WHO_HOLD_MS, WHO_LIST_MS, WHO_SWITCH_MS, WhoButton } from './whoButton';

describe('WhoButton', () => {
  it('stays for a moment when the crosshair slips off the person', () => {
    const b = new WhoButton();
    b.aim(1, 1000);
    b.aim(null, 999 + WHO_HOLD_MS);
    expect(b.trackId).toBe(1);
    b.aim(null, 1000 + WHO_HOLD_MS);
    expect(b.trackId).toBeNull();
  });

  it('is about somebody else only after aiming at them for a moment', () => {
    const b = new WhoButton();
    b.aim(1, 1000);
    b.aim(2, 1010);
    b.aim(1, 1020);
    b.aim(2, 1030);
    b.aim(2, 1029 + WHO_SWITCH_MS);
    expect(b.trackId).toBe(1);
    b.aim(2, 1030 + WHO_SWITCH_MS);
    expect(b.trackId).toBe(2);
  });

  it('an open list stays with its person, also when they are lost, and goes away by itself', () => {
    const b = new WhoButton();
    b.aim(1, 1000);
    b.openList(1000);
    b.lost();
    b.aim(2, 2000);
    expect([b.trackId, b.aimed, b.open]).toEqual([1, 2, true]);
    b.aim(2, 1000 + WHO_LIST_MS);
    expect([b.trackId, b.open]).toEqual([2, false]);
    b.clear();
    expect(b.trackId).toBeNull();
  });

  it('opens no list for nobody', () => {
    const b = new WhoButton();
    b.openList(0);
    expect(b.open).toBe(false);
  });
});
