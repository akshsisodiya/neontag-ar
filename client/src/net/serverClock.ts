// Keeps a ClockSync fed from the connection's pings (SPEC §7.2, ADR-0044): shared by the web page and the native app.

import type { ClockSync } from '../ar/clockSync';
import type { Connection } from './Connection';

/** Pings in quick succession after connecting or waking up, so that the clock is good before a match starts. */
export const CLOCK_PINGS = 4;
export const CLOCK_PING_GAP_MS = 200;

export interface ServerClockFeed {
  /** The phone may have slept, and its clocks with it: measure anew. */
  restart(): void;
  stop(): void;
}

export function feedServerClock(conn: Pick<Connection, 'onMessage' | 'onStatus' | 'ping'>, clock: ClockSync): ServerClockFeed {
  let timers: ReturnType<typeof setTimeout>[] = [];
  const cancel = (): void => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const measure = (): void => {
    cancel();
    for (let i = 1; i <= CLOCK_PINGS; i++) timers.push(setTimeout(() => conn.ping(), i * CLOCK_PING_GAP_MS));
  };
  const offMessage = conn.onMessage((msg) => {
    if (msg.t !== 'pong') return;
    const at = performance.now();
    clock.add(at - (Date.now() - msg.clientTime), msg.serverTime, at);
  });
  const offStatus = conn.onStatus((s) => {
    if (s === 'open') measure();
  });
  return {
    restart() {
      clock.reset();
      measure();
    },
    stop() {
      cancel();
      offMessage();
      offStatus();
    },
  };
}
