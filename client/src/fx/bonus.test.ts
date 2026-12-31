import { describe, expect, it } from 'vitest';
import { buildDroneBody, createDroneBody } from '../game/droneBody';
import type { BonusVisual, HudRenderState, RenderTarget, ScreenPointer, TargetLabel } from '../types';
import { BONUS_FRAMES, BONUS_HULL_CSS, BonusRenderer, crystalFrame, crystalSpriteSize, placeBonusTag, RING_R, ringAlpha, spinPosition, TAG_H, type TagPlace } from './bonus';

import { GfxStore, type GfxImage } from './gfx';
import { GFX_MANIFESTS, GFX_URLS } from './gfxFiles';

const SPRITE2 = crystalSpriteSize(2);
const SPRITE1 = crystalSpriteSize(1);
import { FxEngine } from './FxEngine';
import { shellSize } from './shield';
import { NameplateRenderer, PlateState } from './nameplate';
import { ColorTable } from './color';
import { TextCache } from './text';
import { MockCanvas, makeBody, mockCanvasFactory, type MockContext2D } from './test-helpers';
import { emptyStore } from './sprites.fixture';

const FRAME = 1000 / 60;

function visual(patch: Partial<BonusVisual> = {}): BonusVisual {
  return { active: true, x: 200, y: 300, size: 90, warp: 1, life: 0.8, state: 'idle', fizzle: 0, spin: 0.3, aimed: false, ...patch };
}

function hud(patch: Partial<HudRenderState> = {}): HudRenderState {
  return {
    crosshair: 'idle',
    weapon: 'blaster',
    zoom: 1,
    reloading: null,
    switching: null,
    lowHealth: 0,
    dead: false,
    protected: false,
    showSkeleton: false,
    showWeapon: false,
    ...patch,
  };
}

function label(patch: Partial<TargetLabel> = {}): TargetLabel {
  return {
    playerId: 'bob',
    name: 'BOB',
    color: '#FF2BD6',
    health: 100,
    maxHealth: 100,
    alive: true,
    protected: false,
    respawnInMs: null,
    relation: 'enemy',
    confidence: 1,
    shield: null,
    special: null,
    ...patch,
  };
}

