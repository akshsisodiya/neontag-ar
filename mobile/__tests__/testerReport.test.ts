import { phoneModel, shorten } from '../src/app/testerReport';

it('a report that is too long for the Share sheet keeps whole lines from the start and the end', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`);
  const text = lines.join('\n');
  const short = shorten(text, 400);
  const parts = short.split('\n');
  expect(short.length).toBeLessThan(440);
  expect([parts[0], parts[parts.length - 1]]).toEqual(['line 0', 'line 999']);
  expect(parts.filter((l) => !lines.includes(l))).toEqual([expect.stringMatching(/^\[left out: \d+ letters\]$/)]);
  expect(shorten(text, text.length)).toBe(text);
});

it('names the model that the native side of the iPhone app gives', () => {
  expect(phoneModel('iPhone14,5')).toMatch(/^iPhone14,5, iOS /);
  expect(phoneModel(null)).toMatch(/^iPhone, iOS /);
});
