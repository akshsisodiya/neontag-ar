import { describe, expect, it } from 'vitest';
import { FONT_LOADS, loadFonts, type FontLoader } from './fonts';

describe('font loads', () => {
  it('name the bundled variable families (no retired display fonts)', () => {
    expect(FONT_LOADS.some((f) => f.includes("'Inter Variable'"))).toBe(true);
    expect(FONT_LOADS.some((f) => f.includes("'Inter Tight Variable'"))).toBe(true);
    for (const f of FONT_LOADS) expect(f).not.toMatch(/Rajdhani|Orbitron/);
  });
});

describe('loadFonts', () => {
  const never = (): void => undefined;

  it('loads both faces and resolves true', async () => {
    const asked: string[] = [];
    const fonts: FontLoader = { load: (f) => (asked.push(f), Promise.resolve([])) };
    await expect(loadFonts(fonts, 1000, never)).resolves.toBe(true);
    expect(asked).toEqual([...FONT_LOADS]);
  });

  it('resolves false (never rejects) when a face fails, there is no font API, or it times out', async () => {
    await expect(loadFonts({ load: () => Promise.reject(new Error('network')) }, 1000, never)).resolves.toBe(false);
    await expect(loadFonts(null)).resolves.toBe(false);
    let fire: (() => void) | null = null;
    const slow = loadFonts({ load: () => new Promise(() => undefined) }, 1000, (cb) => (fire = cb));
    expect(fire).not.toBeNull();
    fire!();
    await expect(slow).resolves.toBe(false);
  });
});
