import { describe, expect, it, vi } from 'vitest';
import { ANY_IDS, loadedStore, hudState } from './sprites.fixture';
import { WEAPONS } from '../../../shared/constants';
import { ColorTable } from './color';
import { FxEngine } from './FxEngine';
import { GunView } from './gun';
import { ParticleSystem, PK_PIXEL } from './particles';
import { Rng } from './rng';
import { BEAM_BLEND, SpriteCache, drawSheet, drawStrip } from './sprites';
import { MockCanvas, MockContext2D, makeBody, mockCanvasFactory } from './test-helpers';

const W = 844;
const H = 390;

describe('effect sheets', () => {
  it('ships every sheet the renderer asks for, with tint / overlay pairs', async () => {
    const colors = new ColorTable();
    const cache = new SpriteCache(mockCanvasFactory, await loadedStore());
    const col = colors.get('#8FD3CA');
    for (const id of ANY_IDS) {
      const s = cache.sheet(`muzzle-${id}`, col)!;
      expect(s.count, id).toBe(3);
      // The muzzle sits left of the middle: the discharge points along +x.
      expect(s.ox).toBeGreaterThan(0);
      expect(s.ox).toBeLessThan(s.w * 0.45);
      expect(s.oy).toBeCloseTo(s.h / 2, 2);
      expect(cache.sheet(`impact-${id}`, col), id).toMatchObject({ count: 4 });
    }
    expect(cache.sheet('beam', col)).toMatchObject({ count: 3, ox: 0 });
    expect(cache.sheet('mark', col)).toMatchObject({ count: 2 });
    expect(cache.sheet('shield', col)).toMatchObject({ count: 3 });
    expect(cache.sheet('bolt', col)).toMatchObject({ count: 4 });
    expect(cache.sheet('ring', col)).toMatchObject({ count: 3 });
    expect(cache.sheet('shard', col)).toMatchObject({ count: 12 });
    expect(cache.sheet('smoke', null)).toMatchObject({ count: 4 });
    // Line and hatch veil; the origin is on the line, with only the torn edge below it.
    const derez = cache.sheet('derez', col)!;
    expect(derez.count).toBe(2);
    expect(derez.oy / derez.h).toBeGreaterThan(0.75);
  });

  it('is baked once per colour', async () => {
    const create = vi.fn(mockCanvasFactory);
    const colors = new ColorTable();
    const cache = new SpriteCache(create, await loadedStore());
    const a = cache.sheet('impact-blaster', colors.get('#8FD3CA'));
    expect(cache.sheet('impact-blaster', colors.get('#8FD3CA'))).toBe(a);
    expect(cache.sheet('impact-blaster', colors.get('#E2A9C8'))).not.toBe(a);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('gives null without images, so callers draw the vector marks', () => {
    const col = new ColorTable().get('#8FD3CA');
    expect(new SpriteCache(mockCanvasFactory).sheet('impact-blaster', col)).toBeNull();
  });

  it('puts the origin of a frame at the given point, turned or not', async () => {
    const s = new SpriteCache(mockCanvasFactory, await loadedStore()).sheet('muzzle-blaster', new ColorTable().get('#8FD3CA'))!;
    const ctx = new MockCanvas(10, 10).getContext('2d') as MockContext2D;
    const g = ctx as unknown as CanvasRenderingContext2D;
    drawSheet(g, s, 99, 100, 50, s.w);
    expect(ctx.images[0].cx).toBeCloseTo(100 + s.w / 2 - s.ox);
    expect(ctx.images[0].cy).toBeCloseTo(50);
    drawSheet(g, s, 0, 100, 50, s.w, Math.PI / 2, true);
    expect(ctx.images[1].cx).toBeCloseTo(100);
    expect(ctx.images[1].cy).toBeCloseTo(50 + s.w / 2 - s.ox);
  });
});

describe('muzzle burst and reload cues', () => {
  it('points along the shot, lights the gun and is over within an eighth of a second', async () => {
    for (const leftHanded of [false, true]) {
      const store = await loadedStore();
      const v = new GunView(mockCanvasFactory, new ColorTable(), new SpriteCache(mockCanvasFactory, store), new Rng(1), store);
      v.resize(W, H, 1);
      v.update(1000, 0.016, hudState({ leftHanded }));
      const calls = (now: number) => {
        const ctx = new MockCanvas(W, H).getContext('2d') as MockContext2D;
        v.draw(ctx as unknown as CanvasRenderingContext2D, now, { x: 0, y: 0 });
        return ctx.images.slice();
      };
      const rest = calls(1000).length;
      v.fire('blaster', 1000);
      const m = v.muzzle({ x: 0, y: 0 });
      const during = calls(1030);
      // The burst, and the lit copies of the layers near the muzzle.
      expect(during.length).toBeGreaterThan(rest + 1);
      // First = behind the gun; its middle lies from the muzzle towards the crosshair.
      const dot = (during[0].cx - m.x) * (W / 2 - m.x) + (during[0].cy - m.y) * (H / 2 - m.y);
      expect(dot).toBeGreaterThan(0);
      expect(calls(1125).length).toBe(rest);
    }
  });

  it('reports the cell leaving and locking in once per reload', async () => {
    const store = await loadedStore();
    const cuesOf = (weapon: (typeof ANY_IDS)[number]): number[] => {
      const v = new GunView(mockCanvasFactory, new ColorTable(), new SpriteCache(mockCanvasFactory, store), new Rng(1), store);
      v.resize(W, H, 1);
      const cues: number[] = [];
      const p = { x: 0, y: 0 };
      for (let round = 0; round < 2; round++) {
        for (let i = 0; i <= 60; i++) {
          v.update(1000 + (round * 61 + i) * 16, 0.016, hudState({ weapon, reloading: i < 60 ? i / 60 : null }));
          const c = v.reloadCue(p);
          if (c) {
            cues.push(c);
            expect(p.x > W / 2 && p.x < W && p.y > H / 2 && p.y < H * 1.2).toBe(true);
          }
        }
      }
      return cues;
    };
    expect(cuesOf('rifle')).toEqual([1, 2, 1, 2]);
    expect(cuesOf('rail')).toEqual([1, 2, 1, 2]);
    // The pistol has its own haze layer instead of the engine's smoke; the Nova Cannon is never reloaded.
    expect(cuesOf('blaster')).toEqual([2, 2]);
    expect(cuesOf('nova')).toEqual([]);
  });
});

describe('effects with rendered sheets', () => {
  const play = async (reducedMotion: boolean): Promise<{ max: number; left: number; composites: string[] }> => {
    const canvas = new MockCanvas();
    const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 3, gfx: await loadedStore() });
    engine.resize(W, H, 2);
    const target = { trackId: 1, body: makeBody({ x: 420, y: 120, scale: 70 }), alpha: 1, label: null, aimed: true };
    const hit = { trackId: 1, anchor: { u: 0, v: 0.5 }, zone: 'torso' as const };
    let t = 0;
    let max = 0;
    const run = (ms: number, weapon: (typeof ANY_IDS)[number], reloading = false): void => {
      for (const end = t + ms; t < end; t += 16) {
        engine.render(t, [target], hudState({ weapon, reducedMotion, reloading: reloading ? 1 - (end - t) / ms : null }));
        max = Math.max(max, engine.particleCount);
      }
    };
    for (const w of ANY_IDS) {
      run(900, w);
      engine.fire(w, { x: 420, y: 160 }, hit, '#8FD3CA');
      engine.confirmHit(hit, 20, w === 'rail');
      engine.blocked(1, null);
      engine.shieldHit(1, null, 20, true);
      engine.remoteFire(1, '#E2A9C8');
      run(100, w);
      engine.fire(w, { x: 100, y: 60 }, null, '#8FD3CA');
      run(1000, w, true);
    }
    run(2000, 'blaster');
    return { max, left: engine.effectCount + engine.particleCount, composites: [...(canvas.getContext('2d') as MockContext2D).composites] };
  };

  it('plays every effect matte, leaves nothing behind, and is calmer with reduced motion', async () => {
    const full = await play(false);
    expect(full.composites).toEqual(['source-over']);
    expect(full.left).toBe(0);
    const calm = await play(true);
    expect(calm.left).toBe(0);
    expect(calm.max).toBeLessThan(full.max * 0.7);
  });
});