describe('BonusRenderer (ADR-0034)', () => {
  it('without the rendered pictures: bakes 4 frames + grey once at the canvas DPR (no halo), under 3 MB at DPR 2, and cross-fades two frames', () => {
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new BonusRenderer(mockCanvasFactory);
    expect(r.created).toBe(0); // lazy: nothing before the first spawn
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    for (let i = 0; i < 20; i++) r.draw(ctx as unknown as CanvasRenderingContext2D, visual({ spin: i * 0.05 }), i / 60, 2, 0, 0, false);
    expect(r.created).toBe(BONUS_FRAMES + 1);
    expect(r.bytes).toBe((BONUS_FRAMES + 1) * SPRITE2.w * SPRITE2.h * 4);
    expect(r.bytes).toBeLessThanOrEqual(3 * 1024 * 1024);
    const frames = ctx.images.filter((c) => c.srcW === SPRITE2.w && c.srcH === SPRITE2.h);
    expect(frames.length).toBeGreaterThanOrEqual(20);
    expect(frames.length).toBeLessThanOrEqual(40); // at most two crystal frames per draw
    // Centred on the target (device px = 2 x CSS px), context restored.
    expect(frames[0].cx).toBeCloseTo(400, 6);
    expect(frames[0].cy).toBeCloseTo(600, 6);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
    expect(ctx.shadowBlur).toBe(0);
  });

  it('sprites are baked at the resolution drawn (no 2-3x upscale on DPR 2 phones)', () => {
    // A screen-mode target at its largest (140 CSS px) on a DPR-2 canvas: the hull is drawn 1:1 from the sprite.
    expect(SPRITE2.hull).toBe(2 * BONUS_HULL_CSS);
    expect(SPRITE1.hull).toBe(BONUS_HULL_CSS);
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new BonusRenderer(mockCanvasFactory);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    r.draw(ctx as unknown as CanvasRenderingContext2D, visual({ size: 140, spin: 0 }), 0, 2, 0, 0, true);
    const img = ctx.images.find((c) => c.srcW === SPRITE2.w)!;
    // Drawn width in device px (the mock applies the transform) / sprite width: about 1.
    expect(img.w / img.srcW).toBeCloseTo(1, 1);
    // A world-mode target at the 220 px cap: at most 1.6x.
    r.draw(ctx as unknown as CanvasRenderingContext2D, visual({ size: 220, spin: 0 }), 0, 2, 0, 0, true);
    const big = ctx.images.filter((c) => c.srcW === SPRITE2.w).at(-1)!;
    expect(big.w / big.srcW).toBeLessThanOrEqual(1.6);
    // A DPR change rebakes, the budget stays exact.
    r.draw(ctx as unknown as CanvasRenderingContext2D, visual(), 0, 1, 0, 0, true);
    expect(r.bytes).toBe((BONUS_FRAMES + 1) * SPRITE1.w * SPRITE1.h * 4);
  });

  it('draws nothing when inactive; the fizzle uses the grey frame and shrinks', () => {
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new BonusRenderer(mockCanvasFactory);
    r.draw(ctx as unknown as CanvasRenderingContext2D, visual({ active: false }), 0, 1, 0, 0, false);
    expect(ctx.images).toHaveLength(0);
    r.draw(ctx as unknown as CanvasRenderingContext2D, visual({ state: 'fizzle', fizzle: 0.5 }), 0, 1, 0, 0, false);
    const crystal = ctx.images.filter((c) => c.srcW === SPRITE1.w);
    expect(crystal).toHaveLength(1);
    expect(crystal[0].w).toBeLessThan(90 * 1.15);
  });

  it('spin frames wrap every quarter turn; the ring pulses only late, steady with reduced motion', () => {
    expect(spinPosition(0)).toBe(0);
    expect(spinPosition(Math.PI / 4)).toBeCloseTo(BONUS_FRAMES / 2);
    expect(spinPosition(Math.PI / 2 + 0.01)).toBeCloseTo(spinPosition(0.01));
    expect(spinPosition(-0.1)).toBeGreaterThan(0);
    expect(ringAlpha(0.9, 0.25, false)).toBe(0.6);
    expect(ringAlpha(0.1, 0.25, false)).toBeCloseTo(0.8);
    expect(ringAlpha(0.1, 0.75, false)).toBeCloseTo(0.4);
    expect(ringAlpha(0.1, 0.25, true)).toBe(0.8);
  });

  it('the tag stands clear of the crystal and its ring, on screen, and does not jump to and fro', () => {
    const out = { x: 0, y: 0 };
    const w = 64;
    for (const [sw, sh] of [[568, 320], [667, 375], [844, 390], [932, 430]]) {
      for (const size of [50, 75, 90, 140, 200]) {
        for (const [dx, dy] of [[0, 0], [-0.5, 0], [0.5, 0], [0, -0.7], [0, 0.7]]) {
          const x = sw / 2 + dx * size;
          const y = sh / 2 + dy * size;
          const r = size * RING_R;
          const place = placeBonusTag(x, y, r, w, sw, sh, 'above', out);
          // Distance from the ring's centre to the nearest point of the tag.
          const gap = Math.hypot(Math.max(0, Math.abs(out.x - x) - w / 2), Math.max(0, Math.abs(out.y - y) - TAG_H / 2)) - r;
          expect(gap, `${sw}x${sh} size ${size} ${place}`).toBeGreaterThan(3);
          expect(out.x - w / 2).toBeGreaterThanOrEqual(12);
          expect(out.x + w / 2).toBeLessThanOrEqual(sw - 12);
          // Below the match timer.
          expect(out.y - TAG_H / 2).toBeGreaterThanOrEqual(60);
          expect(out.y + TAG_H / 2).toBeLessThanOrEqual(sh - 12);
        }
      }
    }
    // Near the screen edges.
    expect(placeBonusTag(60, 100, 50, w, 844, 390, 'above', out)).toBe('right');
    expect(placeBonusTag(790, 100, 50, w, 844, 390, 'above', out)).toBe('left');
    placeBonusTag(20, 300, 50, w, 844, 390, 'above', out);
    expect(out.x - w / 2).toBe(12);
    // Small movements around the limit keep the place.
    let was: TagPlace = 'above';
    const seen = new Set<TagPlace>();
    for (let i = 0; i < 40; i++) seen.add((was = placeBonusTag(422, 150 + 2 * Math.sin(i), 52, w, 844, 390, was, out)));
    expect(seen.size).toBeLessThanOrEqual(1);
    // Fills the screen: still inside it.
    placeBonusTag(284, 160, 400, w, 568, 320, 'above', out);
    expect(out.y).toBeGreaterThan(60);
  });

  it('while scoped the tag is clear of the ring and of both lines of the reticle', () => {
    const out = { x: 0, y: 0 };
    const w = 64;
    for (const [sw, sh] of [[568, 320], [844, 390]]) {
      for (const size of [30, 50, 75, 90]) {
        const r = size * RING_R;
        expect(placeBonusTag(sw / 2, sh / 2, r, w, sw, sh, 'above', out, true)).toBe('corner');
        expect(out.x - w / 2 - sw / 2).toBeGreaterThan(12);
        expect(sh / 2 - out.y - TAG_H / 2).toBeGreaterThan(12);
        expect(Math.hypot(out.x - w / 2 - sw / 2, out.y + TAG_H / 2 - sh / 2) - r).toBeGreaterThan(3);
      }
      // Too large for that: placed as without the scope.
      expect(placeBonusTag(sw / 2, sh / 2, 170, w, sw, sh, 'above', out, true)).not.toBe('corner');
    }
  });

  it('draws the tag as one cached picture, only while the target is aimed at', () => {
    const ctx = new MockCanvas(844, 390).getContext('2d') as MockContext2D;
    const c = ctx as unknown as CanvasRenderingContext2D;
    let made = 0;
    const r = new BonusRenderer((w, h) => (made++, mockCanvasFactory(w, h)));
    const at = { x: 422, y: 195 };
    r.draw(c, visual(at), 0, 1, 0, 0, false);
    const before = made;
    const plain = ctx.images.length;
    r.drawTag(c, visual(at), 1, 0, 0, false);
    expect(ctx.images.length).toBe(plain);
    r.drawTag(c, visual({ ...at, aimed: true }), 1, 0, 0, false);
    expect(ctx.images.length).toBe(plain + 1);
    expect(ctx.images.at(-1)!.h).toBe(TAG_H);
    const first = made;
    expect(first).toBeGreaterThan(before);
    r.drawTag(c, visual({ ...at, aimed: true }), 1, 0, 0, false);
    expect(made).toBe(first);
    r.drawTag(c, visual({ ...at, state: 'fizzle', fizzle: 0.2, aimed: true }), 1, 0, 0, false);
    expect(ctx.images.length).toBe(plain + 2);
    expect(ctx.globalAlpha).toBe(1);
    r.clear();
  });

  it('bonus pointer: sand chevron on a dark panel with a progress arc, no additive blending', () => {
    const canvas = new MockCanvas(400, 800);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const r = new BonusRenderer(mockCanvasFactory);
    const p: ScreenPointer = { active: true, x: 20, y: 300, angle: Math.PI, color: '#FFC94D', alpha: 1, kind: 'bonus', progress: 0.5 };
    r.drawPointer(ctx as unknown as CanvasRenderingContext2D, p, 0, 1, 0, 0, false);
    expect(ctx.images.filter((c) => c.srcW === 64)).toHaveLength(1);
    expect(ctx.images.every((c) => c.composite === 'source-over')).toBe(true);
    expect(ctx.globalAlpha).toBe(1);
  });
});

