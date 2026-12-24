// The evaluation against made-up recordings with known truth. The generator is a 3D room with its own errors (generate.ts), it
// does not use the comparison's formulas. The first limits are the ones of the proposal: nothing here was tuned to pass.
import { describe, expect, it } from 'vitest';
import { BODY_POINTS } from '../../shared/motionMatch';
import { recordingProblem, type Recording } from '../../shared/motionTest';
import { analyse, bodySamples, filmAt, printReport, share, truthSpans, wilson, type Report } from './analyse';
import { generate, type GenerateOptions } from './generate';

const run = (o: Omit<GenerateOptions, 'seed'>, seed: number, n = 4): Report =>
  analyse(Array.from({ length: n }, (_, i) => ({ name: `r${i + 1}`, rec: generate({ ...o, seed: seed + i }) })));
const verdict = (r: Report, id: string): string => r.rows.find((x) => x.id === id)?.verdict ?? '';

describe('made-up recordings', () => {
  it('are valid files, the same for the same seed, and hold several tracks per person', () => {
    const o = { seed: 3, minutes: 2, hands: 'follow' as const };
    const a = generate(o);
    expect(recordingProblem(JSON.parse(JSON.stringify(a)), BODY_POINTS.length)).toBeNull();
    expect(generate(o)).toEqual(a);
    expect(new Set(a.people.map((p) => p[1])).size).toBeGreaterThan(7);
    expect(bodySamples(a).tracks.size).toBeGreaterThan(7);
  });
});

