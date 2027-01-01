import { expect, it } from 'vitest';
import { Steady } from './steady';

it('a word is changed only when it stays for a moment, or at once when told', () => {
  const s = new Steady('a', 300);
  expect(s.offer('b', 1000)).toBe('a');
  expect(s.offer('a', 1100)).toBe('a');
  expect(s.offer('b', 1200)).toBe('a');
  expect(s.offer('b', 1500)).toBe('b');
  expect(s.offer('c', 1550, true)).toBe('c');
});