describe('shots', () => {
  it('stretches a bolt from its tail to its head and a beam only as far as it got', async () => {
    const cache = new SpriteCache(mockCanvasFactory, await loadedStore());
    const col = new ColorTable().get('#8FD3CA');
    const ctx = new MockCanvas(10, 10).getContext('2d') as MockContext2D;
    const g = ctx as unknown as CanvasRenderingContext2D;
    drawStrip(g, cache.sheet('bolt', col)!, 0, 100, 100, 100, 40, 8);
    expect(ctx.images[0]).toMatchObject({ cx: 100, cy: 70, w: 60, h: 8 });
    drawStrip(g, cache.sheet('beam', col)!, 1, 0, 0, 200, 0, 20, 0.5);
    expect(ctx.images[1]).toMatchObject({ cx: 50, cy: 0, w: 100, h: 20 });
    drawStrip(g, cache.sheet('beam', col)!, 1, 5, 5, 5, 5, 20);
    expect(ctx.images).toHaveLength(2);
  });
});

describe('shot colours and variation', () => {
  it('blends the beam once from the weapon colour to the player colour, and no other sheet', async () => {
    const stops: Array<[number, string]> = [];
    const spy = vi.spyOn(MockContext2D.prototype, 'createLinearGradient').mockImplementation(() => ({ addColorStop: (...stop: [number, string]) => void stops.push(stop) }) as never);
    try {
      const cache = new SpriteCache(mockCanvasFactory, await loadedStore());
      const col = new ColorTable().get('#E2A9C8');
      for (let i = 0; i < 3; i++) cache.sheet('beam', col);
      const frame = [
        [BEAM_BLEND[0], WEAPONS.rail.accent],
        [BEAM_BLEND[1], col.css],
      ];
      expect(stops).toEqual([...frame, ...frame, ...frame]); // three frames, baked once
      // At least the far half, against the target, tells who fired.
      expect(BEAM_BLEND[1]).toBeLessThanOrEqual(0.5);
      cache.sheet('bolt', col);
      cache.sheet('muzzle-rail', col);
      expect(stops).toHaveLength(6);
    } finally {
      spy.mockRestore();
    }
  });

  it('leans each burst a little off the shot, but keeps the Rail Lance arcs on their beam', async () => {
    const fired = vi.spyOn(GunView.prototype, 'fire');
    try {
      const engine = new FxEngine(new MockCanvas() as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 3, gfx: await loadedStore() });
      engine.resize(W, H, 2);
      let t = 0;
      const aim = (weapon: (typeof ANY_IDS)[number]): number[] => {
        engine.fire(weapon, { x: 300, y: 120 }, null, '#8FD3CA');
        engine.render((t += 16), [], hudState({ weapon }));
        return fired.mock.calls.at(-1)!.slice(2) as number[];
      };
      const shots = [aim('blaster'), aim('blaster'), aim('blaster')];
      expect(new Set(shots.map(String)).size).toBe(3);
      for (const [x, y] of shots) expect(Math.hypot(x - 300, y - 120)).toBeLessThan(0.21 * Math.hypot(W, H));
      const rail = aim('rail');
      expect(rail[0]).toBeCloseTo(300);
      expect(rail[1]).toBeCloseTo(120);
    } finally {
      fired.mockRestore();
    }
  });
});

