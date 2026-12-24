import { describe, expect, it } from 'vitest';
import { ConfirmPrompt, PROMPT_HOLD_MS, PROMPT_READ_MS, PROMPT_REST_MS } from './confirmPrompt';

describe('ConfirmPrompt', () => {
  it('confirms with a press once it could be read, and only once', () => {
    const p = new ConfirmPrompt();
    p.aim(1, 'anna', 1000);
    expect(p.press(1000 + PROMPT_READ_MS)).toEqual({ trackId: 1, playerId: 'anna' });
    expect(p.current).toBeNull();
    expect(p.press(1000 + PROMPT_READ_MS)).toBeNull();
  });

  it('lets a press that was already on its way be a shot, and keeps asking', () => {
    const p = new ConfirmPrompt();
    p.aim(1, 'anna', 1000);
    expect(p.press(1000 + PROMPT_READ_MS - 1)).toBeNull();
    expect(p.current).toEqual({ trackId: 1, playerId: 'anna' });
  });

  it('tapping fast while sweeping over a person never confirms, and a rest does', () => {
    for (const pace of [150, 250, 300, 400]) {
      for (let shown = 0; shown < pace; shown += 10) {
        const p = new ConfirmPrompt();
        p.press(1000);
        p.aim(1, 'anna', 1000 + shown);
        for (let i = 1; i <= 8; i++) expect(p.press(1000 + i * pace)).toBeNull();
        expect(p.press(1000 + 8 * pace + PROMPT_REST_MS)).not.toBeNull();
      }
    }
  });

  it('is ready exactly when a press would confirm, and never while FIRE is held', () => {
    const p = new ConfirmPrompt();
    expect(p.ready(1000)).toBe(false);
    p.aim(1, 'anna', 1000);
    expect([p.ready(999 + PROMPT_READ_MS), p.ready(1000 + PROMPT_READ_MS)]).toEqual([false, true]);
    p.press(1100);
    expect(p.ready(5000)).toBe(false);
    p.release(5000);
    expect([p.ready(4999 + PROMPT_REST_MS), p.ready(5000 + PROMPT_REST_MS)]).toEqual([false, true]);
  });

  it('the end of a burst counts as shooting too', () => {
    const p = new ConfirmPrompt();
    p.press(1000);
    p.aim(1, 'anna', 1100);
    p.release(4000);
    expect(p.press(4000 + PROMPT_REST_MS - 1)).toBeNull();
    expect(p.restedFor(5000)).toBe(5000 - 4000 - PROMPT_REST_MS + 1);
  });

  it('stays for a moment when the crosshair slips off the person', () => {
    const p = new ConfirmPrompt();
    p.aim(1, 'anna', 1000);
    p.away(1000 + PROMPT_HOLD_MS);
    expect(p.current).not.toBeNull();
    p.away(1001 + PROMPT_HOLD_MS);
    expect(p.current).toBeNull();
  });

  it('starts anew for another person or another suggestion, and clears at once', () => {
    const p = new ConfirmPrompt();
    p.aim(1, 'anna', 1000);
    p.aim(1, 'ben', 2000);
    expect(p.press(2050)).toBeNull();
    p.aim(2, 'ben', 3000);
    expect(p.press(3050)).toBeNull();
    p.clear();
    expect(p.press(9000)).toBeNull();
  });
});
