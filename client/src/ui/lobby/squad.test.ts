import { describe, expect, it } from 'vitest';
import { FIGURE_GROUND } from './looks';
import { QR_BUTTONS, fitName, isSmallStage, layoutStage, type StageArea, type StageLayout, type StagePlayer } from './squad';

const NAMES = ['Alice', 'Bob', 'Christopher Lee', 'Dana', 'Maximilian Weber', 'Farah', 'WWWWWWWWWWWWWWWW', 'Maximiliane Sun'];

function player(i: number, over: Partial<StagePlayer> = {}): StagePlayer {
  return { id: `p${i}`, name: NAMES[i % NAMES.length], me: i === 0, host: i === 0, team: null, look: i, scanned: true, swatch: '#a63d30', ready: false, offline: false, tap: false, old: false, ...over };
}

/** Screens with the bars as LobbyScreen measures them. `boxed`: the motion button has its border (not allowed yet) and is wider. */
function area(width: number, height: number, o: { notch?: number; boxed?: boolean; teams?: boolean } = {}): StageArea {
  const notch = o.notch ?? 0;
  const small = isSmallStage(notch || 12, width - (notch || 12));
  const side = Math.max(small ? 12 : 20, notch);
  const left = side + (small ? 134 : 146) + (small ? (o.boxed ? 86 : 64) : o.boxed ? 146 : 110);
  return {
    width,
    height,
    left: side,
    right: width - side,
    top: (small ? 6 : 10) + 44 + 2,
    bottom: height - (notch ? 21 : small ? 8 : 12) - (small ? 48 : 52),
    gap: o.teams ? null : { left, right: width - side - (small ? 218 : 244) },
  };
}

const SCREENS: [string, StageArea, StageArea][] = (
  [
    [568, 320, 0],
    [667, 375, 0],
    [740, 360, 0],
    [844, 390, 47],
    [844, 390, 0],
    [932, 430, 59],
    [1180, 820, 0],
    [1920, 1080, 0],
  ] as const
).flatMap(([w, h, notch]) =>
  [false, true].map((boxed): [string, StageArea, StageArea] => [`${w}x${h}${notch ? ' notch' : ''}${boxed ? ' motion not allowed' : ''}`, area(w, h, { notch, boxed }), area(w, h, { notch, boxed, teams: true })]),
);

function boxes(l: StageLayout): { id: string; l: number; r: number; t: number; b: number }[] {
  return l.figures.map((f) => ({ id: f.id, l: f.label.x - f.label.width / 2, r: f.label.x + f.label.width / 2, t: f.label.bottom - f.label.height, b: f.label.bottom }));
}

