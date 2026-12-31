import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClockSync } from '../ar/clockSync';
import type { ServerMessage } from '../../../shared/protocol';
import type { ConnectionStatus } from '../types';
import { CLOCK_PINGS, feedServerClock } from './serverClock';

const SERVER_AHEAD = 5_000;

function setup() {
  let onMessage: ((m: ServerMessage) => void) | null = null;
  let onStatus: ((s: ConnectionStatus) => void) | null = null;
  let pings = 0;
  const conn = {
    onMessage: (cb: (m: ServerMessage) => void) => ((onMessage = cb), () => void (onMessage = null)),
    onStatus: (cb: (s: ConnectionStatus) => void) => ((onStatus = cb), () => void (onStatus = null)),
    ping: () => {
      pings++;
      const clientTime = Date.now();
      setTimeout(() => onMessage?.({ t: 'pong', id: pings, clientTime, serverTime: clientTime + 20 + SERVER_AHEAD }), 40);
    },
  };
  const clock = new ClockSync();
  const feed = feedServerClock(conn, clock);
  return { clock, feed, open: () => onStatus?.('open'), pings: () => pings, listens: () => onMessage !== null || onStatus !== null };
}

describe('feedServerClock', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('has the server time about a second after connecting', () => {
    const { clock, open, pings } = setup();
    open();
    expect(clock.ready).toBe(false);
    vi.advanceTimersByTime(1000);
    expect([clock.ready, pings()]).toEqual([true, CLOCK_PINGS]);
    expect(Math.abs(clock.toServer(performance.now()) - (Date.now() + SERVER_AHEAD))).toBeLessThanOrEqual(clock.errorMs);
  });

  it('measures anew after the phone slept, and stops', () => {
    const { clock, feed, open, pings, listens } = setup();
    open();
    vi.advanceTimersByTime(1000);
    feed.restart();
    expect(clock.ready).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(clock.ready).toBe(true);
    feed.restart();
    feed.stop();
    vi.advanceTimersByTime(5000);
    expect([pings(), listens()]).toEqual([2 * CLOCK_PINGS, false]);
  });
});
