import { expect, it } from 'vitest';
import { encodeOutfit } from '../../ar/outfit';
import { wear } from '../../ar/test-helpers';
import { swatchBackground } from './swatch';

it('the colour field: one colour for an old scan, top and legs for a new one', () => {
  expect(swatchBackground('#a63d30', null)).toBe('#a63d30');
  expect(swatchBackground('#a63d30', 'nonsense')).toBe('#a63d30');
  expect(swatchBackground(null, undefined)).toBe('none');
  expect(swatchBackground('red;x', null)).toBe('none');
  const both = swatchBackground('#a63d30', encodeOutfit(wear({ top: [190, 30, 40], legs: [70, 90, 130] }).outfit!));
  expect(both).toMatch(/^linear-gradient\(90deg, #[0-9a-f]{6} 0% .*100%\) 0 0 \/ 100% 58% no-repeat, linear-gradient\(.* 0 100% \/ 100% 42% no-repeat, #a63d30$/);
});