/** A small repeatable random number generator. */
function dice(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

describe('layoutStage', () => {
  for (const [name, plain, withTeams] of SCREENS) {
    it(`${name}: everybody is on the screen, no two labels meet`, () => {
      const rnd = dice(7);
      const bad: string[] = [];
      for (let round = 0; round < 260; round++) {
        const teams = round % 2 === 1;
        const n = 1 + (round % 8);
        const me = Math.floor(rnd() * n);
        const players = Array.from({ length: n }, (_, i) =>
          player(i, {
            name: NAMES[Math.floor(rnd() * NAMES.length)],
            me: i === me,
            team: teams ? (rnd() < 0.5 ? 0 : 1) : null,
            look: Math.floor(rnd() * 10),
            scanned: rnd() < 0.6,
            ready: rnd() < 0.5,
            offline: rnd() < 0.2,
            tap: rnd() < 0.5,
            old: rnd() < 0.1,
          }),
        );
        const a = teams ? withTeams : plain;
        const layout = layoutStage(players, a);
        expect(layout.figures.map((f) => f.id).sort()).toEqual(players.map((p) => p.id).sort());
        const right = layout.qr ? layout.qr.x : a.width;
        for (const f of layout.figures) {
          if (f.x < 0 || f.x > right || f.y > a.height || f.headY < 0) bad.push(`round ${round}: ${f.id} off the screen`);
        }
        const b = boxes(layout);
        for (const x of b) if (x.t < a.top - 2.5 || x.l < 0 || x.r > right + 5) bad.push(`round ${round}: label of ${x.id} out of its area ${JSON.stringify(x)}`);
        for (let i = 0; i < b.length; i++)
          for (let j = i + 1; j < b.length; j++) {
            const w = Math.min(b[i].r, b[j].r) - Math.max(b[i].l, b[j].l);
            const h = Math.min(b[i].b, b[j].b) - Math.max(b[i].t, b[j].t);
            if (w > 1 && h > 1) bad.push(`round ${round} n=${n}${teams ? ' teams' : ''}: labels meet by ${w.toFixed(0)}x${h.toFixed(0)}`);
          }
      }
      expect(bad).toEqual([]);
    });
  }

  it('you stand in front, the others keep their seats when somebody joins', () => {
    const a = area(844, 390);
    const order = (n: number): string[] =>
      [...layoutStage(Array.from({ length: n }, (_, i) => player(i)), a).figures].sort((p, q) => p.x - q.x).map((f) => f.id);
    expect(order(1)).toEqual(['p0']);
    expect(order(3)).toEqual(['p2', 'p0', 'p1']);
    expect(order(8)).toEqual(['p6', 'p4', 'p2', 'p0', 'p1', 'p3', 'p5', 'p7']);
    const eight = layoutStage(Array.from({ length: 8 }, (_, i) => player(i)), a);
    expect(eight.figures[eight.figures.length - 1].id).toBe('p0');
  });

  it('the front player stands between the buttons of the bottom bar, never on them', () => {
    for (const [name, a] of SCREENS) {
      const layout = layoutStage(Array.from({ length: 8 }, (_, i) => player(i)), a);
      const me = layout.figures.find((f) => f.ring === 'me');
      if (!me || !a.gap) throw new Error(name);
      const half = (0.31 * me.size) / 1.3;
      if (me.y > a.bottom - 4) expect(me.x - half, name).toBeGreaterThanOrEqual(a.gap.left);
      if (me.y > a.bottom - 4) expect(me.x + half, name).toBeLessThanOrEqual(a.gap.right);
    }
  });

  it('QR card beside up to 4 players, above the bottom bar; free places beside the group', () => {
    for (const [name, a] of SCREENS)
      for (let n = 1; n <= 8; n++) {
        const layout = layoutStage(Array.from({ length: n }, (_, i) => player(i)), a);
        expect(layout.qr !== null, name).toBe(n <= 4);
        if (layout.qr) {
          expect(layout.qr.y + layout.qr.height + (layout.small ? 0 : 7 + QR_BUTTONS), name).toBeLessThanOrEqual(a.bottom);
          expect(layout.qr.height, name).toBeGreaterThan(170);
        }
        if (n === 8) expect(layout.free).toEqual([]);
        if (n <= 2) expect(layout.free.length, `${name} ${n}`).toBe(2);
      }
  });

  it('teams: red left, blue right, also when one is empty', () => {
    const a = area(844, 390, { teams: true });
    const layout = layoutStage([0, 1, 2, 3, 4, 5].map((i) => player(i, { team: i % 2 ? 1 : 0 })), a);
    const x = (team: number): number[] => layout.figures.filter((f) => Number(f.id.slice(1)) % 2 === team).map((f) => f.x);
    expect(Math.max(...x(0))).toBeLessThan(Math.min(...x(1)));
    expect(layout.teams.map((t) => t.team)).toEqual([0, 1]);
    expect(layoutStage([player(0, { team: 1 }), player(1, { team: 1 })], a).teams.map((t) => t.team)).toEqual([1]);
  });

  it('every state is in words', () => {
    const words = (over: Partial<StagePlayer>): string[] => {
      const f = layoutStage([player(0), player(1, over)], area(844, 390)).figures.find((q) => q.id === 'p1');
      return [...(f?.label.lines.flat().map((w) => w.text) ?? []), ...(f?.scanMark && f.scanMark !== 'icon' ? ['Scan needed'] : [])];
    };
    expect(words({})).toEqual(['Not ready']);
    expect(words({ ready: true, tap: true })).toEqual(['Ready', 'Confirm by tap']);
    expect(words({ offline: true, scanned: false })).toEqual(['Offline']);
    expect(words({ scanned: false })).toEqual(['Scan needed']);
    expect(words({ scanned: false, ready: true })).toEqual(['Ready', 'Scan needed']);
    expect(words({ old: true })).toEqual(['Not ready', 'Update app']);
    // Hidden behind the others: then the label says it.
    for (const [name, a] of SCREENS) {
      const layout = layoutStage(Array.from({ length: 8 }, (_, i) => player(i, { scanned: false })), a);
      for (const f of layout.figures) expect(f.scanMark !== 'icon' || f.label.lines.flat().some((w) => w.kind === 'scan'), name).toBe(true);
    }
  });

  it('the soles stand on the ground point', () => {
    for (const f of layoutStage(Array.from({ length: 6 }, (_, i) => player(i)), area(844, 390)).figures)
      expect(f.headY).toBeCloseTo(f.y - (FIGURE_GROUND - f.figure.headTop) * f.size, 5);
  });
});

describe('fitName', () => {
  it('first word, or as much as fits', () => {
    expect(fitName('Bob', 60, 14, [])).toBe('Bob');
    expect(fitName('Christopher Lee', 90, 14, ['Christopher Lee'])).toBe('Christopher');
    expect(fitName('Christopher Lee', 90, 14, ['Christopher Lee', 'Christopher Ray'])).toMatch(/^Chri.*…Lee$/);
    expect(fitName('WWWWWWWWWWWWWWWW', 60, 14, [])).toMatch(/^W+…$/);
  });
});

describe('names and marks', () => {
  const sizes = [
    [780, 360],
    [844, 390],
  ] as const;

  it.each(sizes)('%i x %i: a name is not cut while the line below it needs more room', (w, h) => {
    const names = ['Alice', 'Bob', 'Maximilian', 'Dana', 'Echo'];
    const players = names.map((name, i) => player(i, { name, tap: true, ready: i > 0 }));
    const { figures } = layoutStage(players, area(w, h));
    for (const f of figures) {
      const own = names[Number(f.id.slice(1))];
      if (f.label.name !== own) expect(f.label.width).toBeLessThan(own.length * 14 * 0.5 + 8);
    }
    expect(figures.find((f) => f.id === 'p2')?.label.name).toBe('Maximilian');
  });

  it('everybody without a scan has the same mark as soon as one head is too small for the words', () => {
    for (const [, plain, withTeams] of SCREENS) {
      for (let n = 1; n <= 8; n++) {
        for (const teams of [false, true]) {
          const players = Array.from({ length: n }, (_, i) => player(i, { scanned: i % 3 === 0, team: teams ? ((i % 2) as 0 | 1) : null }));
          const marks = layoutStage(players, teams ? withTeams : plain).figures.map((f) => f.scanMark).filter((m) => m !== null);
          expect(marks.includes('icon') && marks.some((m) => m !== 'icon')).toBe(false);
        }
      }
    }
  });
});
