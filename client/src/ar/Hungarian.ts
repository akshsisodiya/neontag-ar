// Optimal one-to-one assignment (Kuhn–Munkres / Hungarian algorithm with potentials, O(n²·m)).
// Used by IdentityResolver to match visible people (tracks) to players (candidates).

/**
 * Minimum-cost assignment for a rectangular cost matrix (rows × cols).
 * Every row is assigned a distinct column when rows ≤ cols (otherwise every column a distinct row).
 * Entries that are not finite (Infinity / NaN) are forbidden: such pairs are never returned.
 * Returns `assignment[row] = col` or -1 for unassigned rows.
 */
export function solveAssignment(cost: ReadonlyArray<ReadonlyArray<number>>): number[] {
  const rows = cost.length;
  const cols = rows > 0 ? cost[0].length : 0;
  if (rows === 0) return [];
  if (cols === 0) return new Array<number>(rows).fill(-1);
  for (const r of cost) if (r.length !== cols) throw new Error('solveAssignment: ragged cost matrix');

  // Forbidden pairs get a cost larger than any complete assignment of allowed pairs, so the solver only
  // uses them when unavoidable; they are removed from the result afterwards.
  let maxAbs = 0;
  for (const r of cost) for (const v of r) if (Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
  const big = (maxAbs + 1) * (Math.min(rows, cols) + 1) * 2;
  const at = (r: number, c: number): number => {
    const v = cost[r][c];
    return Number.isFinite(v) ? v : big;
  };

  // The core algorithm needs n ≤ m: transpose when there are more rows than columns.
  const transposed = rows > cols;
  const n = transposed ? cols : rows;
  const m = transposed ? rows : cols;
  const a = (i: number, j: number): number => (transposed ? at(j, i) : at(i, j));

  // 1-indexed arrays; index 0 is a virtual column/row.
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1); // p[j] = row matched to column j (0 = none)
  const way = new Int32Array(m + 1);
  const minv = new Float64Array(m + 1);
  const used = new Uint8Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    minv.fill(Number.POSITIVE_INFINITY);
    used.fill(0);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = a(i0 - 1, j - 1) - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const result = new Array<number>(rows).fill(-1);
  for (let j = 1; j <= m; j++) {
    if (p[j] === 0) continue;
    const r = transposed ? j - 1 : p[j] - 1;
    const c = transposed ? p[j] - 1 : j - 1;
    if (Number.isFinite(cost[r][c])) result[r] = c;
  }
  return result;
}

/**
 * Maximum-weight assignment. Non-finite weights are forbidden pairs.
 * Returns `assignment[row] = col` or -1.
 */
export function maxWeightAssignment(weights: ReadonlyArray<ReadonlyArray<number>>): number[] {
  return solveAssignment(weights.map((r) => r.map((w) => (Number.isFinite(w) ? -w : Number.POSITIVE_INFINITY))));
}
