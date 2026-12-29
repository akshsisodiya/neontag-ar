import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMessage } from '../../../shared/protocol';
import { Connection, SOCKET_CONNECTING, SOCKET_OPEN, backoffDelay, defaultSocketUrl, median, type SocketLike } from './Connection';

/** Scriptable stand-in for a browser WebSocket. */
class MockSocket implements SocketLike {
  readyState = SOCKET_CONNECTING;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    if (this.readyState !== SOCKET_OPEN) throw new Error('not open');
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  // --- test helpers ---
  open(): void {
    this.readyState = SOCKET_OPEN;
    this.onopen?.();
  }
  serverClose(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
  receive(msg: ServerMessage | string): void {
    this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }
  sentMessages(): { t: string; [k: string]: unknown }[] {
    return this.sent.map((s) => JSON.parse(s) as { t: string });
  }
}

function setup(opts: { random?: () => number } = {}) {
  const sockets: MockSocket[] = [];
  const conn = new Connection('ws://test/ws', {
    socketFactory: (url) => {
      const s = new MockSocket(url);
      sockets.push(s);
      return s;
    },
    random: opts.random ?? (() => 1),
  });
  const statuses: string[] = [];
  conn.onStatus((s) => statuses.push(s));
  const last = (): MockSocket => sockets[sockets.length - 1];
  return { conn, sockets, statuses, last };
}

describe('helpers', () => {
  it('builds ws/wss URLs from the page location', () => {
    expect(defaultSocketUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
    expect(defaultSocketUrl({ protocol: 'https:', host: '192.168.1.5:8787' })).toBe('wss://192.168.1.5:8787/ws');
  });

  it('computes an exponential, capped, jittered backoff', () => {
    expect(backoffDelay(0, 1)).toBe(500);
    expect(backoffDelay(0, 0)).toBe(250);
    expect(backoffDelay(1, 1)).toBe(1000);
    expect(backoffDelay(2, 1)).toBe(2000);
    expect(backoffDelay(4, 1)).toBe(8000);
    expect(backoffDelay(10, 1)).toBe(8000);
    expect(backoffDelay(100, 0.5)).toBe(6000);
  });

  it('takes medians', () => {
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe('Connection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects once, reports status changes and sends only while open', () => {
    const { conn, sockets, statuses, last } = setup();
    expect(conn.status).toBe('idle');
    expect(conn.send({ t: 'ready', ready: true })).toBe(false);
    conn.connect();
    conn.connect(); // no-op while connecting
    expect(sockets).toHaveLength(1);
    expect(last().url).toBe('ws://test/ws');
    expect(conn.status).toBe('connecting');
    expect(conn.send({ t: 'ready', ready: true })).toBe(false);
    last().open();
    expect(conn.status).toBe('open');
    expect(statuses).toEqual(['connecting', 'open']);
    expect(conn.send({ t: 'ready', ready: true })).toBe(true);
    const sent = last().sentMessages();
    expect(sent.map((m) => m.t)).toEqual(['ping', 'ready']);
    conn.connect(); // no-op while open
    expect(sockets).toHaveLength(1);
  });

  it('delivers parsed server messages and ignores garbage', () => {
    const { conn, last } = setup();
    const got: ServerMessage[] = [];
    conn.onMessage((m) => got.push(m));
    conn.connect();
    last().open();
    last().receive('not json');
    last().receive('{"no":"type"}');
    last().onmessage?.({ data: new ArrayBuffer(4) });
    last().receive({ t: 'error', code: 'BAD_REQUEST', message: 'x' });
    expect(got).toEqual([{ t: 'error', code: 'BAD_REQUEST', message: 'x' }]);
  });

  it('isolates failing listeners', () => {
    const { conn, last } = setup();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const got: string[] = [];
    conn.onMessage(() => {
      throw new Error('boom');
    });
    conn.onMessage((m) => got.push(m.t));
    conn.connect();
    last().open();
    last().receive({ t: 'left', reason: 'left' });
    expect(got).toEqual(['left']);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('reconnects with exponential backoff until open, then resets', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    last().serverClose(); // attempt 0 failed
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    last().serverClose(); // attempt 1 failed -> 1000 ms
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    last().serverClose(); // -> 2000 ms
    vi.advanceTimersByTime(2000);
    expect(sockets).toHaveLength(4);
    last().open();
    expect(conn.status).toBe('open');
    // Stays open long enough to count as stable -> next drop retries after the minimum delay again.
    vi.advanceTimersByTime(5000);
    last().receive({ t: 'pong', id: 1, clientTime: Date.now(), serverTime: Date.now() });
    last().serverClose();
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(5);
  });

  it('caps the backoff at 8 s', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    for (let i = 0; i < 8; i++) {
      last().serverClose();
      vi.advanceTimersByTime(8000);
    }
    expect(sockets).toHaveLength(9);
    last().serverClose();
    vi.advanceTimersByTime(7999);
    expect(sockets).toHaveLength(9);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(10);
  });

  it('applies jitter from the random source', () => {
    const { conn, sockets, last } = setup({ random: () => 0 });
    conn.connect();
    last().serverClose();
    vi.advanceTimersByTime(250);
    expect(sockets).toHaveLength(2);
  });

  it('connect() during the backoff wait reconnects immediately', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    last().open();
    last().serverClose();
    expect(sockets).toHaveLength(1);
    conn.connect();
    expect(sockets).toHaveLength(2);
    conn.nudge(); // already connecting: no extra socket
    expect(sockets).toHaveLength(2);
  });

  it('stops reconnecting after close()', () => {
    const { conn, sockets, last, statuses } = setup();
    conn.connect();
    last().open();
    conn.close();
    expect(last().closedWith?.code).toBe(1000);
    expect(conn.status).toBe('closed');
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(statuses[statuses.length - 1]).toBe('closed');
    // Late events from the closed socket are ignored.
    last().serverClose();
    expect(conn.status).toBe('closed');
    // connect() works again afterwards.
    conn.connect();
    expect(sockets).toHaveLength(2);
  });

  it('abandons a socket that never opens', () => {
    const { conn, sockets } = setup();
    conn.connect();
    vi.advanceTimersByTime(10_000);
    expect(sockets[0].closedWith).not.toBeNull();
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
  });

  it('pings periodically and measures RTT (EMA) and clock offset (median of 5)', () => {
    const { conn, last } = setup();
    conn.connect();
    last().open();
    expect(conn.rttMs).toBe(0);
    const pings = () => last().sentMessages().filter((m) => m.t === 'ping') as unknown as { id: number; clientTime: number }[];
    expect(pings()).toHaveLength(1);

    // Server clock 10 s ahead, RTT 100 ms.
    const answer = (rtt: number, serverAhead: number) => {
      const p = pings()[pings().length - 1];
      vi.advanceTimersByTime(rtt);
      last().receive({ t: 'pong', id: p.id, clientTime: p.clientTime, serverTime: p.clientTime + rtt / 2 + serverAhead });
    };
    answer(100, 10_000);
    expect(conn.rttMs).toBe(100);
    expect(Math.round(conn.serverNow() - Date.now())).toBe(10_000);

    vi.advanceTimersByTime(2000 - 100);
    expect(pings()).toHaveLength(2);
    answer(200, 10_000);
    expect(conn.rttMs).toBeCloseTo(125, 5); // 100 + 0.25 * (200 - 100)

    // One outlier offset does not move the median.
    for (const ahead of [10_000, 25_000, 10_000]) {
      vi.advanceTimersByTime(2000 - 200);
      answer(200, ahead);
    }
    expect(Math.round(conn.clockOffsetMs)).toBe(10_000);
  });

  it('ignores absurd pong samples', () => {
    const { conn, last } = setup();
    conn.connect();
    last().open();
    last().receive({ t: 'pong', id: 1, clientTime: Date.now() + 5000, serverTime: 0 });
    expect(conn.rttMs).toBe(0);
    expect(conn.clockOffsetMs).toBe(0);
  });

  it('drops a silent socket after the pong timeout and reconnects', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    last().open();
    // No pong ever arrives: pings at 0, 2, 4, 6 s; at 8 s the oldest unanswered ping is > 6 s old.
    vi.advanceTimersByTime(6000);
    expect(conn.status).toBe('open');
    vi.advanceTimersByTime(2000);
    expect(sockets[0].closedWith?.code).toBe(4002);
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
  });

  it('restarts the backoff after a pong timeout on a socket that had been healthy (SRV-4)', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    // Four failed attempts: the next delay would be backoffDelay(4) = 8 s.
    for (let i = 0; i < 4; i++) {
      last().serverClose();
      vi.advanceTimersByTime(8000);
    }
    expect(sockets).toHaveLength(5);
    last().open();
    // Healthy for an hour: pongs keep arriving.
    for (let i = 0; i < 1800; i++) {
      vi.advanceTimersByTime(2000);
      last().receive({ t: 'pong', id: i, clientTime: Date.now() - 20, serverTime: Date.now() });
    }
    // Then silence (dead zone / handover): dropped by the pong timeout, reconnect after the minimum delay.
    vi.advanceTimersByTime(10_000);
    expect(sockets[4].closedWith?.code).toBe(4002);
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(5);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(6);
  });

  it('keeps backing off when a socket goes silent right after opening', () => {
    const { conn, sockets, last } = setup();
    conn.connect();
    last().serverClose(); // attempt 0 failed -> 500 ms
    vi.advanceTimersByTime(500);
    last().serverClose(); // attempt 1 failed -> 1000 ms
    vi.advanceTimersByTime(1000);
    last().open(); // opens but never answers: dropped at 8 s although "open" for longer than 4 s
    vi.advanceTimersByTime(8000);
    expect(sockets[2].closedWith?.code).toBe(4002);
    vi.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(1); // attempt 2 -> 2000 ms
    expect(sockets).toHaveLength(4);
  });

  it('keeps a socket alive while messages arrive', () => {
    const { conn, last } = setup();
    conn.connect();
    last().open();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(2000);
      last().receive({ t: 'pong', id: i, clientTime: Date.now() - 20, serverTime: Date.now() });
    }
    expect(conn.status).toBe('open');
  });

  it('ping() keeps the backoff when sockets open and close at once', () => {
    const attempts = (pings: boolean): number => {
      const { conn, sockets } = setup();
      // The extra clock pings of main.ts.
      if (pings) conn.onStatus((s) => {
        if (s === 'open') for (let i = 1; i <= 4; i++) setTimeout(() => conn.ping(), i * 200);
      });
      conn.connect();
      let seen = 0;
      for (let t = 0; t < 60_000; t += 50) {
        vi.advanceTimersByTime(50);
        if (sockets.length > seen) {
          const s = sockets[seen++];
          s.open();
          setTimeout(() => s.serverClose(), 50);
        }
      }
      conn.close();
      return sockets.length;
    };
    expect(attempts(true)).toBe(attempts(false));
    expect(attempts(true)).toBeLessThan(15);
  });

  it('ping() asks an open socket for the time, and does nothing without one', () => {
    const { conn, sockets, last } = setup();
    conn.ping();
    expect(sockets).toHaveLength(0);
    conn.connect();
    last().open();
    conn.ping();
    expect(last().sentMessages().map((m) => m.t)).toEqual(['ping', 'ping']);
  });

  it('nudge() pings an open socket immediately', () => {
    const { conn, last } = setup();
    conn.connect();
    last().open();
    expect(last().sentMessages()).toHaveLength(1);
    conn.nudge();
    expect(last().sentMessages().filter((m) => m.t === 'ping')).toHaveLength(2);
  });

  it('keeps the close code while reconnecting and forgets it once connected', () => {
    const { conn, last } = setup();
    const seen: Array<number | null> = [];
    conn.onStatus(() => seen.push(conn.lastCloseCode));
    conn.connect();
    last().open();
    last().serverClose(1012);
    expect(conn.status).toBe('reconnecting');
    expect(conn.lastCloseCode).toBe(1012);
    vi.advanceTimersByTime(500);
    last().open();
    expect(conn.lastCloseCode).toBeNull();
    expect(seen).toEqual([null, null, 1012, null]);
  });

  it('retries when the socket factory throws', () => {
    let calls = 0;
    const sockets: MockSocket[] = [];
    const conn = new Connection('ws://x/ws', {
      random: () => 1,
      socketFactory: (url) => {
        calls++;
        if (calls === 1) throw new Error('SecurityError');
        const s = new MockSocket(url);
        sockets.push(s);
        return s;
      },
    });
    conn.connect();
    expect(conn.status).toBe('reconnecting');
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
  });
});
