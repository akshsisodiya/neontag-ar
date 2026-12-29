import { describe, expect, it } from 'vitest';
import { MotionSensor } from '../ar/MotionSensor';
import type { MotionPermission } from '../types';
import { askMotion, motionRefused, willAskMotion } from './motionConsent';

function make(answer: MotionPermission | 'throws', refused = false) {
  const settings = { motionRefused: refused };
  const motion = {
    needsGesture: true,
    permission: 'unknown' as MotionPermission,
    calls: 0,
    request() {
      this.calls++;
      if (answer === 'throws') return Promise.reject(new Error('no tap'));
      this.permission = answer;
      return Promise.resolve('active');
    },
  };
  const ctx = { motion, settings, saveSettings: (p: object) => Object.assign(settings, p) } as unknown as Parameters<typeof askMotion>[0];
  return { ctx, motion, settings };
}

describe('motionRefused', () => {
  it('holds even when the browser delivers the sensors after a "denied"', async () => {
    let now = 1000;
    const target = { addEventListener: () => undefined, removeEventListener: () => undefined };
    const motion = new MotionSensor({ target, requestPermission: () => Promise.resolve('denied'), now: () => now, screenAngle: () => 90 });
    const settings = { motionRefused: false };
    const ctx = { motion, settings, saveSettings: (p: object) => Object.assign(settings, p) } as unknown as Parameters<typeof askMotion>[0];
    expect(motionRefused(ctx)).toBe(false);
    await askMotion(ctx);
    for (let i = 0; i < 5; i++) motion.handle({ alpha: i, beta: 0, gamma: -80 }, false), (now += 20);
    expect([motion.permission, motion.state, motionRefused(ctx)]).toEqual(['denied', 'active', true]);
  });

  it('a remembered refusal holds until it is granted; phones that never ask have none', () => {
    const { ctx, motion } = make('granted', true);
    expect(motionRefused(ctx)).toBe(true);
    motion.permission = 'granted';
    expect(motionRefused(ctx)).toBe(false);
    motion.permission = 'not_needed';
    expect(motionRefused(ctx)).toBe(false);
  });
});

describe('motionRefused where the game asks (native app)', () => {
  it('shares only after a yes, although the sensors deliver without one', () => {
    const { ctx, motion, settings } = make('granted');
    Object.assign(motion, { askedByGame: true, needsGesture: false, state: 'active' });
    const refused = (['unknown', 'denied', 'granted', 'not_needed'] as const).map((p) => ((motion.permission = p), motionRefused(ctx)));
    expect(refused).toEqual([true, true, false, true]);
    motion.permission = 'granted';
    settings.motionRefused = true;
    expect(motionRefused(ctx)).toBe(true);
  });
});

describe('askMotion', () => {
  it('asks inside the tap, remembers a refusal and does not nag', async () => {
    const { ctx, motion, settings } = make('denied');
    const done = askMotion(ctx);
    expect(motion.calls).toBe(1); // before anything asynchronous
    await done;
    expect(settings.motionRefused).toBe(true);
    expect(willAskMotion(ctx)).toBe(false);
    await askMotion(ctx);
    expect(motion.calls).toBe(1);
  });

  it('asks again when the tap is about motion, and forgets the refusal when granted', async () => {
    const { ctx, motion, settings } = make('granted', true);
    await askMotion(ctx, true);
    expect(motion.calls).toBe(1);
    expect(settings.motionRefused).toBe(false);
  });

  it('does not take a missing answer for a refusal', async () => {
    for (const a of ['prompt', 'throws'] as const) {
      const { ctx, settings } = make(a);
      await askMotion(ctx);
      expect(settings.motionRefused).toBe(false);
    }
  });
});
