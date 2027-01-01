import { describe, expect, it } from 'vitest';
import { COMPARED_AT_ONCE, Spread, type Compared } from './spread';

const person = (): Compared<number> => ({ distances: new Map(), waiting: [] });
const players = Array.from({ length: 7 }, (_, i) => i);

describe('Spread', () => {
  it('first what is not known and the one who has the name, then everybody in turn, however fast the pictures come', () => {
    let done: string[] = [];
    const people = [person(), person(), person(), person()];
    const spread = new Spread<Compared<number>, number>((p, pl) => (done.push(`${people.indexOf(p)}:${pl}`), pl === 6 ? null : 0.5));
    const step = (): string[] => {
      done = [];
      spread.begin();
      for (const p of people) spread.renew(p, players, 2, false);
      spread.drain(people);
      return done;
    };
    expect(step()).toHaveLength(28);
    expect(people[0].distances.size).toBe(6);
    const all = new Set<string>();
    // Of 28, 8 cannot wait: player 2 has the name, and player 6 is never known.
    for (let i = 0; i < 5; i++) {
      const now = step();
      expect(now).toHaveLength(COMPARED_AT_ONCE);
      expect(now.slice(0, 2)).toEqual(['0:2', '0:6']);
      for (const x of now) all.add(x);
    }
    expect(all.size).toBe(28);
  });

  it('a player who left is not compared any more', () => {
    const p = person();
    const spread = new Spread<Compared<number>, number>(() => 0.5);
    spread.renew(p, players, null, false);
    spread.renew(p, players, null, false);
    spread.forget(p, 3);
    spread.begin();
    spread.drain([p]);
    expect([...p.distances.keys()].sort()).toEqual([0, 1, 2, 4, 5, 6]);
    expect(p.waiting).toEqual([]);
  });
});
