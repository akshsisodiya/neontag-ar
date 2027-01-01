import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScreenLock } from './wakeLock';

const page = { hidden: false };
let locks: { off: () => void; release: ReturnType<typeof vi.fn> }[] = [];
const request = vi.fn(async () => {
  const lock = { off: (): void => undefined, release: vi.fn(async () => undefined), addEventListener: (_: string, cb: () => void) => (lock.off = cb) };
  locks.push(lock);
  return lock;
});
const settle = (): Promise<void> => new Promise((done) => setTimeout(done));

beforeEach(() => {
  locks = [];
  page.hidden = false;
  request.mockClear();
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { wakeLock: { request } });
});
afterEach(() => vi.unstubAllGlobals());

it('one lock at a time, a new one after the page was hidden, none after release()', async () => {
  const screen = new ScreenLock();
  screen.request();
  screen.request();
  await settle();
  expect(request).toHaveBeenCalledTimes(1);
  // The browser took it away with the page.
  locks[0].off();
  page.hidden = true;
  screen.request();
  expect(request).toHaveBeenCalledTimes(1);
  page.hidden = false;
  screen.request();
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  screen.release();
  expect(locks[1].release).toHaveBeenCalledTimes(1);
  // Left before the browser answered.
  screen.request();
  screen.release();
  await settle();
  expect(locks[2].release).toHaveBeenCalledTimes(1);
});

it('a browser without it, or one that refuses, is no fault', async () => {
  request.mockRejectedValueOnce(new Error('battery saver'));
  const screen = new ScreenLock();
  screen.request();
  await settle();
  screen.request();
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  vi.stubGlobal('navigator', {});
  expect(() => new ScreenLock().request()).not.toThrow();
});
