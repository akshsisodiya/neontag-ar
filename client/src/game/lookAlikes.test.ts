import { describe, expect, it } from 'vitest';
import { wear, type Worn } from '../ar/test-helpers';
import { LookAlikeFinder, lookAlikes } from './lookAlikes';

const red = wear({ top: [190, 30, 40], legs: [70, 90, 130] });
const red2 = wear({ top: [180, 40, 45], legs: [75, 90, 125], seed: 4 });
const green = wear({ top: [40, 130, 60], legs: [25, 25, 28] });
const p = (id: string, w: Worn | null, outfit: string | null | undefined = w?.text) => ({ id, signature: w && w.descriptor, outfit });

describe('lookAlikes', () => {
  it('names the pairs that look alike, whichever app they scanned with', () => {
    const pair = [{ a: 'a', b: 'c' }];
    expect(lookAlikes([p('a', red), p('b', green), p('c', red2)])).toEqual(pair);
    expect(lookAlikes([p('a', red, null), p('b', green), p('c', red2)])).toEqual(pair);
    expect(lookAlikes([p('a', red, null), p('b', green, null), p('c', red2, null)])).toEqual(pair);
  });

  it('nobody without a scan', () => {
    expect(lookAlikes([p('a', null), p('b', null), p('c', red)])).toEqual([]);
    expect(lookAlikes([])).toEqual([]);
  });

  it('the same room gives the same answer without work; a new scan changes it', () => {
    const finder = new LookAlikeFinder();
    const first = finder.find([p('a', red), p('b', green)]);
    expect(finder.find([p('a', red), p('b', green)])).toBe(first);
    expect(finder.find([p('a', red), p('b', red2)])).toEqual([{ a: 'a', b: 'b' }]);
  });
});
