import { describe, expect, it } from 'vitest';
import { MOTION_MAX_SAMPLES, fromWire, parseMotionBatch, type WireSample } from './motionWire';

const good = { t0: 1_800_000_000_000, s: [[0, 0, -900, -1800, null], [60, 3599, 900, 1800, 3599]], compass: 'ios', clockErr: 0, screen: 359 };

describe('parseMotionBatch', () => {
  it('returns a clean copy at the limits of every value', () => {
    const extra = { ...good, t: 'motion', name: 'x', id: 'somebody else' };
    const out = parseMotionBatch(extra);
    expect(out).toEqual(good);
    expect(out?.s).not.toBe(good.s);
    const full = Array.from({ length: MOTION_MAX_SAMPLES }, (_, i): WireSample => [i, 0, 0, 0, null]);
    expect(parseMotionBatch({ ...good, s: full })?.s).toHaveLength(MOTION_MAX_SAMPLES);
  });

  it('refuses everything else', () => {
    const s = (...v: unknown[]) => ({ s: [v] });
    const bad: object[] = [
      { t0: undefined }, { t0: -1 }, { t0: 1.5 }, { t0: '1' }, { t0: Infinity }, { t0: 2 ** 60 },
      { clockErr: undefined }, { clockErr: 60_001 }, { clockErr: -1 }, { screen: 360 }, { screen: null },
      { compass: undefined }, { compass: 'gps' }, { compass: 'toString' },
      { s: undefined }, { s: [] }, { s: {} }, { s: 'abc' }, { s: [null] }, { s: [{ length: 5 }] },
      { s: Array.from({ length: MOTION_MAX_SAMPLES + 1 }, (_, i) => [i, 0, 0, 0, null]) },
      { s: [[0, 0, 0, 0, null], [0, 0, 0, 0, null]] }, { s: [[60, 0, 0, 0, null], [0, 0, 0, 0, null]] },
      s(0, 0, 0, 0), s(0, 0, 0, 0, null, 0), s(0, 0, 0, 0, undefined), s(-1, 0, 0, 0, null), s(2001, 0, 0, 0, null),
      s(0, 3600, 0, 0, null), s(0, 0, 901, 0, null), s(0, 0, 0, -1801, null), s(0, 0, 0, 0, 3600), s(0, 0.5, 0, 0, null), s(0, NaN, 0, 0, null),
    ];
    for (const change of bad) expect(parseMotionBatch({ ...good, ...change }), JSON.stringify(change)).toBeNull();
  });

  it('converts readings to degrees and server time', () => {
    expect(fromWire(1000, [60, 905, -101, 33, 3599])).toEqual({ t: 1060, yaw: 90.5, pitch: -10.1, roll: 3.3, heading: 359.9 });
    expect(fromWire(0, [0, 0, 0, 0, null]).heading).toBeNull();
  });
});
