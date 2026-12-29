jest.mock('../src/draw/skiaPackage', () => jest.requireActual('./helpers/fakeSkia'));

import { MAX_EFFECTS, NativeMatchFx } from '../src/draw/NativeMatchFx';
import { loadSkia } from '../src/draw/skia';
import { buildDroneBody, createDroneBody, palette, type HudRenderState, type RenderTarget } from '../src/logic';
import { Canvas, fake } from './helpers/fakeSkia';
import { H, W, body, hudState, label, target } from './helpers/matchScene';

let now: number;
let fx: NativeMatchFx;
let detach: () => void;

beforeEach(() => {
  fake.reset();
  now = 10_000;
  fx = new NativeMatchFx(() => now);
  fx.resize(W, H);
  detach = fx.attach(loadSkia());
});

function draw(targets: RenderTarget[] = [], hud: Partial<HudRenderState> = {}): { texts: string[]; inks: string[]; commands: string[] } {
  const canvas = new Canvas();
  fx.beginFrame(canvas as never);
  fx.render(now, targets, hudState(hud));
  fx.endFrame();
  expect(canvas.depth).toBe(0);
  return { texts: canvas.commands.filter((c) => c.startsWith('text ')).map((c) => c.slice(5)), inks: canvas.inks, commands: canvas.commands };
}
/** Something drawn in this colour, whatever its opacity. */
const inks = (r: { inks: string[] }, css: string): string[] => r.inks.filter((i) => i.includes(` ${css} `));

it('draws the name, the health and what the last hit took', () => {
  const before = draw([target()]);
  expect(before.texts).toEqual(['ANNA']);
  expect(inks(before, palette.DANGER)).toHaveLength(0);
  now += 16;
  const after = draw([target({ label: label({ health: 40 }) })]);
  expect(inks(after, palette.DANGER).length).toBeGreaterThan(0);
  const plain = after.commands.length;
  expect(draw([target({ label: label({ health: 40, shield: { frac: 0.5, timeFrac: 1 } }) })]).commands.length).toBe(plain + 2);
});

it('draws nothing at all on people without a name, also when something happens to them', () => {
  const nothing = draw([]).commands;
  expect(draw([target({ label: null })]).commands).toEqual(nothing);
  expect(draw([target({ label: null, aimed: true })]).commands).toEqual(nothing);
});

it('keeps an effect on somebody out of view hidden, and shows it at their chest or hands once they are there', () => {
  fx.remoteFire(7, '#123456');
  fx.shieldHit(7, null, 5, false);
  expect(inks(draw([]), '#123456')).toHaveLength(0);
  expect(inks(draw([target({ trackId: 7 })]), '#123456')).toHaveLength(1);
});

it('says ELIMINATED with the seconds, and shows a bonus weapon', () => {
  expect(draw([target({ label: label({ alive: false, health: 0, respawnInMs: 2400 }) })]).texts).toEqual(['ANNA', 'ELIMINATED · 3s']);
  expect(draw([target({ trackId: 2, label: label({ special: 'nova' }) })]).texts).toContain('NOVA');
});

it.each([
  ['enemy', palette.ACCENT, 'LOCKED · ANNA'],
  ['ally', palette.OK, 'ALLY · ANNA'],
  ['bonus', palette.WARN, null],
  ['unknown', palette.TEXT_3, 'UNIDENTIFIED'],
  ['blocked', palette.ACCENT, 'BLOCKED'],
] as const)('crosshair %s: broken ring in its colour, and its caption', (crosshair, css, caption) => {
  const r = draw([target({ aimed: true })], { crosshair });
  expect(r.commands.filter((c) => c === 'arc')).toHaveLength(4);
  expect(inks(r, css).filter((i) => i.startsWith('arc'))).toHaveLength(4);
  expect(r.texts.filter((t) => t !== 'ANNA')).toEqual(caption ? [caption] : []);
});

it('crosshair for a person without a name: a hollow ring, no cross and no word', () => {
  const idle = draw([]);
  expect(idle.commands.filter((c) => c === 'line')).toHaveLength(8);
  const r = draw([], { crosshair: 'unnamed' });
  expect(r.commands).toEqual(['circle', 'circle']);
});

it('puts corners around the aimed enemy only', () => {
  const lines = (part: Partial<RenderTarget>): number => draw([target(part)]).commands.filter((c) => c === 'line').length;
  const free = lines({});
  expect(lines({ aimed: true })).toBe(free + 16);
  // Its own mark is two more lines, corners would be sixteen.
  expect(lines({ aimed: true, label: label({ relation: 'ally' }) })).toBe(free + 2);
});