describe('Test A numbers', () => {
  const follow = run({ minutes: 10, hands: 'follow' }, 1);

  it('hands that follow the phones: finds the phones, never stops', () => {
    expect(follow.numbers.found4.hits / follow.numbers.found4.n).toBeGreaterThan(0.4);
    expect(follow.numbers.found8.hits / follow.numbers.found8.n).toBeGreaterThan(0.6);
    expect(verdict(follow, 'contradicted')).toBe('GO');
    expect(verdict(follow, 'compass')).toBe('GO');
    expect(follow.rows.map((r) => r.verdict)).not.toContain('STOP');
    expect(follow.numbers.usedCompass).toBe(true);
  });

  it('judges the 4 s row without people seen from behind, and still reports them', () => {
    const { found4, found4AllViews, byView } = follow.numbers;
    expect(byView.back.n).toBeGreaterThan(0);
    expect(found4.n).toBe(byView.front.n + byView.side.n);
    expect(found4.hits).toBe(byView.front.hits + byView.side.hits);
    expect(found4AllViews.n).toBe(found4.n + byView.back.n);
    expect(follow.rows[0].value).toContain(`${found4.hits} of ${found4.n}`);
  });

  it('does not say GO for bystanders on too few windows', () => {
    expect(follow.numbers.bystander4.n).toBeLessThan(1000);
    expect(verdict(follow, 'bystander')).toBe('TOO LITTLE DATA');
    expect(follow.overall).not.toBe('GO');
  });

  // Two independent draws: the answer must not hang on one lucky seed.
  it.each([11, 77])('null case, hands that have nothing to do with the phones: STOP (seed %i)', (seed) => {
    const r = run({ minutes: 10, hands: 'independent' }, seed);
    expect(r.numbers.found4.hits / r.numbers.found4.n).toBeLessThan(0.1);
    expect(verdict(r, 'found4')).toBe('STOP');
    expect(verdict(r, 'found8')).toBe('STOP');
    expect(verdict(r, 'contradicted')).toBe('STOP');
    expect(r.overall).toBe('STOP');
    expect(printReport(r)).toMatch(/OVERALL.*STOP/);
  });

  it('phones turned in the wrists only: STOP', () => {
    expect(run({ minutes: 10, hands: 'wrists' }, 21).overall).toBe('STOP');
  });

  it('a compass turned by 90 degrees is found, named and left out', () => {
    const r = run({ minutes: 8, hands: 'follow', compassError: 90 }, 31);
    expect(verdict(r, 'compass')).toBe('STOP');
    expect(r.numbers.usedCompass).toBe(false);
    expect(verdict(r, 'found4')).not.toBe('STOP');
    expect(r.rows.find((x) => x.id === 'compass')?.notes.join(' ')).toMatch(/wrong axis/);
  });

  it('judges detection speed, only for a cheap phone', () => {
    const slow = run({ minutes: 4, hands: 'follow', fps: 5 }, 51, 2);
    expect(verdict(slow, 'speed8')).toBe('STOP');
    expect(slow.numbers.detectionsPerSec.eight).toBeLessThan(6);
    expect(verdict(run({ minutes: 3, hands: 'follow', phoneClass: 'iphone' }, 52, 2), 'speed8')).toBe('TOO LITTLE DATA');
  });

  it('never mixes the speed with 4 and with 8 people', () => {
    const quick = generate({ seed: 55, minutes: 3, hands: 'follow', fps: 14 }), slow = generate({ seed: 56, minutes: 6, hands: 'follow', fps: 5 });
    quick.film.maxPeople = [[0, 4]];
    const r = analyse([{ name: 'quick', rec: quick }, { name: 'slow', rec: slow }]);
    expect([verdict(r, 'speed4'), verdict(r, 'speed8')]).toEqual(['GO', 'STOP']);
    expect(r.numbers.detectionsPerSec.four).toBeGreaterThan(10);
    expect(r.numbers.detectionsPerSec.eight).toBeLessThan(6);
  });

  it('gives no verdict when the limit was set on no or too few bystanders', () => {
    const recs = (first: number): Report => analyse([0, 1].map((i) => ({ name: `r${i}`, rec: generate({ seed: 91 + i, minutes: 25, hands: 'follow', bystanders: i ? 5 : first }) })));
    for (const first of [0, 1]) {
      const r = recs(first);
      expect(r.numbers.setOn.people).toBe(first);
      expect(r.numbers.bystander4.n).toBeGreaterThan(200);
      for (const id of ['found4', 'found8', 'bystander', 'contradicted']) expect(verdict(r, id), `${id}, ${first}`).toBe('TOO LITTLE DATA');
      expect(printReport(r)).toMatch(/NOT ENOUGH for a limit/);
    }
  });

  it('finds one wrong compass among good ones, names it and leaves only that one out', () => {
    const recs = [0, 1, 2, 3].map((i) => {
      const rec = generate({ seed: 101 + i, minutes: 8, hands: 'follow' });
      rec.phones[0].device = 'iOS 18, Safari 18';
      for (const s of rec.phones[0].samples) if (s[4] !== null) s[4] = (s[4] + 1800) % 3600;
      return { name: `r${i}`, rec };
    });
    const r = analyse(recs), row = r.rows.find((x) => x.id === 'compass');
    expect(row?.verdict).toBe('STOP');
    expect(row?.value).toMatch(/phone A \(iOS 18, Safari 18\).*its compass is left out/);
    expect(row?.value).not.toMatch(/phone [BC]/);
    expect(r.numbers.usedCompass).toBe(true);
    expect(verdict(r, 'contradicted')).toBe('GO');
  });

  it('finds a delay that the comparison cannot reach, corrects it and warns; doubts a bad clock', () => {
    const recs = (shift: number, clockErr = 15, hands: 'follow' | 'independent' = 'follow'): Report =>
      analyse([0, 1].map((i) => {
        const rec = generate({ seed: 111 + i, minutes: 20, hands });
        for (const p of rec.phones) {
          p.samples = p.samples.map((s) => [s[0] - shift, s[1], s[2], s[3], s[4]]);
          p.clock = [[0, clockErr, 90]];
        }
        return { name: `r${i}`, rec };
      }));
    const rate = (r: Report): number => r.numbers.found4.hits / r.numbers.found4.n;
    const good = recs(0), late = recs(400);
    expect(good.timing.join(' ')).not.toMatch(/WARNING/);
    expect(Object.values(good.numbers.offsets).every((o) => o >= 0 && o <= 200)).toBe(true);
    expect(Object.values(late.numbers.offsets).every((o) => o >= 400 && o <= 600)).toBe(true);
    expect(late.timing.join(' ')).toMatch(/WARNING: outside the range/);
    expect(rate(late)).toBeGreaterThan(0.8 * rate(good));
    const bad = recs(0, 400, 'independent');
    expect(printReport(bad)).toMatch(/a wrong clock can be the reason/);
    expect(verdict(bad, 'found4')).toBe('TOO LITTLE DATA');
  });

  it('uses the recording of a filming phone that stood still and sent nothing for minutes', () => {
    const rec = generate({ seed: 121, minutes: 3, hands: 'follow' });
    const still = (t: number): Recording['film']['samples'][number] => [t, 100, -20, 0, 900];
    rec.film.samples = [still(0), still(60), still(170_000), still(179_990)];
    const a = analyse([{ name: 'tripod', rec }]);
    expect(a.numbers.lost.noCamera).toBeLessThan(0.01);
    // The same hole, but the phone points somewhere else afterwards: nobody knows what happened in between.
    rec.film.samples[2] = [170_000, 500, -20, 0, 900];
    const b = analyse([{ name: 'moved', rec }]);
    expect(b.numbers.lost.noCamera).toBeGreaterThan(0.8);
    expect(printReport(b)).toMatch(/WARNING: the filming phone sent too little/);
    expect(filmAt([], 5)).toBeNull();
  });

  it('copes with one short recording, with nobody marked and with nobody sending', () => {
    const one = generate({ seed: 61, minutes: 1, hands: 'follow' });
    expect(analyse([{ name: 'one', rec: one }]).notes.join(' ')).toMatch(/SAME people/);
    const empty: Recording = { ...one, truth: [], phones: [] };
    const r = analyse([{ name: 'empty', rec: empty }]);
    expect(r.overall).toBe('TOO LITTLE DATA');
    expect(printReport(r)).not.toMatch(/NaN/);
  });
}, 120_000);

