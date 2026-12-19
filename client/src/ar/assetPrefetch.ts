// First-load download of the AR files (SPEC §7.5, ADR-0027).
//
// The page fetches every file the vision pipeline will load (visionAssets.ts: WASM runtime + the selected pose model)
// through the service worker, whose cache-first route for /models/ and /mediapipe/ stores them in
// `neontag-models-<MODEL_VERSION>`. The page reads the bodies itself, so it can show byte progress on Home, then
// checks that the worker really stored each file. Files already in the cache are skipped, so a run after an eviction
// or after an update that changed MODEL_VERSION only fetches what is missing.
//
// Pure of DOM / service-worker globals: main.ts supplies `fetch` and a cache lookup, which keeps this unit-testable.

import type { PrefetchAsset } from './visionAssets';

export type PrefetchState =
  /** Nothing to do yet (no asset list, or start() not called). */
  | 'idle'
  /** No service worker controls the page (dev server, first load before activation, unsupported browser). */
  | 'unsupported'
  /** Waits for the player to tap Download (`pauseReason` says why). */
  | 'paused'
  /** Looking up which files are already cached. */
  | 'checking'
  | 'downloading'
  /** A download failed; a retry is scheduled (`retryAt`). */
  | 'retrying'
  /** Every retry failed (or storage is full); waits for retry() (Home shows a Retry button), the browser coming back
   *  online, the app returning to the foreground or main.ts's slow retry. */
  | 'error'
  | 'ready';

/**
 * Why the download waits for a tap:
 * - 'save-data': the browser's data saver is on;
 * - 'ios-tab': an iPhone / iPad browser tab. A Home Screen app on iOS gets its own storage, separate from Safari's,
 *   so data downloaded in the tab would be downloaded again by the installed app (ADR-0027).
 */
export type PauseReason = 'save-data' | 'ios-tab';

/** 'storage': the files downloaded but could not be saved (quota / storage pressure); not retried automatically. */
export type PrefetchErrorKind = 'network' | 'storage';

export interface PrefetchSnapshot {
  state: PrefetchState;
  /** Bytes received (files already cached count as complete). */
  loaded: number;
  /** Expected bytes of the whole set. */
  total: number;
  /** loaded / total, 0..1. */
  fraction: number;
  /** Last failure, for the UI. */
  error: string | null;
  /** Kind of the last failure (null without one). */
  errorKind: PrefetchErrorKind | null;
  /** In state 'paused': why. */
  pauseReason: PauseReason | null;
  /** When the next automatic retry starts (deps.now() clock), in state 'retrying'. */
  retryAt: number | null;
}

export interface PrefetchDeps {
  fetch(url: string, init: { signal: AbortSignal; credentials: 'same-origin' }): Promise<Response>;
  /** True when the file is in the service worker's cache. */
  isCached(url: string): Promise<boolean>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
  /** One-shot timer (stall detection); returns its cancel function. Defaults to the global setTimeout. */
  setTimer?(cb: () => void, ms: number): () => void;
}

export interface PrefetchOptions {
  /** Delays before the automatic retries (ms); then state 'error'. */
  retryDelaysMs?: readonly number[];
  /** How long to wait for the service worker to finish storing a downloaded file. */
  storeTimeoutMs?: number;
  storePollMs?: number;
  /** A file request that receives nothing (no headers, no bytes) this long is aborted and retried. */
  stallTimeoutMs?: number;
}

const DEFAULT_RETRY_DELAYS_MS = [3_000, 10_000, 30_000];
const DEFAULT_STORE_TIMEOUT_MS = 15_000;
const DEFAULT_STORE_POLL_MS = 200;
/** Matches VisionPipeline's init stall timeout order of magnitude: a mobile connection can pause for a while. */
export const DEFAULT_STALL_TIMEOUT_MS = 30_000;
/** retry() aborts a running download that received nothing for this long (the player asked to try again). */
const RETRY_ABORTS_AFTER_MS = 5_000;

/** Thrown for failures worth retrying (network, server asleep, HTTP errors, stalled transfers). */
export class PrefetchError extends Error {}

/** The service worker could not store a downloaded file (quota, storage pressure): retrying would download again. */
export class PrefetchStorageError extends PrefetchError {}

interface FileProgress {
  loaded: number;
  total: number;
  done: boolean;
}

