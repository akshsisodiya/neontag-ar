import { describe, expect, it } from 'vitest';
import type { PersonInView } from './MatchEngine';
import { REPORT_EVERY_MS, REPORT_KEEP_MS, REPORT_MAX_MISSED, createRecognitionReport } from './recognitionReport';

const INFO = { app: 'web 1.0.4', phone: 'Test phone', place: 'private' };

function person(over: Partial<PersonInView> = {}): PersonInView {
  return {
    trackId: 7,
    lost: false,
    foundBy: 'skeleton',
    height: 0.42,
    outfit: 'full',
    countsFor: 'anna-id',
    aimed: true,
    playerId: 'anna-id',
    sure: true,
    reason: 'named',
    limit: 0.86,
    distances: [
      { playerId: 'anna-id', distance: 0.314 },
      { playerId: 'bo-id', distance: null },
    ],
    ...over,
  };
}

function setup() {
  const clock = { t: 10_000 };
  return { clock, report: createRecognitionReport({ now: () => clock.t }) };
}

describe('recognition report', () => {
  it('says for each person what was seen and why there is a name or none', () => {
    const { report } = setup();
    report.add({
      people: [person(), person({ trackId: 9, playerId: null, countsFor: null, aimed: false, lost: true, outfit: 'none', reason: 'not_read', distances: [] })],
      fps: 14.6,
      inferenceMs: 41.7,
    });
    expect(report.lines()).toEqual([
      '#7, skeleton 42 %, outfit read, P1 0.31, P2 -, limit 0.86, P1: named, aimed',
      '#9, skeleton 42 %, outfit not read, limit 0.86, no name: not read, lost',
    ]);
    const text = report.text(INFO);
    expect(text).toContain('App: web 1.0.4');
    expect(text).toContain('Phone: Test phone');
    expect(text).toContain('Pictures per second: 14.6, milliseconds per picture: 42');
    expect(text).toContain('-0.0 s | 14.6 pictures/s, 42 ms');
  });

  it('says how people were found, and what the person detector costs', () => {
    const { report, clock } = setup();
    const finder = { every: 2, poseMs: 41.4, detectorMs: 22.6, cropMs: 11.2 };
    report.add({ people: [person(), person({ trackId: 8, foundBy: 'crop' }), person({ trackId: 9, foundBy: 'box' })], finder });
    expect(report.lines()[2]).toContain('#9, box 42 %');
    clock.t += REPORT_EVERY_MS;
    report.add({ people: [person(), person({ foundBy: 'box', lost: true })], finder: { ...finder, every: 0 } });
    const text = report.text(INFO);
    expect(text).toContain('person detector in 1 of 2 pictures (pose 41 ms, detector 23 ms, crop 11 ms)');
    expect(text).toContain('person detector off: too slow (pose 41 ms');
    expect(text).toContain('Found by skeleton: 2, by a closer look (crop): 1, by a box only: 1');
  });

  it('marks a guess, and a shot that counts without a name', () => {
    const { report } = setup();
    report.add({ people: [person({ sure: false }), person({ playerId: null, reason: 'not_confirmed' })] });
    expect(report.lines()[0]).toContain('P1?: named');
    expect(report.lines()[1]).toContain('no name: not confirmed (public place), shots count for P1');
  });

  it('never contains an id or a field it does not know', () => {
    const { report } = setup();
    report.add({ people: [{ ...person(), name: 'Anna', descriptor: [0.123456] } as PersonInView] });
    report.missed();
    const text = report.text(INFO);
    expect(text).not.toMatch(/anna|bo-id|0\.1234/i);
  });

  it('keeps the number of a player', () => {
    const { report, clock } = setup();
    report.add({ people: [person()] });
    clock.t += REPORT_EVERY_MS;
    report.add({ people: [person({ playerId: 'bo-id', countsFor: 'bo-id', distances: [{ playerId: 'bo-id', distance: 0.2 }] })] });
    expect(report.lines()[0]).toContain('P2 0.20');
  });

  it('MISSED keeps what was seen at that moment', () => {
    const { report, clock } = setup();
    report.missed();
    report.add({ people: [] });
    clock.t += 100;
    // Too soon for a row of its own, but MISSED uses it.
    report.add({ people: [person({ playerId: null, countsFor: null, reason: 'too_far' })] });
    report.missed();
    clock.t += 2000;
    const text = report.text(INFO);
    expect(text).toContain('Looks: 1, with nobody found: 1');
    const marks = text.slice(text.indexOf('MISSED pressed: 2'), text.indexOf('All looks'));
    expect(marks).toContain('-2.1 s | - pictures/s, - ms, person detector not loaded\n  nobody found');
    expect(marks).toMatch(/-2\.0 s .*\n {2}#7.*no name: too far from every scan/);
  });

  it('keeps 5 minutes, however often it is called', () => {
    const { report, clock } = setup();
    for (let i = 0; i < 40_000; i++) {
      clock.t += 16;
      report.add({ people: Array.from({ length: 20 }, () => person()) });
      report.missed();
    }
    const text = report.text(INFO);
    const looks = Number(/Looks: (\d+)/.exec(text)?.[1]);
    expect(looks).toBeGreaterThan(700);
    expect(looks).toBeLessThanOrEqual(750);
    expect(text).toContain(`MISSED pressed: ${REPORT_MAX_MISSED}`);
    expect(text.length).toBeLessThan(1_000_000);
  });

  it('a match can be shared long after its end; the next one pushes it out', () => {
    const { report, clock } = setup();
    const play = (ms: number): void => {
      for (const end = clock.t + ms; clock.t < end; clock.t += REPORT_EVERY_MS) report.add({ people: [person()] });
    };
    play(REPORT_KEEP_MS);
    report.missed();
    const looks = (): number => Number(/Looks: (\d+)/.exec(report.text(INFO))?.[1]);
    const all = looks();
    expect(all).toBeGreaterThan(590);
    clock.t += 60 * 60_000;
    expect(looks()).toBe(all);
    expect(report.text(INFO)).toContain('MISSED pressed: 1');
    // But nothing of it is shown as if it were now.
    expect(report.lines()).toEqual([]);
    play(10_000);
    expect(looks()).toBe(20);
    expect(report.text(INFO)).toContain('MISSED pressed: 0');
  });

  it('clear() forgets everything', () => {
    const { report } = setup();
    report.add({ people: [person({ distances: [{ playerId: 'x', distance: 1 }] })] });
    report.missed();
    report.clear();
    expect(report.lines()).toEqual([]);
    expect(report.text(INFO)).toContain('MISSED pressed: 0');
    report.add({ people: [person()] });
    expect(report.lines()[0]).toContain('P1 0.31');
  });

  it('the head stays on its lines', () => {
    const { report } = setup();
    expect(report.text({ app: 'a\nb', phone: 'x'.repeat(5000) }).split('\n')[1]).toBe('App: a b');
    expect(report.text({ app: 'a', phone: 'x'.repeat(5000) }).length).toBeLessThan(1500);
  });
});