describe('truthSpans', () => {
  it('counts a first mark back to the start, and leaves out the time before a correction', () => {
    expect(truthSpans([[9000, 1, 0], [100, 2, 1]], 1, 60_000)).toEqual([[-Infinity, 60_000, 0]]);
    expect(truthSpans([[9000, 1, 0], [20_000, 1, 'bystander'], [30_000, 1, null]], 1, 60_000)).toEqual([[-Infinity, 15_000, 0], [20_000, 25_000, 'bystander']]);
    expect(truthSpans([[9000, 1, null], [12_000, 1, 2]], 1, 60_000)).toEqual([[12_000, 60_000, 2]]);
    expect(truthSpans([[9000, 1, 0], [20_000, 1, 0]], 1, 60_000)).toEqual([[-Infinity, 60_000, 0]]);
    expect(truthSpans([], 1, 60_000)).toEqual([]);
  });
});

describe('statistics', () => {
  it('Wilson intervals match known values', () => {
    const [low, high] = wilson(5, 1000);
    expect(low).toBeCloseTo(0.0021, 3);
    expect(high).toBeCloseTo(0.0117, 3);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });

  it('is less sure when the hits come from few people', () => {
    const spread = share(Array.from({ length: 400 }, (_, i) => ({ hit: i % 4 === 0, cluster: `c${i}` })));
    const lumped = share(Array.from({ length: 400 }, (_, i) => ({ hit: i < 100, cluster: `c${Math.floor(i / 40)}` })));
    expect(spread.hits / spread.n).toBe(lumped.hits / lumped.n);
    expect(lumped.high - lumped.low).toBeGreaterThan(2 * (spread.high - spread.low));
  });
});