describe('BonusRenderer with the rendered crystal (#66)', () => {
  const manifest = GFX_MANIFESTS.get('crystal')!;
  const spin = manifest.layers.find((l) => l.name === 'spin')!;
  const [fw, fh] = spin.px;

  it('has a seamless spin: enough frames for one sixth of a turn, wrapping both ways', () => {
    const n = spin.frames!.count;
    expect(n).toBeGreaterThanOrEqual(16);
    expect(crystalFrame(0, n)).toBe(0);
    expect(crystalFrame(Math.PI / 6, n)).toBeCloseTo(n / 2);
    expect(crystalFrame(Math.PI / 3 + 0.01, n)).toBeCloseTo(crystalFrame(0.01, n));
    for (const a of [-1e-18, -0.1, 7, NaN]) {
      expect(crystalFrame(a, n)).toBeGreaterThanOrEqual(0);
      expect(crystalFrame(a, n)).toBeLessThan(n);
    }
  });

  it('switches over when the pictures are decoded; full size when large, half size when small; one grey picture per fizzle', async () => {
    let online = false;
    const store = new GfxStore(new Map([['crystal', manifest]]), GFX_URLS, async () => {
      if (!online) throw new Error('offline');
      return { width: fw, height: fh } as GfxImage;
    }, async () => undefined);
    const ctx = new MockCanvas(400, 800).getContext('2d') as MockContext2D;
    const c = ctx as unknown as CanvasRenderingContext2D;
    const r = new BonusRenderer(mockCanvasFactory, store);
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    await store.load();
    r.draw(c, visual({ spin: 0 }), 0, 2, 0, 0, false);
    expect(ctx.images[0].srcW).toBe(SPRITE2.w); // line art meanwhile
    online = true;
    await store.load();
    ctx.clearImages();
    r.draw(c, visual({ spin: 0.03, size: 140 }), 0, 2, 0, 0, false);
    expect(ctx.images).toHaveLength(3); // cradle + two cross-faded frames
    expect(ctx.images[1].w).toBeCloseTo(spin.w * 280, 3);
    expect(ctx.images[1].cx).toBeCloseTo(400 + (spin.x + spin.w / 2) * 280, 3);
    const created = r.created;
    r.draw(c, visual({ spin: 0.5, size: 40 }), 0, 2, 0, 0, false);
    expect(ctx.images.at(-1)!.srcW).toBeLessThan(fw * spin.frames!.cols); // the half-size copy
    expect(r.created).toBe(created);
    for (let i = 0; i < 5; i++) r.draw(c, visual({ state: 'fizzle', fizzle: i / 10 }), 0, 2, 0, 0, false);
    expect(r.created).toBe(created + 1);
    expect(r.bytes).toBeLessThan(5 * 1024 * 1024);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.shadowBlur).toBe(0);
  });
});

