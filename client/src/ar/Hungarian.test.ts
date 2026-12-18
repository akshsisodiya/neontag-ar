import { describe, expect, it } from 'vitest';
import { maxWeightAssignment, solveAssignment } from './Hungarian';
import { rng } from './test-helpers';

/** Exhaustive optimum over all partial injections (respecting forbidden entries). */
function bruteForce(cost: number[][]): { total: number; pairs: number } {
  const rows = cost.length;
  const cols = cost[0]?.length ?? 0;
  const k = Math.min(rows, cols);
  let best = { total: Number.POSITIVE_INFINITY, pairs: -1 };
  const usedCols = new Array<boolean>(cols).fill(false);
  const rec = (r: number, total: number, pairs: number): void => {
    if (r === rows) {
      // Prefer more pairs (the solver assigns min(rows, cols) whenever allowed), then lower cost.
      if (pairs > best.pairs || (pairs === best.pairs && total < best.total - 1e-9)) best = { total, pairs };
      return;
    }
    // Leave row unassigned only if there are more rows than can be matched, or forced by forbidden entries.
    rec(r + 1, total, pairs);
    for (let c = 0; c < cols; c++) {
      if (usedCols[c] || !Number.isFinite(cost[r][c])) continue;
      usedCols[c] = true;
      rec(r + 1, total + cost[r][c], pairs + 1);
      usedCols[c] = false;
    }
  };
  rec(0, 0, 0);
  expect(best.pairs).toBeLessThanOrEqual(k);
  return best;
}

function evaluate(cost: number[][], assignment: number[]): { total: number; pairs: number } {
  const seen = new Set<number>();
  let total = 0;
  let pairs = 0;
  assignment.forEach((c, r) => {
    if (c < 0) return;
    expect(seen.has(c)).toBe(false);
    seen.add(c);
    expect(Number.isFinite(cost[r][c])).toBe(true);
    total += cost[r][c];
    pairs++;
  });
  return { total, pairs };
}

describe('solveAssignment', () => {
  it('solves a classic square example', () => {
    const cost = [
      [4, 1, 3],
      [2, 0, 5],
      [3, 2, 2],
    ];
    const a = solveAssignment(cost);
    expect(a).toEqual([1, 0, 2]);
    expect(evaluate(cost, a).total).toBe(5);
  });

  it('handles more columns than rows', () => {
    const cost = [
      [10, 1, 7, 3],
      [2, 9, 8, 1],
    ];
    const a = solveAssignment(cost);
    expect(a).toEqual([1, 3]);
  });

  it('handles more rows than columns (leaves the worst rows unassigned)', () => {
    const cost = [[5], [1], [3]];
    expect(solveAssignment(cost)).toEqual([-1, 0, -1]);
    const cost2 = [
      [1, 8],
      [9, 2],
      [0, 0],
    ];
    const a = solveAssignment(cost2);
    expect(evaluate(cost2, a)).toEqual({ total: 1, pairs: 2 }); // row 0 → col 0, row 2 → col 1
  });

  it('never returns forbidden pairs', () => {
    const inf = Number.POSITIVE_INFINITY;
    const cost = [
      [inf, 1],
      [inf, 2],
    ];
    const a = solveAssignment(cost);
    expect(evaluate(cost, a).pairs).toBe(1);
    expect(a[0] === 1 || a[1] === 1).toBe(true);
    expect(solveAssignment([[Number.NaN]])).toEqual([-1]);
  });

  it('handles empty input', () => {
    expect(solveAssignment([])).toEqual([]);
    expect(solveAssignment([[], []])).toEqual([-1, -1]);
  });

  it('rejects ragged matrices', () => {
    expect(() => solveAssignment([[1, 2], [3]])).toThrow();
  });

  it('is optimal on random rectangular matrices (vs brute force)', () => {
    const r = rng(1234);
    for (let trial = 0; trial < 300; trial++) {
      const rows = 1 + Math.floor(r() * 5);
      const cols = 1 + Math.floor(r() * 5);
      const cost: number[][] = [];
      for (let i = 0; i < rows; i++) {
        const row: number[] = [];
        for (let j = 0; j < cols; j++) {
          const forbidden = r() < 0.15;
          row.push(forbidden ? Number.POSITIVE_INFINITY : Math.round((r() * 20 - 5) * 100) / 100);
        }
        cost.push(row);
      }
      const got = evaluate(cost, solveAssignment(cost));
      const best = bruteForce(cost);
      expect(got.pairs).toBe(best.pairs);
      expect(got.total).toBeCloseTo(best.total, 6);
    }
  });
});

describe('maxWeightAssignment', () => {
  it('maximizes the total weight', () => {
    const w = [
      [0.9, 0.5],
      [0.8, 0.1],
    ];
    // Greedy would pick 0.9 (row 0 → col 0) then 0.1; optimal is 0.5 + 0.8.
    expect(maxWeightAssignment(w)).toEqual([1, 0]);
  });

  it('supports forbidden pairs and rectangular input', () => {
    const w = [
      [0.4, Number.NEGATIVE_INFINITY, 0.9],
      [0.7, 0.6, 0.2],
    ];
    expect(maxWeightAssignment(w)).toEqual([2, 0]);
  });
});