/** Download progress of a set of files: bytes received and expected, and their ratio (0..1, 1 when empty). */
export function combineProgress(files: readonly FileProgress[]): { loaded: number; total: number; fraction: number } {
  let loaded = 0;
  let total = 0;
  for (const f of files) {
    const t = Math.max(f.total, f.loaded);
    total += t;
    loaded += f.done ? t : Math.min(f.loaded, t);
  }
  return { loaded, total, fraction: total > 0 ? Math.min(1, loaded / total) : 1 };
}

/** "8.9 MB" style size (MB = 10^6 bytes, one decimal below 10). */
export function formatSize(bytes: number): string {
  const v = bytes / 1_000_000;
  return `${v < 10 ? v.toFixed(1) : String(Math.round(v))} MB`;
}

/** "8.9 / 21 MB" style progress label. */
export function formatMegabytes(loaded: number, total: number): string {
  return `${formatSize(loaded).replace(' MB', '')} / ${formatSize(total)}`;
}

export class AssetPrefetcher {
  private assets: PrefetchAsset[] = [];
  private files = new Map<string, FileProgress>();
  private state: PrefetchState = 'idle';
  private error: string | null = null;
  private errorKind: PrefetchErrorKind | null = null;
  private pauseReason: PauseReason | null = null;
  private retryAt: number | null = null;
  /** Aborts the file request in flight (stall timeout, or retry() on a stalled transfer). */
  private fileAbort: AbortController | null = null;
  /** deps.now() of the last byte / response of the file in flight. */
  private lastProgressAt = 0;
  /** retry() aborted the file in flight: try again at once, without counting an attempt. */
  private retryNow = false;
  private running = false;
  /** The asset list changed during a run: run again afterwards. */
  private dirty = false;
  private started = false;
  private abort = new AbortController();
  /** Wakes a scheduled retry early (retry() / online). */
  private wake: AbortController | null = null;
  private readonly holds = new Set<Promise<unknown>>();
  private readonly listeners = new Set<(s: PrefetchSnapshot) => void>();
  private readonly retryDelaysMs: readonly number[];
  private readonly storeTimeoutMs: number;
  private readonly storePollMs: number;
  private readonly stallTimeoutMs: number;

  constructor(
    private readonly deps: PrefetchDeps,
    opts: PrefetchOptions = {},
  ) {
    this.retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.storeTimeoutMs = opts.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
    this.storePollMs = opts.storePollMs ?? DEFAULT_STORE_POLL_MS;
    this.stallTimeoutMs = opts.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  }

  get snapshot(): PrefetchSnapshot {
    const p = combineProgress(this.assets.map((a) => this.fileFor(a)));
    return {
      state: this.state,
      loaded: p.loaded,
      total: p.total,
      fraction: p.fraction,
      error: this.error,
      errorKind: this.errorKind,
      pauseReason: this.state === 'paused' ? this.pauseReason : null,
      retryAt: this.retryAt,
    };
  }

  /** A download is in progress (or about to continue after a check). */
  get busy(): boolean {
    return this.state === 'checking' || this.state === 'downloading';
  }

  /** Replaces the wanted files (e.g. after the model setting changed). Re-runs when already started. */
  setAssets(assets: readonly PrefetchAsset[]): void {
    this.assets = [...assets];
    for (const a of this.assets) if (!this.files.has(a.url)) this.files.set(a.url, { loaded: 0, total: a.bytes, done: false });
    if (!this.started) {
      this.emit();
      return;
    }
    if (this.running) this.dirty = true;
    else void this.run();
  }

  /** Marks the prefetch as impossible here (no service worker); start() may still be called later. */
  setUnsupported(): void {
    if (this.running || this.started) return;
    this.set('unsupported');
  }

  /** Waits for the player (data saver, or an iOS browser tab). */
  setPaused(reason: PauseReason): void {
    if (this.running || this.started) return;
    this.pauseReason = reason;
    this.set('paused');
  }

  /**
   * Without downloading: when every file is cached already (an earlier session, or a game loaded them while the
   * prefetch was paused / never started), shows 'ready'. Otherwise the state stays as it is.
   */
  async recheck(): Promise<void> {
    if (this.running || this.assets.length === 0) return;
    if (this.state === 'ready' || this.state === 'checking' || this.state === 'downloading') return;
    const assets = this.assets;
    for (const a of assets) if (!(await this.deps.isCached(a.url))) return;
    if (this.running || assets !== this.assets) return;
    for (const a of assets) this.markDone(this.fileFor(a));
    this.set('ready', null);
  }

