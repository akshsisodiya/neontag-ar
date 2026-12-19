import { describe, expect, it } from 'vitest';
import { AssetPrefetcher, combineProgress, formatMegabytes, formatSize, type PrefetchDeps, type PrefetchSnapshot } from './assetPrefetch';
import type { PrefetchAsset } from './visionAssets';

const ASSETS: PrefetchAsset[] = [
  { url: '/mediapipe/wasm/a.js', bytes: 10, label: 'loader' },
  { url: '/mediapipe/wasm/a.wasm', bytes: 100, label: 'runtime' },
  { url: '/models/m.task', bytes: 50, label: 'model' },
];

/** A fake network + service-worker cache: fetched files are "stored" when their body has been read. */
class FakeNet {
  cached = new Set<string>();
  fetched: string[] = [];
  /** Remaining failures per URL. */
  failures = new Map<string, number>();
  /** Files the "service worker" refuses to store (quota). */
  unstorable = new Set<string>();
  sizes = new Map<string, number>([
    ['/mediapipe/wasm/a.js', 10],
    ['/mediapipe/wasm/a.wasm', 100],
    ['/models/m.task', 50],
    ['/models/f.task', 80],
  ]);
  clock = 0;
  sleeps: number[] = [];
  /** Blocks every fetch until resolved (to observe the running state). */
  gate: Promise<void> | null = null;

  deps(): PrefetchDeps {
    return {
      fetch: async (url) => {
        if (this.gate) await this.gate;
        this.fetched.push(url);
        const fails = this.failures.get(url) ?? 0;
        if (fails > 0) {
          this.failures.set(url, fails - 1);
          throw new TypeError('Failed to fetch');
        }
        const size = this.sizes.get(url);
        if (size === undefined) return new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
        const body = new ReadableStream<Uint8Array>({
          start: (c) => {
            c.enqueue(new Uint8Array(Math.ceil(size / 2)));
            c.enqueue(new Uint8Array(Math.floor(size / 2)));
            c.close();
            if (!this.unstorable.has(url)) this.cached.add(url);
          },
        });
        return new Response(body, { status: 200, headers: { 'content-length': String(size) } });
      },
      isCached: async (url) => this.cached.has(url),
      sleep: async (ms) => {
        this.sleeps.push(ms);
        this.clock += ms;
      },
      now: () => this.clock,
    };
  }
}

function settle(p: AssetPrefetcher): Promise<PrefetchSnapshot> {
  return new Promise((resolve) => {
    const check = (s: PrefetchSnapshot): void => {
      if (s.state === 'ready' || s.state === 'error') {
        off();
        resolve(s);
      }
    };
    const off = p.onChange(check);
  });
}

describe('combineProgress / formatMegabytes', () => {
  it('counts finished files in full and caps partial ones', () => {
    expect(combineProgress([{ loaded: 0, total: 10, done: true }, { loaded: 5, total: 10, done: false }])).toEqual({ loaded: 15, total: 20, fraction: 0.75 });
    expect(combineProgress([]).fraction).toBe(1);
    // More bytes than expected grow the total.
    expect(combineProgress([{ loaded: 30, total: 10, done: false }])).toEqual({ loaded: 30, total: 30, fraction: 1 });
  });

  it('formats megabytes', () => {
    expect(formatMegabytes(8_900_000, 21_000_000)).toBe('8.9 / 21 MB');
    expect(formatMegabytes(0, 5_800_000)).toBe('0.0 / 5.8 MB');
    expect(formatSize(20_937_000)).toBe('21 MB');
  });
});

