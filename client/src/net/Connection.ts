// WebSocket connection to the game server (SPEC §7.1).
//
// - One socket at a time; reconnects automatically with exponential backoff (0.5 s -> 8 s, jittered) until close().
// - Ping every PING_INTERVAL_MS while open: RTT is an EMA of the samples, the clock offset is the median of the
//   last 5 samples of `serverTime - (clientTime + rtt/2)`; serverNow() = Date.now() + offset.
// - A socket that does not answer for PONG_TIMEOUT_MS, or that cannot connect within CONNECT_TIMEOUT_MS, is
//   dropped and replaced (mobile networks often leave dead sockets open for minutes).
// - The socket implementation is injectable (tests use a mock).

import { PING_INTERVAL_MS } from '../../../shared/constants';
import type { ClientMessage, ServerMessage } from '../../../shared/protocol';
import type { ConnectionApi, ConnectionStatus } from '../types';

/** WebSocket readyState values (the global WebSocket constants do not exist in node tests). */
export const SOCKET_CONNECTING = 0;
export const SOCKET_OPEN = 1;

/** The minimal WebSocket surface used by Connection. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export interface ConnectionOptions {
  /** Creates the socket (default: a browser WebSocket). */
  socketFactory?: SocketFactory;
  /** Random source in [0, 1) used for backoff jitter. */
  random?: () => number;
  pingIntervalMs?: number;
  /** First reconnect delay before jitter (ms). */
  minBackoffMs?: number;
  /** Largest reconnect delay before jitter (ms). */
  maxBackoffMs?: number;
  /** A socket still connecting after this long is abandoned (ms). */
  connectTimeoutMs?: number;
  /** An open socket that received nothing for this long after a ping is considered dead (ms). */
  pongTimeoutMs?: number;
}

const DEFAULT_MIN_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 8000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/** Three missed ping intervals. */
const DEFAULT_PONG_TIMEOUT_MS = 3 * PING_INTERVAL_MS;
/** A connection that stayed open this long resets the backoff (protects against accept-then-close loops). */
const STABLE_OPEN_MS = 4000;
/** Number of clock-offset samples the median is taken over. */
const OFFSET_SAMPLES = 5;
/** Weight of a new RTT sample in the EMA. */
const RTT_ALPHA = 0.25;
/** RTT samples above this are ignored (clock jumps, frozen tabs). */
const MAX_RTT_SAMPLE_MS = 30_000;

/** `ws(s)://<host>/ws` for the page's origin. */
export function defaultSocketUrl(loc: { protocol: string; host: string } = location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
}

/** Reconnect delay for the given (0-based) attempt: exponential, capped, "equal jitter" (50-100 %). */
export function backoffDelay(attempt: number, random: number, minMs = DEFAULT_MIN_BACKOFF_MS, maxMs = DEFAULT_MAX_BACKOFF_MS): number {
  const base = Math.min(maxMs, minMs * 2 ** Math.max(0, Math.min(attempt, 30)));
  const r = Math.min(1, Math.max(0, random));
  return Math.round(base * (0.5 + 0.5 * r));
}

/** Median of a non-empty list (average of the two middle values for even lengths). */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function browserSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  // Adapter: exposes the browser socket through the minimal SocketLike surface without type casts.
  const sock: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
  };
  ws.onopen = () => sock.onopen?.();
  // React Native's type declarations (mobile/ checks this file too) mark both as optional.
  ws.onclose = (ev) => sock.onclose?.({ code: ev.code ?? 1006, reason: ev.reason ?? '' });
  ws.onmessage = (ev) => sock.onmessage?.({ data: ev.data });
  ws.onerror = () => sock.onerror?.();
  return sock;
}

function isServerMessage(x: unknown): x is ServerMessage {
  return typeof x === 'object' && x !== null && typeof (x as { t?: unknown }).t === 'string';
}

type Timer = ReturnType<typeof setTimeout>;

export class Connection implements ConnectionApi {
  private readonly url: string;
  private readonly factory: SocketFactory;
  private readonly random: () => number;
  private readonly pingIntervalMs: number;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pongTimeoutMs: number;

