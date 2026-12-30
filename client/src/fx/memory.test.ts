// Memory of the sprites (#66, ADR-0037): decoded images plus every canvas the engine holds, for whole sessions.

import { describe, expect, it } from 'vitest';
import { DRONE_COLOR } from '../game/drones';
import { buildDroneBody, createDroneBody } from '../game/droneBody';
import { PLAYER_COLORS } from '../../../shared/constants';
import type { BonusVisual, RenderTarget, TargetLabel } from '../types';
import { FxEngine } from './FxEngine';
import { GfxStore } from './gfx';
import { GFX_MANIFESTS } from './gfxFiles';
import type { GfxImage } from './gfx';
import { ANY_IDS, hudState } from './sprites.fixture';
import { MockCanvas, makeBody, mockCanvasFactory } from './test-helpers';

/** Images and canvases together, RGBA, on a common phone (844 x 390 CSS px at DPR 2). */
const MAX_BYTES = 40_000_000;
const W = 844;
const H = 390;

const size = (c: { width: number; height: number }): number => c.width * c.height * 4;

async function session() {
  const images = new Set<{ width: number; height: number }>();
  const sizes = new Map([...GFX_MANIFESTS.values()].flatMap((m) => m.layers.map((l) => [l.file, l] as const)));
  const store = new GfxStore(GFX_MANIFESTS, new Map([...sizes.keys()].map((f) => [f, f])), async (file) => {
    const l = sizes.get(file)!;
    const cols = l.frames?.cols ?? 1;
    const img = { width: l.px[0] * cols, height: l.px[1] * Math.ceil((l.frames?.count ?? 1) / cols), close: () => images.delete(img) };
    images.add(img);
    return img as unknown as GfxImage;
  });
  await store.load();
  const screen = new MockCanvas();
  const canvases: HTMLCanvasElement[] = [];
  const engine = new FxEngine(screen as unknown as HTMLCanvasElement, {
    createCanvas: (w, h) => {
      const c = mockCanvasFactory(w, h);
      canvases.push(c);
      return c;
    },
    gfx: store,
    seed: 1,
  });
  // Every canvas counts until the engine gives it back (size 0), as on iOS.
  const bytes = (): number => size(screen) + [...images].reduce((s, i) => s + size(i), 0) + canvases.reduce((s, c) => s + size(c), 0);
  let t = 0;
  const play = (own: string, others: readonly string[], drones: boolean): number => {
    engine.resize(W, H, 2);
    engine.prepare(own, drones ? DRONE_COLOR : null);
    const label = (color: string, relation: TargetLabel['relation']): TargetLabel => ({ playerId: color, name: 'A', color, health: 100, maxHealth: 100, alive: true, protected: false, respawnInMs: null, relation, confidence: 1 });
    const targets: RenderTarget[] = others.map((color, i) => ({ trackId: i + 1, body: makeBody({ x: 60 + i * 100, y: 100, scale: 50 }), alpha: 1, label: label(color, 'enemy'), aimed: false }));
    if (drones) {
      for (const [i, scale] of [50, 160].entries())
        for (const aimed of [false, true]) {
          targets.push({ trackId: 1000 + targets.length, body: buildDroneBody(200 + i * 300, 150, scale, 0, createDroneBody()), alpha: 1, label: label(DRONE_COLOR, 'dummy'), aimed, drone: { bank: 0, warp: 1, damage: 0 } });
        }
    }
    const bonus: BonusVisual = { active: true, x: 300, y: 200, size: 90, warp: 1, life: 0.9, spin: 0, state: 'idle', aimed: false, fizzle: 0 };
    for (const weapon of ANY_IDS) {
      for (let i = 0; i < 40; i++) {
        if (i === 5) {
          engine.fire(weapon, { x: 160, y: 120 }, { trackId: 1, anchor: { u: 0, v: 0.4 }, zone: 'torso' }, own);
          if (others.length > 0) engine.remoteImpact(1, { u: 0, v: 0.4 }, 'torso', others[0], true);
        }
        engine.render((t += 16), targets, hudState({ weapon, bonus }));
      }
    }
    return bytes();
  };
  return { engine, play, bytes };
}

describe('sprite memory', () => {
  it('stays within the budget in a practice game with every weapon, drones and a bonus crystal', async () => {
    const s = await session();
    const held = s.play(PLAYER_COLORS[0], [], true);
    expect(held).toBeLessThan(MAX_BYTES);
    // Turning the phone twice frees the pictures of the other size.
    s.engine.resize(H, W, 2);
    s.engine.resize(W, H, 2);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.play(PLAYER_COLORS[0], [], true)).toBeLessThan(MAX_BYTES);
  });

  it('stays within the budget in a full match, and does not grow with the colours of a session', async () => {
    const s = await session();
    const full = s.play(PLAYER_COLORS[0], PLAYER_COLORS.slice(1, 8), false);
    expect(full).toBeLessThan(MAX_BYTES);
    s.engine.releaseSprites();
    const home = s.bytes();
    const matches: number[] = [];
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 8; i++) {
      matches.push(s.play(PLAYER_COLORS[i], [PLAYER_COLORS[(i + 1) % 8]], i === 3));
      await settle();
      if (i === 3) expect(s.play(PLAYER_COLORS[i], [], true)).toBeLessThan(MAX_BYTES);
      s.engine.releaseSprites();
      await settle();
      expect(s.bytes(), `after match ${i}`).toBeLessThan(home + 1_000_000);
    }
    expect(Math.abs(matches[7] - matches[0])).toBeLessThan(200_000);
  });
});
