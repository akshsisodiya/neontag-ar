import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PROFILE_SAVE_DELAY_MS, type HttpAnswer } from './AccountStore';
import { createWebAccount } from './webAccount';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('tells the screens after the account\'s name is in the settings, and sends only real changes of the player', async () => {
  const settings = { name: 'Guest', look: null as number | null };
  const calls: string[] = [];
  const account = createWebAccount({
    async request(method, path, body): Promise<HttpAnswer> {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      if (path === '/api/auth/options') return { status: 200, body: { v: 1, status: 'ready', providers: ['apple'] } };
      return { status: 200, body: { account: { provider: 'apple', name: 'Ana', look: 3 } } };
    },
    storage: null,
    settings: () => settings,
    adopt: (p) => void Object.assign(settings, p),
  });
  const seen: string[] = [];
  const off = account.onChange(() => seen.push(settings.name));
  await account.store.refresh();
  expect(seen.at(-1)).toBe('Ana');
  expect(settings.look).toBe(3);

  calls.length = 0;
  account.settingsSaved({ name: 'Ana', look: 3 }, { name: 'Ana', look: 3 });
  await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DELAY_MS);
  expect(calls).toEqual([]);
  settings.look = 5;
  account.settingsSaved({ name: 'Ana', look: 3 }, settings);
  await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DELAY_MS);
  expect(calls).toEqual(['PATCH /api/account {"look":5}']);

  off();
  const before = seen.length;
  await account.store.refresh();
  expect(seen.length).toBe(before);
});