describe('FxEngine with bonus targets and shields', () => {
  function setup() {
    const canvas = new MockCanvas();
    const engine = new FxEngine(canvas as unknown as HTMLCanvasElement, { createCanvas: mockCanvasFactory, seed: 7, gfx: emptyStore() });
    engine.resize(400, 800, 1);
    const ctx = canvas.getContext('2d') as MockContext2D;
    let t = 10_000;
    const run = (ms: number, targets: RenderTarget[], state: HudRenderState = hud()): void => {
      const end = t + ms;
      while (t < end - 1e-9) {
        t = Math.min(end, t + FRAME);
        engine.render(t, targets, state);
      }
    };
    return { engine, ctx, run };
  }

  it('draws the bonus target and its pointer, the claim burst, nova fire, shield hits and the hex shell', () => {
    const { engine, ctx, run } = setup();
    const v = visual();
    const bonusPointer: ScreenPointer = { active: true, x: 10, y: 400, angle: Math.PI, color: '#FFC94D', alpha: 1, kind: 'bonus', progress: 0.4 };
    run(100, [], hud({ bonus: v, pointers: [bonusPointer], weapon: 'nova', crosshair: 'bonus' }));
    expect(ctx.images.some((c) => c.srcW === SPRITE1.w)).toBe(true);
    expect(engine.bonusSprites.created).toBeGreaterThanOrEqual(BONUS_FRAMES + 1);
    engine.fire('nova', { x: 200, y: 400 }, null, '#00E5FF');
    engine.bonusClaimed(v.x, v.y, v.size);
    v.active = false;
    run(200, [], hud({ bonus: v, weapon: 'nova' }));
    expect(engine.particleCount).toBeGreaterThan(0);

    const body = makeBody({ x: 200, y: 400, scale: 90 });
    const person: RenderTarget = { trackId: 3, body, alpha: 1, label: label({ shield: { frac: 0.6, timeFrac: 0.5 }, special: 'nova' }), aimed: false };
    ctx.clearImages();
    run(100, [person], hud({ shield: 0.5 }));
    expect(ctx.images.some((c) => c.srcW === shellSize(1).w && c.srcH === shellSize(1).h)).toBe(true);
    engine.shieldHit(3, { u: 0, v: 0.6 }, 20, false);
    engine.confirmHit({ trackId: 3, anchor: { u: 0, v: 0.6 }, zone: 'torso' }, 0, false, 20);
    engine.shieldHit(3, null, 30, true);
    engine.shieldTaken(20);
    run(300, [person], hud({ shield: 0.4 }));
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });

  it('a drone target never gets a hex shell', () => {
    const { ctx, run } = setup();
    const body = buildDroneBody(200, 400, 80, 0, createDroneBody());
    const drone: RenderTarget = { trackId: 2 ** 30, body, alpha: 1, label: label({ shield: { frac: 1, timeFrac: 1 } }), aimed: false, drone: { bank: 0, warp: 1, damage: 0 } };
    run(50, [drone]);
    expect(ctx.images.some((c) => c.srcW === shellSize(1).w && c.srcH === shellSize(1).h)).toBe(false);
  });
});

