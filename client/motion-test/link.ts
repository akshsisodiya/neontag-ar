// Connection of one phone to the test relay: the game's Connection class (reconnects by itself, notices dead sockets) with
// the relay's own messages, a clock, and a greeting that is repeated after every reconnect.

import type { ClientMessage } from '../../shared/protocol';
import { MOTION_TEST_WS_PATH, MT_CLOSE_ENDED, MT_CLOSE_REFUSED, MT_CLOSE_REPLACED, type MtClientMessage, type MtErrorCode, type MtServerMessage } from '../../shared/motionTest';
import { Connection, type ConnectionOptions } from '../src/net/Connection';
import type { ConnectionStatus } from '../src/types';
import { ClockSync } from '../src/ar/clockSync';

const FINAL: ReadonlySet<number> = new Set([MT_CLOSE_ENDED, MT_CLOSE_REFUSED, MT_CLOSE_REPLACED]);
/** Pings right after connecting, so the clock is good within the first second. */
const FIRST_PINGS = 6;
const FIRST_PING_GAP_MS = 150;

export function relayUrl(loc: { protocol: string; host: string } = location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}${MOTION_TEST_WS_PATH}`;
}

export class RelayLink {
  readonly clock = new ClockSync();
  onMessage: (msg: MtServerMessage) => void = () => undefined;
  onStatus: (s: ConnectionStatus) => void = () => undefined;
  private readonly conn: Connection;
  private lastError = '';
  private lastCode: MtErrorCode | null = null;
  /** A socket was open since the last connect(): only then does the last close code belong to this try. */
  private wasOpen = false;

  /** `greeting`: the host / join message for a fresh socket, with the key once there is one. */
  constructor(private readonly greeting: () => MtClientMessage, url = relayUrl(), opts: ConnectionOptions = {}) {
    this.conn = new Connection(url, opts);
    this.conn.onStatus((s) => {
      if (s === 'open') {
        this.wasOpen = true;
        this.send(this.greeting());
        for (let i = 1; i <= FIRST_PINGS; i++) setTimeout(() => this.conn.nudge(), i * FIRST_PING_GAP_MS);
      }
      if (s === 'reconnecting' && this.wasOpen && FINAL.has(this.conn.lastCloseCode ?? 0)) {
        this.conn.close();
        return;
      }
      this.onStatus(s);
    });
    this.conn.onMessage((raw) => {
      const msg = raw as unknown as MtServerMessage;
      if (msg.t === 'pong') {
        const now = performance.now();
        this.clock.add(now - (Date.now() - msg.clientTime), msg.serverTime, now);
        return;
      }
      if (msg.t === 'error') {
        this.lastError = msg.message;
        this.lastCode = msg.code;
      }
      this.onMessage(msg);
    });
  }

  get status(): ConnectionStatus {
    return this.conn.status;
  }

  /** Why the relay closed the connection for good ('' = it did not say). */
  get reason(): string {
    if (this.conn.lastCloseCode === MT_CLOSE_REPLACED) return 'This place was opened in another window.';
    return this.lastError;
  }

  /** The test does not exist any more. */
  get testOver(): boolean {
    return this.lastCode === 'ENDED' || this.lastCode === 'NOT_FOUND';
  }

  connect(): void {
    this.lastError = '';
    this.lastCode = null;
    this.wasOpen = false;
    this.conn.connect();
  }

  send(msg: MtClientMessage): boolean {
    return this.conn.send(msg as unknown as ClientMessage);
  }

  /** After the page was in the background. */
  wake(): void {
    this.clock.reset();
    this.conn.nudge();
    for (let i = 1; i <= FIRST_PINGS; i++) setTimeout(() => this.conn.nudge(), i * FIRST_PING_GAP_MS);
  }

  close(): void {
    this.send({ t: 'bye' });
    this.conn.close();
  }
}