it('shows a shot, the hit marker and the damage, and all of it goes away', () => {
  const calm = draw([target()]).commands.length;
  fx.fire('rifle', { x: 400, y: 200 }, { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso', color: '#ff8800' } as never, '#00ff00');
  fx.confirmHit({ trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' } as never, 20, false);
  now += 30;
  const shot = draw([target()]);
  expect(shot.texts).toContain('−20');
  expect(inks(shot, '#00ff00').length).toBeGreaterThan(0);
  now += 2000;
  expect(draw([target()]).commands).toHaveLength(calm);
  expect(fx.active).toBe(0);
});

it('shows damage at the edges; less motion means weaker and still', () => {
  const edge = (still: boolean): string[] => {
    fx.clear();
    fx.damageTaken(40);
    return inks(draw([], { reducedMotion: still }), palette.DANGER);
  };
  expect(edge(false)).toHaveLength(7);
  expect(edge(true)).toHaveLength(7);
  expect(edge(true)).not.toEqual(edge(false));
  fx.clear();
  const low = (at: number, reducedMotion: boolean): string[] => {
    now = at;
    return inks(draw([], { lowHealth: 0.8, reducedMotion }), palette.DANGER);
  };
  expect(low(20_000, false)).not.toEqual(low(20_130, false));
  expect(low(20_000, true)).toEqual(low(20_130, true));
});

it('covers the screen while the player is out: one word, no crosshair', () => {
  fx.death();
  now += 500;
  expect(draw([], { dead: true, crosshair: 'enemy' }).commands).toEqual(['rect', 'text ELIMINATED']);
});

it('draws drones, the bonus target, pointers at the edge and the scope', () => {
  const drone = target({
    trackId: 9,
    body: buildDroneBody(300, 200, 90, 0, createDroneBody()),
    label: label({ name: 'Drone 1', relation: 'dummy' }),
    drone: { warp: 1, bank: 0, damage: 0.4 },
  });
  const calm = draw([]).commands.length;
  expect(draw([drone]).texts).toEqual(['DRONE 1']);
  expect(draw([drone]).commands.length).toBeGreaterThan(calm + 20);
  const bonus = { active: true, x: 500, y: 180, size: 60, warp: 1, life: 0.5, fizzle: 0, aimed: false, spin: 0, state: 'idle' } as const;
  expect(inks(draw([], { bonus }), palette.WARN).length).toBeGreaterThan(0);
  const pointer = { active: true, x: 830, y: 200, angle: 0, alpha: 1, color: '#aa0000', kind: 'drone' } as const;
  expect(inks(draw([], { pointers: [pointer, { ...pointer, active: false }] }), '#aa0000')).toHaveLength(2);
  expect(draw([], { zoom: 1.5 }).texts).toEqual(['×1.5']);
});

it.each([0.25, 0.5, 1, 1.6])('a plate that fades keeps within its own layer, person of size %d', (size) => {
  // fakeSkia throws when something is drawn outside.
  const b = body(0.5, size);
  const states = [{}, { special: 'nova' as const, shield: { frac: 1, timeFrac: 1 } }, { alive: false, health: 0, respawnInMs: 12_000 }, { relation: 'ally' as const }, { protected: true }, { name: 'Maximilian Weber' }];
  for (const aimed of [false, true]) {
    for (const state of states) {
      for (let i = 0; i < 4; i++) {
        now += 60;
        expect(draw([target({ body: b, aimed, label: label({ confidence: 0.2, ...state }) })], { crosshair: 'enemy' }).texts.length).toBeGreaterThan(0);
      }
    }
  }
});

it('stays within its limits over 10 000 frames of heavy fighting, and frees everything', () => {
  let most = 0;
  const people = [0.2, 0.35, 0.5, 0.65, 0.8].map((x) => body(x));
  for (let i = 0; i < 10_000; i++) {
    now += 16;
    const targets = people.map((b, k) =>
      target({ trackId: k + Math.floor(i / 500) * 10, body: b, aimed: k === 2, label: label({ name: `P${(i >> 4) % 300}-${k}`, color: `#${(4096 + ((i * 7 + k) % 4000)).toString(16)}`, health: (i * 13) % 101, confidence: 0.6 }) }),
    );
    fx.fire('rifle', { x: 420, y: 190 }, null, '#fff');
    fx.confirmHit({ trackId: targets[i % 5].trackId, anchor: null, zone: 'head' } as never, i % 90, i % 7 === 0, i % 11);
    fx.remoteFire(targets[0].trackId, targets[0].label?.color ?? '');
    if (i % 5 === 0) fx.damageTaken(12);
    draw(targets, { crosshair: 'enemy', lowHealth: 0.5 });
    expect(fx.active).toBeLessThanOrEqual(MAX_EFFECTS);
    most = Math.max(most, fake.alive.size);
  }
  // 48 fill paints, 48 line paints, 64 texts and the paint for faded plates.
  expect(most).toBeLessThanOrEqual(161);
  fx.clear();
  expect(fx.active).toBe(0);
  detach();
  expect(fake.alive.size).toBe(0);
  // Without a canvas the game goes on.
  expect(() => fx.render(now, [target()], hudState())).not.toThrow();
});

it('a canvas that starts before the old one ended keeps its paints', () => {
  const again = fx.attach(loadSkia());
  detach();
  expect(draw([target()]).texts).toEqual(['ANNA']);
  again();
  expect(fake.alive.size).toBe(0);
});