describe('nameplate bonus marks', () => {
  it('draws a thin shield bar with a shield glyph and caches the NOVA tag per plate', () => {
    const colors = new ColorTable();
    const text = new TextCache(mockCanvasFactory);
    const r = new NameplateRenderer(colors, text);
    const canvas = new MockCanvas(800, 400);
    const ctx = canvas.getContext('2d') as MockContext2D;
    const st = new PlateState();
    const body = makeBody({ x: 300, y: 250, scale: 90 });
    const target: RenderTarget = { trackId: 1, body, alpha: 1, label: label({ shield: { frac: 0.5, timeFrac: 1 }, special: 'nova' }), aimed: false };
    r.layout(st, target, 0, 0, 800, 400);
    const plain: RenderTarget = { ...target, label: label() };
    const st2 = new PlateState();
    r.layout(st2, plain, 0, 0, 800, 400);
    expect(st.box.h).toBeGreaterThan(st2.box.h); // room for the shield bar
    const before = ctx.ops;
    r.draw(ctx as unknown as CanvasRenderingContext2D, st, target, 0);
    const withMarks = ctx.ops - before;
    const sprite = st.tagSprite;
    expect(sprite).not.toBeNull();
    r.draw(ctx as unknown as CanvasRenderingContext2D, st, target, 16);
    expect(st.tagSprite).toBe(sprite); // cached, no new text sprite per frame
    const b2 = ctx.ops;
    r.draw(ctx as unknown as CanvasRenderingContext2D, st2, plain, 0);
    expect(ctx.ops - b2).toBeLessThan(withMarks);
    expect(ctx.globalAlpha).toBe(1);
  });
});