describe('Pulse Rifle bursts', () => {
  it('never lean the same way twice in a row', async () => {
    const fired = vi.spyOn(GunView.prototype, 'fire');
    try {
      const engine = new FxEngine(new MockCanvas() as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 9, gfx: await loadedStore() });
      engine.resize(W, H, 2);
      // A target far away along x from the muzzle: the offset in y is the lean.
      const at = Array.from({ length: 30 }, (_, i) => {
        engine.fire('rifle', { x: -1e6, y: 120 }, null, '#8FD3CA');
        engine.render((i + 1) * 100, [], hudState({ weapon: 'rifle' }));
        return ((fired.mock.calls.at(-1)![3] as number) - 120) / 1e6;
      });
      for (let i = 1; i < at.length; i++) expect(Math.abs(at[i] - at[i - 1])).toBeGreaterThan(0.29);
      expect(Math.max(...at.map(Math.abs))).toBeLessThan(0.61);
    } finally {
      fired.mockRestore();
    }
  });
});

describe('delayed particles', () => {
  it('wait unseen and still, then live their full life', () => {
    const ps = new ParticleSystem(4);
    ps.spawn(PK_PIXEL, 1, 10, 10, 100, 0, 0.5, 4, 0, 0, 0, 0.2);
    ps.update(0.1);
    expect(ps.x[0]).toBe(10);
    expect(ps.t(0)).toBeLessThan(0);
    ps.update(0.15);
    expect(ps.x[0]).toBeGreaterThan(10);
    ps.update(0.4);
    expect(ps.count).toBe(1);
    ps.update(0.1);
    expect(ps.count).toBe(0);
  });
});
