import { describe, expect, it } from 'vitest';
import { hitAmountText } from './hudView';

describe('hitAmountText', () => {
  it('shows damage, what a bonus shield took, or both', () => {
    expect(hitAmountText(20, 0)).toBe('−20');
    expect(hitAmountText(0, 20)).toBe('◇20');
    expect(hitAmountText(12.4, 19.6)).toBe('−12 ◇20');
    expect(hitAmountText(0, 0)).toBe('−0');
  });
});