  private ws: SocketLike | null = null;
  private _status: ConnectionStatus = 'idle';
  /** connect() was called and close() was not. */
  private wanted = false;
  /** Consecutive failed attempts (drives the backoff). */
  private attempt = 0;
  private everOpened = false;
  private openedAt = 0;
  /** When the current socket last delivered anything (0 = nothing yet). */
  private lastHeardAt = 0;
  private retryTimer: Timer | null = null;
  private connectTimer: Timer | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  /** Time of the oldest ping sent since the last received message (null = nothing outstanding). */
  private awaitingSince: number | null = null;
  private pingId = 0;

  private rtt = 0;
  private rttMeasured = false;
  private offsets: number[] = [];
  private offset = 0;
  private _lastCloseCode: number | null = null;

  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: ConnectionStatus) => void>();

  constructor(url: string, opts: ConnectionOptions = {}) {
    this.url = url;
    this.factory = opts.socketFactory ?? browserSocket;
    this.random = opts.random ?? Math.random;
    this.pingIntervalMs = opts.pingIntervalMs ?? PING_INTERVAL_MS;
    this.minBackoffMs = opts.minBackoffMs ?? DEFAULT_MIN_BACKOFF_MS;
    this.maxBackoffMs = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.pongTimeoutMs = opts.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  get rttMs(): number {
    return this.rtt;
  }

  /** Current clock-offset estimate (server − client, ms). */
  get clockOffsetMs(): number {
    return this.offset;
  }

  /** Close code of the last socket that closed (null before any close, and again once a new one is open). */
  get lastCloseCode(): number | null {
    return this._lastCloseCode;
  }

  serverNow(): number {
    return Date.now() + this.offset;
  }

  connect(): void {
    this.wanted = true;
    if (this.ws) return; // already open or connecting
    // Waiting for a scheduled retry: connect right away instead (e.g. the network came back).
    this.clearRetry();
    this.openSocket();
  }

  close(): void {
    this.wanted = false;
    this.clearRetry();
    if (this.ws) this.dropSocket(1000, 'client closed');
    this.setStatus('closed');
  }

  send(msg: ClientMessage): boolean {
    const ws = this.ws;
    if (!ws || this._status !== 'open' || ws.readyState !== SOCKET_OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Liveness hint (page became visible again, network came back): pings an open socket right away so a dead one
   * is detected quickly, or skips the remaining backoff wait when reconnecting.
   */
  nudge(): void {
    if (!this.wanted) return;
    if (this.ws && this._status === 'open') this.sendPing();
    else if (!this.ws) this.connect();
  }

  /** One more RTT / clock sample while the socket is open. Unlike nudge() it never connects, so it cannot defeat the backoff. */
  ping(): void {
    this.sendPing();
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => {
      this.messageListeners.delete(cb);
    };
  }

  onStatus(cb: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  // ---------------------------------------------------------------------------------------------------------
  // Socket lifecycle
  // ---------------------------------------------------------------------------------------------------------

  private openSocket(): void {
    this.setStatus(this.everOpened || this.attempt > 0 ? 'reconnecting' : 'connecting');
    let sock: SocketLike;
    try {
      sock = this.factory(this.url);
    } catch {
      // Invalid URL / blocked by the browser: keep retrying with backoff.
      this.scheduleReconnect();
      return;
    }
    this.ws = sock;
    sock.onopen = () => this.handleOpen(sock);
    sock.onclose = (ev) => this.handleClose(sock, ev.code);
    sock.onmessage = (ev) => this.handleData(sock, ev.data);
    // An error is always followed by a close event; nothing to do here.
    sock.onerror = () => undefined;
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.ws === sock && sock.readyState !== SOCKET_OPEN) {
        this.dropSocket(4001, 'connect timeout');
        this.scheduleReconnect();
      }
    }, this.connectTimeoutMs);
  }

  private handleOpen(sock: SocketLike): void {
    if (sock !== this.ws) return;
    this.clearConnectTimer();
    this.everOpened = true;
    this._lastCloseCode = null;
    this.openedAt = Date.now();
    this.lastHeardAt = 0;
    this.awaitingSince = null;
    this.pingTimer = setInterval(() => this.pingTick(), this.pingIntervalMs);
    this.setStatus('open');
    // First RTT / clock sample as early as possible (after listeners queued their own messages, e.g. resume).
    this.sendPing();
  }

  private handleClose(sock: SocketLike, code: number): void {
    if (sock !== this.ws) return;
    this._lastCloseCode = code;
    this.resetBackoffIfStable(Date.now());
    this.detach(sock);
    this.ws = null;
    if (!this.wanted) {
      this.setStatus('closed');
      return;
    }
    this.scheduleReconnect();
  }

  private handleData(sock: SocketLike, data: unknown): void {
    if (sock !== this.ws) return;
    this.awaitingSince = null;
    this.lastHeardAt = Date.now();
    if (typeof data !== 'string') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return; // not JSON: ignore
    }
    if (!isServerMessage(parsed)) return;
    if (parsed.t === 'pong') this.handlePong(parsed);
    for (const cb of [...this.messageListeners]) {
      // Skip listeners removed by an earlier listener during this dispatch (e.g. a screen unmounted by navigation).
      if (!this.messageListeners.has(cb)) continue;
      try {
        cb(parsed);
      } catch (err) {
        console.error('[neontag] message listener failed', err);
      }
    }
  }

  /**
   * Every path that loses an opened socket (close event, pong timeout) goes through here before detaching:
   * a socket that worked for at least STABLE_OPEN_MS restarts the backoff at the minimum delay.
   * `workedUntil` is the close time for a close event, but the last received data for a pong timeout
   * (a socket that went silent right after opening was never healthy and must keep backing off).
   */
  private resetBackoffIfStable(workedUntil: number): void {
    if (this.openedAt > 0 && workedUntil - this.openedAt >= STABLE_OPEN_MS) this.attempt = 0;
  }

  /** Closes and forgets the current socket without waiting for its close event. */
  private dropSocket(code: number, reason: string): void {
    const sock = this.ws;
    if (!sock) return;
    this.detach(sock);
    this.ws = null;
    try {
      sock.close(code, reason);
    } catch {
      // Already closed / invalid state: nothing else to release.
    }
  }

  private detach(sock: SocketLike): void {
    sock.onopen = null;
    sock.onclose = null;
    sock.onmessage = null;
    sock.onerror = null;
    this.clearConnectTimer();
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.openedAt = 0;
    this.lastHeardAt = 0;
    this.awaitingSince = null;
  }

  private scheduleReconnect(): void {
    if (!this.wanted) return;
    this.clearRetry();
    this.setStatus('reconnecting');
    const delay = backoffDelay(this.attempt, this.random(), this.minBackoffMs, this.maxBackoffMs);
    this.attempt++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.wanted && !this.ws) this.openSocket();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  // ---------------------------------------------------------------------------------------------------------
  // Ping / clock
  // ---------------------------------------------------------------------------------------------------------

  private pingTick(): void {
    if (this.awaitingSince !== null && Date.now() - this.awaitingSince > this.pongTimeoutMs) {
      // Nothing received since a ping sent long ago: the socket is dead even if the browser has not noticed.
      this.resetBackoffIfStable(this.lastHeardAt);
      this.dropSocket(4002, 'pong timeout');
      this.scheduleReconnect();
      return;
    }
    this.sendPing();
  }

  private sendPing(): void {
    const now = Date.now();
    if (this.send({ t: 'ping', id: ++this.pingId, clientTime: now }) && this.awaitingSince === null) {
      this.awaitingSince = now;
    }
  }

  private handlePong(msg: Extract<ServerMessage, { t: 'pong' }>): void {
    if (typeof msg.clientTime !== 'number' || typeof msg.serverTime !== 'number') return;
    const sample = Date.now() - msg.clientTime;
    if (!Number.isFinite(sample) || sample < 0 || sample > MAX_RTT_SAMPLE_MS) return;
    this.rtt = this.rttMeasured ? this.rtt + RTT_ALPHA * (sample - this.rtt) : sample;
    this.rttMeasured = true;
    this.offsets.push(msg.serverTime - (msg.clientTime + sample / 2));
    if (this.offsets.length > OFFSET_SAMPLES) this.offsets.shift();
    this.offset = median(this.offsets);
  }

  private setStatus(s: ConnectionStatus): void {
    if (this._status === s) return;
    this._status = s;
    for (const cb of [...this.statusListeners]) {
      if (!this.statusListeners.has(cb)) continue;
      try {
        cb(s);
      } catch (err) {
        console.error('[neontag] status listener failed', err);
      }
    }
  }
}
