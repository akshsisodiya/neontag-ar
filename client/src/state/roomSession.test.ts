import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_GRACE_MS } from '../../../shared/constants';
import { RELAUNCH_STORAGE_KEY, WebSlotLock, readRelaunch, removeRelaunch, writeRelaunch, type KeyValueStorage } from './roomSession';

const S = { code: 'ABCD', playerId: 'p1', token: 'tok' };
const OTHER = { code: 'EFGH', playerId: 'p9', token: 'tok9' };

function memory(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

/** Exclusive Web Locks as the browser grants them: first come, first served; an abort leaves the queue. */
class FakeLocks {
  private readonly tails = new Map<string, Array<() => void>>();
  request = ((name: string, opts: LockOptions, cb: (l: Lock | null) => Promise<unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const queue = this.tails.get(name) ?? [];
      this.tails.set(name, queue);
      let granted = false;
      const run = (): void => {
        granted = true;
        void Promise.resolve(cb({ name, mode: 'exclusive' })).then((v) => {
          queue.shift();
          resolve(v);
          queue[0]?.();
        });
      };
      queue.push(run);
      opts.signal?.addEventListener('abort', () => {
        if (granted) return;
        queue.splice(queue.indexOf(run), 1);
        reject(new DOMException('aborted', 'AbortError'));
      });
      if (queue.length === 1) queueMicrotask(run);
    })) as LockManager['request'];
}

describe('relaunch copy', () => {
  it('is used while younger than the grace period and deleted afterwards', () => {
    const st = memory();
    writeRelaunch(st, S, 100_000);
    expect(readRelaunch(st, 100_000 + RECONNECT_GRACE_MS - 1)).toEqual(S);
    expect(st.data.has(RELAUNCH_STORAGE_KEY)).toBe(true);
    expect(readRelaunch(st, 100_000 + RECONNECT_GRACE_MS)).toBeNull();
    expect(st.data.has(RELAUNCH_STORAGE_KEY)).toBe(false);
  });

  it('is deleted when malformed, without a time, or from far in the future', () => {
    for (const raw of ['nope', '1', JSON.stringify(S), JSON.stringify({ ...S, code: '!', lastConnectedAt: 5 }), JSON.stringify({ ...S, lastConnectedAt: 10 * RECONNECT_GRACE_MS })]) {
      const st = memory();
      st.setItem(RELAUNCH_STORAGE_KEY, raw);
      expect(readRelaunch(st, 5)).toBeNull();
      expect(st.data.size).toBe(0);
    }
  });

  it('is only removed by the window whose slot it is', () => {
    const st = memory();
    writeRelaunch(st, OTHER, 1);
    removeRelaunch(st, S);
    expect(st.data.size).toBe(1);
    removeRelaunch(st, OTHER);
    expect(st.data.size).toBe(0);
  });
});

describe('WebSlotLock', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('one window holds a slot; another one gets it only after the release', async () => {
    const locks = new FakeLocks();
    const a = new WebSlotLock(locks);
    const b = new WebSlotLock(locks);
    expect(await a.claim(S, 1000)).toBe('held');
    expect(await a.claim(S, 1000)).toBe('held'); // again: no second request that would wait for itself
    const denied = b.claim(S, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await denied).toBe('busy');
    const waiting = b.claim(S, 1000); // a closing window: released while waiting
    await vi.advanceTimersByTimeAsync(300);
    a.release();
    expect(await waiting).toBe('held');
    await vi.advanceTimersByTimeAsync(5000);
    const late = a.claim(S, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await late).toBe('busy');
  });

  it('another slot does not collide, and claiming it gives up the first', async () => {
    const locks = new FakeLocks();
    const a = new WebSlotLock(locks);
    const b = new WebSlotLock(locks);
    expect(await a.claim(S, 1000)).toBe('held');
    expect(await b.claim(OTHER, 1000)).toBe('held');
    b.release();
    expect(await a.claim(OTHER, 1000)).toBe('held');
    expect(await b.claim(S, 1000)).toBe('held');
  });

  it('a lock manager that fails is reported as unsupported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rejecting = new WebSlotLock({ request: (() => Promise.reject(new Error('no'))) as LockManager['request'] });
    expect(await rejecting.claim(S, 1000)).toBe('unsupported');
    const throwing = new WebSlotLock({
      request: (() => {
        throw new Error('no');
      }) as LockManager['request'],
    });
    expect(await throwing.claim(S, 1000)).toBe('unsupported');
    warn.mockRestore();
  });
});
