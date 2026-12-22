import { describe, expect, it } from 'vitest';
import { DISPLAY_STACK, fontString, makeStyle, TextCache, UI_STACK } from './text';
import { MockCanvas, type MockContext2D } from './test-helpers';

function recordingFactory(): { create: (w: number, h: number) => HTMLCanvasElement; canvases: MockCanvas[] } {
  const canvases: MockCanvas[] = [];
  const create = (w: number, h: number): HTMLCanvasElement => {
    const c = new MockCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
    canvases.push(c);
    return c as unknown as HTMLCanvasElement;
  };
  return { create, canvases };
}

describe('canvas text (Graphite, #57)', () => {
  it('uses the bundled Inter Tight (display) and Inter (UI) families with a system fallback, never the retired fonts', () => {
    expect(DISPLAY_STACK.startsWith("'Inter Tight Variable'")).toBe(true);
    expect(UI_STACK.startsWith("'Inter Variable'")).toBe(true);
    for (const stack of [DISPLAY_STACK, UI_STACK]) {
      expect(stack).toContain('system-ui');
      expect(stack).not.toMatch(/Rajdhani|Orbitron/);
    }
    expect(fontString(12, 600, 'display')).toBe(`600 12px ${DISPLAY_STACK}`);
    expect(fontString(9.54, 500)).toBe(`500 9.5px ${UI_STACK}`);
  });

  it('rasterises a sprite in the style family, without shadow blur (no glow)', () => {
    const { create, canvases } = recordingFactory();
    const cache = new TextCache(create);
    const sprite = cache.get('k', 'RAVEN', makeStyle({ size: 12, family: 'display', letterSpacing: 1.2 }));
    expect(sprite.w).toBeGreaterThan(0);
    const ctx = (sprite.canvas as unknown as MockCanvas).getContext('2d') as MockContext2D;
    expect([...ctx.fonts].every((f) => f.includes("'Inter Tight Variable'"))).toBe(true);
    expect(ctx.fonts.size).toBe(1);
    expect(ctx.shadowBlur).toBe(0);
    // Cached: the same key returns the same sprite without rasterising again.
    const n = canvases.length;
    expect(cache.get('k', 'RAVEN', makeStyle({ size: 12 }))).toBe(sprite);
    expect(canvases.length).toBe(n);
  });

  it('defaults to the UI family, a light weight and a thin underlay stroke', () => {
    const st = makeStyle({ size: 10 });
    expect(st.family).toBe('ui');
    expect(st.weight).toBeLessThanOrEqual(600);
    expect(st.strokeWidth).toBeLessThanOrEqual(2);
  });
});