  /** Starts (or resumes) the download. Idempotent. */
  start(): void {
    this.started = true;
    if (this.running) return;
    void this.run();
  }

  /** Retries now: after an error, during a scheduled retry, when paused, or while a transfer is stalled. */
  retry(): void {
    this.started = true;
    if (this.state === 'retrying') {
      this.wake?.abort();
      return;
    }
    if (this.running) {
      // A transfer that received nothing for a few seconds: abort it and start that file again right away.
      if (this.state === 'downloading' && this.fileAbort && this.deps.now() - this.lastProgressAt >= RETRY_ABORTS_AFTER_MS) {
        this.retryNow = true;
        this.fileAbort.abort();
      }
      return;
    }
    void this.run();
  }

  /** The prefetch waits for `p` before it starts its next file (a game loading the same files meanwhile). */
  hold(p: Promise<unknown>): void {
    const settled = p.then(
      () => undefined,
      () => undefined,
    );
    this.holds.add(settled);
    void settled.then(() => this.holds.delete(settled));
  }

  /**
   * Resolves once no download is running (ready, failed, waiting for a retry, paused or never started); while one
   * runs, reports its fraction. A game starting mid-download waits here instead of downloading the same files again.
   */
  whenSettled(onFraction?: (fraction: number) => void): Promise<PrefetchSnapshot> {
    if (!this.busy) return Promise.resolve(this.snapshot);
    return new Promise((resolve) => {
      const off = this.onChange((s) => {
        if (s.state === 'checking' || s.state === 'downloading') {
          onFraction?.(s.fraction);
          return;
        }
        off();
        resolve(s);
      });
      onFraction?.(this.snapshot.fraction);
    });
  }

