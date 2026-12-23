import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RELAUNCH_MAX_AGE_MS, RELAUNCH_STORAGE_KEY, WebSlotLock, readRelaunch, removeRelaunch, writeRelaunch, type KeyValueStorage } from './roomSession';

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
      if (opts.ifAvailable && queue.length > 0) {
        resolve(cb(null));
        return;
      }
      queue.push(run);
      opts.signal?.addEventListener('abort', () => {
        if (granted) return;
        queue.splice(queue.indexOf(run), 1);
        reject(new DOMException('aborted', 'AbortError'));
      });
      if (queue.length === 1) queueMicrotask(() => queue[0] === run && run());
    })) as LockManager['request'];
}

describe('relaunch copy', () => {
  it('is used until the server must have given the slot away and deleted afterwards', () => {
    const st = memory();
    writeRelaunch(st, S, 100_000);
    expect(readRelaunch(st, 100_000 + RELAUNCH_MAX_AGE_MS - 1)).toEqual(S);
    expect(st.data.has(RELAUNCH_STORAGE_KEY)).toBe(true);
    expect(readRelaunch(st, 100_000 + RELAUNCH_MAX_AGE_MS)).toBeNull();
    expect(st.data.has(RELAUNCH_STORAGE_KEY)).toBe(false);
  });

  it('is deleted when malformed, without a time, or from far in the future', () => {
    for (const raw of ['nope', '1', JSON.stringify(S), JSON.stringify({ ...S, code: '!', lastConnectedAt: 5 }), JSON.stringify({ ...S, lastConnectedAt: 10 * RELAUNCH_MAX_AGE_MS })]) {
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

  it('a page that stalls past the wait still gets a free slot', async () => {
    const locks = new FakeLocks();
    const real = locks.request;
    // The grant is only delivered after the timer, as when the main thread was blocked.
    const late = ((name: string, opts: LockOptions, cb: LockGrantedCallback<unknown>) =>
      opts.signal
        ? new Promise((_, reject) => opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
        : real(name, opts, cb as never)) as LockManager['request'];
    const claim = new WebSlotLock({ request: late }).claim(S, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await claim).toBe('held');
    const other = new WebSlotLock(locks).claim(S, 1000); // and really holds it
    await vi.advanceTimersByTimeAsync(1000);
    expect(await other).toBe('busy');
  });

  it('a claim that is given up while waiting ends as busy and leaves the slot free', async () => {
    const locks = new FakeLocks();
    const a = new WebSlotLock(locks);
    const early = a.claim(S, 1000);
    a.release();
    expect(await early).toBe('busy');
    expect(await new WebSlotLock(locks).claim(S, 1000)).toBe('held');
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