describe('AssetPrefetcher', () => {
  it('downloads every missing file once, reports progress and ends ready', async () => {
    const net = new FakeNet();
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    const fractions: number[] = [];
    p.onChange((s) => fractions.push(s.fraction));
    const done = settle(p);
    p.start();
    const s = await done;
    expect(s.state).toBe('ready');
    expect(s.fraction).toBe(1);
    expect(s.loaded).toBe(160);
    expect(net.fetched).toEqual(ASSETS.map((a) => a.url));
    // Monotonic progress.
    for (let i = 1; i < fractions.length; i++) expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
  });

  it('skips files that are already cached (second start, or after an eviction only the missing ones)', async () => {
    const net = new FakeNet();
    net.cached.add('/mediapipe/wasm/a.wasm');
    net.cached.add('/mediapipe/wasm/a.js');
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    const done = settle(p);
    p.start();
    expect((await done).state).toBe('ready');
    expect(net.fetched).toEqual(['/models/m.task']);
  });

  it('retries after failures (server asleep / offline) and succeeds', async () => {
    const net = new FakeNet();
    net.failures.set('/mediapipe/wasm/a.wasm', 2);
    const p = new AssetPrefetcher(net.deps(), { retryDelaysMs: [1000, 2000, 3000] });
    p.setAssets(ASSETS);
    const states: string[] = [];
    p.onChange((s) => states.push(s.state));
    const done = settle(p);
    p.start();
    expect((await done).state).toBe('ready');
    expect(net.sleeps).toEqual([1000, 2000]);
    expect(states).toContain('retrying');
    // The loader was fetched once only: finished files are kept across attempts.
    expect(net.fetched.filter((u) => u.endsWith('a.js'))).toHaveLength(1);
  });

  it('ends in error after the last retry; retry() starts over', async () => {
    const net = new FakeNet();
    net.failures.set('/models/m.task', 3);
    const p = new AssetPrefetcher(net.deps(), { retryDelaysMs: [1, 1] });
    p.setAssets(ASSETS);
    let done = settle(p);
    p.start();
    const s = await done;
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/model/);
    expect(s.fraction).toBeLessThan(1);
    done = settle(p);
    p.retry();
    expect((await done).state).toBe('ready');
  });

  it('rejects an HTML page (file missing on the server)', async () => {
    const net = new FakeNet();
    const p = new AssetPrefetcher(net.deps(), { retryDelaysMs: [] });
    p.setAssets([{ url: '/models/nope.task', bytes: 5, label: 'model' }]);
    const done = settle(p);
    p.start();
    const s = await done;
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/missing/);
  });

  it('fails when the service worker could not store the file (storage full), without re-downloading', async () => {
    const net = new FakeNet();
    net.unstorable.add('/models/m.task');
    const p = new AssetPrefetcher(net.deps(), { retryDelaysMs: [1, 1, 1], storeTimeoutMs: 1000, storePollMs: 100 });
    p.setAssets(ASSETS);
    const done = settle(p);
    p.start();
    const s = await done;
    expect(s.state).toBe('error');
    expect(s.errorKind).toBe('storage');
    expect(s.error).toMatch(/storage/);
    // No automatic retries: each one would download the file again.
    expect(net.fetched.filter((u) => u === '/models/m.task')).toHaveLength(1);
  });

  it('network failures report errorKind network', async () => {
    const net = new FakeNet();
    net.failures.set('/models/m.task', 5);
    const p = new AssetPrefetcher(net.deps(), { retryDelaysMs: [] });
    p.setAssets(ASSETS);
    const done = settle(p);
    p.start();
    const s = await done;
    expect(s.errorKind).toBe('network');
  });

  it('aborts a stalled transfer (no bytes for stallTimeoutMs) and retries it; whenSettled resolves meanwhile', async () => {
    const net = new FakeNet();
    let hangs = 1;
    const base = net.deps();
    const deps: PrefetchDeps = {
      ...base,
      // The first request of the WASM never answers (until aborted), like a dropped mobile connection.
      fetch: (url, init) => {
        if (url.endsWith('a.wasm') && hangs > 0) {
          hangs--;
          return new Promise<Response>((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
        }
        return base.fetch(url, init);
      },
    };
    const p = new AssetPrefetcher(deps, { retryDelaysMs: [1], stallTimeoutMs: 30 });
    p.setAssets(ASSETS);
    const states: string[] = [];
    p.onChange((s) => states.push(s.state));
    const done = settle(p);
    p.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(p.busy).toBe(true);
    // A game waiting for the prefetch is released by the stall (state 'retrying'), not stuck forever.
    const settled = await p.whenSettled();
    expect(['retrying', 'ready']).toContain(settled.state);
    expect((await done).state).toBe('ready');
    expect(states).toContain('retrying');
    expect(p.snapshot.errorKind).toBeNull();
  });

  it('a stalled body (headers, then nothing) is aborted too', async () => {
    const net = new FakeNet();
    let hangs = 1;
    const base = net.deps();
    const deps: PrefetchDeps = {
      ...base,
      fetch: async (url, init) => {
        if (url.endsWith('m.task') && hangs > 0) {
          hangs--;
          const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new Uint8Array(5)) });
          return new Response(body, { status: 200 });
        }
        return base.fetch(url, init);
      },
    };
    const p = new AssetPrefetcher(deps, { retryDelaysMs: [1], stallTimeoutMs: 30 });
    p.setAssets(ASSETS);
    const done = settle(p);
    p.start();
    expect((await done).state).toBe('ready');
  });

  it('retry() aborts a transfer that has received nothing for a while and starts it again at once', async () => {
    const net = new FakeNet();
    let hangs = 1;
    const base = net.deps();
    const deps: PrefetchDeps = {
      ...base,
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
      fetch: (url, init) => {
        if (url.endsWith('a.js') && hangs > 0) {
          hangs--;
          return new Promise<Response>((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
        }
        return base.fetch(url, init);
      },
    };
    let fakeNow = 0;
    deps.now = () => fakeNow;
    const p = new AssetPrefetcher(deps, { retryDelaysMs: [], stallTimeoutMs: 60_000 });
    p.setAssets(ASSETS);
    const done = settle(p);
    p.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(p.snapshot.state).toBe('downloading');
    fakeNow = 10_000;
    p.retry();
    // No retry delays configured: without the immediate restart this would end in 'error'.
    expect((await done).state).toBe('ready');
  });

  it('recheck() turns a paused prefetch ready when a game cached everything meanwhile', async () => {
    const net = new FakeNet();
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    p.setPaused('ios-tab');
    await p.recheck();
    expect(p.snapshot.state).toBe('paused');
    for (const a of ASSETS) net.cached.add(a.url);
    await p.recheck();
    expect(p.snapshot.state).toBe('ready');
    expect(p.snapshot.fraction).toBe(1);
    expect(net.fetched).toEqual([]);
  });

  it('downloads a newly selected model after the set changed', async () => {
    const net = new FakeNet();
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    let done = settle(p);
    p.start();
    await done;
    done = settle(p);
    p.setAssets([...ASSETS.slice(0, 2), { url: '/models/f.task', bytes: 80, label: 'model' }]);
    expect((await done).state).toBe('ready');
    expect(net.fetched.slice(3)).toEqual(['/models/f.task']);
  });

  it('whenSettled waits for a running download and reports its progress; resolves at once when idle', async () => {
    const net = new FakeNet();
    let open!: () => void;
    net.gate = new Promise((r) => (open = r));
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    expect((await p.whenSettled()).state).toBe('idle');
    p.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(p.busy).toBe(true);
    const seen: number[] = [];
    const settled = p.whenSettled((f) => seen.push(f));
    open();
    const s = await settled;
    expect(s.state).toBe('ready');
    expect(seen.length).toBeGreaterThan(0);
  });

  it('waits for a hold (a game loading the same files), then takes what it cached instead of fetching', async () => {
    const net = new FakeNet();
    const p = new AssetPrefetcher(net.deps());
    p.setAssets(ASSETS);
    let release!: () => void;
    p.hold(new Promise<void>((r) => (release = r)));
    const done = settle(p);
    p.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(net.fetched).toEqual([]);
    for (const a of ASSETS) net.cached.add(a.url);
    release();
    expect((await done).state).toBe('ready');
    expect(net.fetched).toEqual([]);
  });

  it('paused / unsupported until started', () => {
    const p = new AssetPrefetcher(new FakeNet().deps());
    p.setAssets(ASSETS);
    p.setPaused('ios-tab');
    expect(p.snapshot.state).toBe('paused');
    expect(p.snapshot.pauseReason).toBe('ios-tab');
    const q = new AssetPrefetcher(new FakeNet().deps());
    q.setUnsupported();
    expect(q.snapshot.state).toBe('unsupported');
  });
});
