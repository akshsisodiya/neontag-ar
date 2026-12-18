import { describe, expect, it } from 'vitest';
import { ROOM_CODE_LENGTH } from '../shared/constants';
import { isValidRoomCode } from '../shared/rules';
import { newPlayerId, newRoomCode, newToken, safeEqual } from './ids';
import { renderTerminalQr } from './qr';

describe('ids', () => {
  it('player ids: 12 url-safe characters, unique', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newPlayerId()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{12}$/);
  });

  it('tokens: >= 128 bits of url-safe randomness', () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(t.length * 6).toBeGreaterThanOrEqual(128);
    expect(newToken()).not.toBe(t);
  });

  it('room codes use the alphabet and cover it roughly uniformly', () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 4000; i++) {
      const code = newRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(isValidRoomCode(code)).toBe(true);
      for (const ch of code) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    // 16000 characters over 32 symbols: ~500 each.
    expect(counts.size).toBe(32);
    for (const n of counts.values()) expect(n).toBeGreaterThan(350);
  });

  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('renderTerminalQr', () => {
  it('renders two module rows per line with a quiet zone, deterministic', () => {
    const out = renderTerminalQr('https://192.168.1.23:8787');
    const lines = out.split('\n');
    // Version 2 (25 modules) + 2*2 quiet zone = 29 rows -> 15 lines of 29 cells.
    const cells = (lines[0]!.match(/\u2580/g) ?? []).length;
    expect(cells).toBe(29);
    expect(lines).toHaveLength(Math.ceil(cells / 2));
    expect(lines.every((l) => l.endsWith('\x1b[0m'))).toBe(true);
    // The quiet zone row is all white-on-white.
    expect(lines[0]).not.toContain('\x1b[30m');
    expect(renderTerminalQr('https://192.168.1.23:8787')).toBe(out);
    expect(renderTerminalQr('https://10.0.0.2:8789')).not.toBe(out);
  });
});