  onChange(cb: (s: PrefetchSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.abort.abort();
    this.wake?.abort();
    this.listeners.clear();
  }

  // --- internals ----------------------------------------------------------------------------------------------

  private fileFor(a: PrefetchAsset): FileProgress {
    let f = this.files.get(a.url);
    if (!f) {
      f = { loaded: 0, total: a.bytes, done: false };
      this.files.set(a.url, f);
    }
    return f;
  }

  private set(state: PrefetchState, error: string | null = this.error, errorKind: PrefetchErrorKind | null = error === null ? null : this.errorKind): void {
    this.state = state;
    this.error = error;
    this.errorKind = errorKind;
    if (state !== 'retrying') this.retryAt = null;
    this.emit();
  }

  private emit(): void {
    const s = this.snapshot;
    for (const cb of [...this.listeners]) cb(s);
  }

  private async run(): Promise<void> {
    this.running = true;
    let attempt = 0;
    try {
      for (;;) {
        this.dirty = false;
        try {
          await this.downloadAll();
          if (this.dirty) continue;
          this.set('ready', null);
          return;
        } catch (err) {
          if (this.abort.signal.aborted) return;
          const message = err instanceof Error ? err.message : String(err);
          if (this.retryNow) {
            this.retryNow = false;
            continue;
          }
          // Storage full: downloading again would only spend the player's data on the same failure.
          if (err instanceof PrefetchStorageError) {
            this.set('error', message, 'storage');
            return;
          }
          const delay = this.retryDelaysMs[attempt++];
          if (delay === undefined) {
            this.set('error', message, 'network');
            return;
          }
          this.retryAt = this.deps.now() + delay;
          this.set('retrying', message, 'network');
          this.wake = new AbortController();
          await this.deps.sleep(delay, this.wake.signal).catch(() => undefined);
          this.wake = null;
          if (this.abort.signal.aborted) return;
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async downloadAll(): Promise<void> {
    this.set('checking');
    const assets = this.assets;
    for (const a of assets) {
      const f = this.fileFor(a);
      if (!f.done && (await this.deps.isCached(a.url))) this.markDone(f);
    }
    this.emit();
    for (const a of assets) {
      const f = this.fileFor(a);
      if (f.done) continue;
      // A game may be loading the same files: let it finish, then take what it stored.
      while (this.holds.size > 0) await Promise.all([...this.holds]);
      if (await this.deps.isCached(a.url)) {
        this.markDone(f);
        this.emit();
        continue;
      }
      this.set('downloading');
      await this.downloadOne(a, f);
      await this.waitStored(a);
      this.markDone(f);
      this.emit();
    }
  }

  private markDone(f: FileProgress): void {
    f.total = Math.max(f.total, f.loaded);
    f.loaded = f.total;
    f.done = true;
  }

  private async downloadOne(a: PrefetchAsset, f: FileProgress): Promise<void> {
    f.loaded = 0;
    f.done = false;
    // One controller per file: the whole prefetch's abort (dispose) or a stall aborts it.
    const ctl = new AbortController();
    const onDispose = (): void => ctl.abort();
    this.abort.signal.addEventListener('abort', onDispose, { once: true });
    this.fileAbort = ctl;
    let stalled = false;
    const timer: { cancel: (() => void) | null } = { cancel: null };
    const arm = (): void => {
      this.lastProgressAt = this.deps.now();
      timer.cancel?.();
      timer.cancel = this.timer(() => {
        stalled = true;
        ctl.abort();
      }, this.stallTimeoutMs);
    };
    const fail = (what: string, err: unknown): PrefetchError => {
      if (stalled) return new PrefetchError(`the ${a.label} download stalled (no data for ${Math.round(this.stallTimeoutMs / 1000)} s)`);
      return new PrefetchError(`${what} (${err instanceof Error ? err.message : String(err)})`);
    };
    try {
      arm();
      await this.readFile(a, f, ctl.signal, arm, fail);
    } finally {
      timer.cancel?.();
      this.abort.signal.removeEventListener('abort', onDispose);
      if (this.fileAbort === ctl) this.fileAbort = null;
    }
  }

  private timer(cb: () => void, ms: number): () => void {
    if (this.deps.setTimer) return this.deps.setTimer(cb, ms);
    const t = setTimeout(cb, ms);
    return () => clearTimeout(t);
  }

  private async readFile(
    a: PrefetchAsset,
    f: FileProgress,
    signal: AbortSignal,
    progress: () => void,
    fail: (what: string, err: unknown) => PrefetchError,
  ): Promise<void> {
    let res: Response;
    try {
      res = await this.deps.fetch(a.url, { signal, credentials: 'same-origin' });
    } catch (err) {
      throw fail(`could not download the ${a.label}`, err);
    }
    progress();
    if (!res.ok) throw new PrefetchError(`could not download the ${a.label} (HTTP ${res.status})`);
    if ((res.headers.get('content-type') ?? '').includes('text/html')) {
      throw new PrefetchError(`the ${a.label} is missing on the server`);
    }
    // Content-Length is the compressed size when Content-Encoding is set: only trust it without one.
    const length = Number(res.headers.get('content-length'));
    if (!res.headers.get('content-encoding') && length > 0) f.total = length;
    try {
      if (!res.body) {
        f.loaded = (await res.arrayBuffer()).byteLength;
      } else {
        const reader = res.body.getReader();
        // An abort (stall / retry) must end a read that waits for bytes that never come.
        const cancel = (): void => void reader.cancel().catch(() => undefined);
        signal.addEventListener('abort', cancel, { once: true });
        let lastEmit = 0;
        for (;;) {
          if (signal.aborted) throw new Error('aborted');
          const { done, value } = await reader.read();
          if (signal.aborted) throw new Error('aborted');
          if (done) break;
          progress();
          f.loaded += value.byteLength;
          if (f.loaded > f.total) f.total = f.loaded;
          // At most ~10 updates per second.
          const now = this.deps.now();
          if (now - lastEmit >= 100) {
            lastEmit = now;
            this.emit();
          }
        }
      }
    } catch (err) {
      f.loaded = 0;
      throw fail(`the ${a.label} download was interrupted`, err);
    }
  }

  /** The service worker stores the response in the background after the body ended: wait until it is there. */
  private async waitStored(a: PrefetchAsset): Promise<void> {
    const deadline = this.deps.now() + this.storeTimeoutMs;
    for (;;) {
      if (await this.deps.isCached(a.url)) return;
      if (this.deps.now() >= deadline) throw new PrefetchStorageError(`could not save the ${a.label} on this device (storage full?)`);
      await this.deps.sleep(this.storePollMs, this.abort.signal);
    }
  }
}
