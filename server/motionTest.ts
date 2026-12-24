// Relay of the hidden test page /motion-test/ (issue #94, ADR-0043). Passes the movement of a few phones on to one filming
// phone. Shares nothing with the game: own path, own sockets, own limits, own messages (shared/motionTest.ts).
//
// - Nothing is stored or logged: a batch is checked, written again from the checked numbers, sent on and forgotten.
// - Transport-agnostic like RoomManager; createMotionTest() plugs in the WebSocket server.
// - Limits hold for the whole server, not per address, because the server does not know real client addresses (ADR-0017).

import type { IncomingMessage } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { ROOM_CODE_ALPHABET } from '../shared/constants';
import {
  MT_CLOSE_ENDED,
  MT_CLOSE_REFUSED,
  MT_CLOSE_REPLACED,
  MT_CODE_LENGTH,
  MT_HOST_GRACE_MS,
  MT_IDLE_MS,
  MT_MAX_CONNECTIONS,
  MT_MAX_MESSAGE_BYTES,
  MT_MAX_PHONES,
  MT_MAX_SAMPLES,
  MT_MAX_SESSIONS,
  MT_MSG_BURST,
  MT_MSG_RATE,
  MT_SESSION_MAX_MS,
  defaultName,
  type MtClientMessage,
  type MtErrorCode,
  type MtPhone,
  type MtServerMessage,
  type WireSample,
} from '../shared/motionTest';
import { sanitizeName } from '../shared/rules';
import { safeEqual } from './ids';

export interface RelayTransport {
  send(data: string): void;
  close(code: number, reason: string): void;
  /** Bytes not sent yet: a slow filming phone misses batches instead of filling the server's memory. */
  readonly backlog: number;
}

export interface RelayOptions {
  clock?: () => number;
  code?: () => string;
  key?: () => string;
  maxSessions?: number;
  maxConnections?: number;
}

export interface MotionTestOptions extends RelayOptions {
  keepaliveMs?: number;
  sweepMs?: number;
  maxBufferedBytes?: number;
}

/** Batches are dropped while the filming phone is this far behind. */
const MAX_BACKLOG_BYTES = 128 * 1024;
/** Wrong codes, for the whole server: six characters cannot be guessed at this rate. */
const FAILED_JOIN_RATE = 1;
const FAILED_JOIN_BURST = 30;
/** Phone times further from the server clock than this are wrong (a phone asleep, a broken clock estimate). */
const MAX_CLOCK_SKEW_MS = 60_000;

/** Messages over the rate limit before the connection is closed. */
const MAX_DROPPED = 500;

class Bucket {
  private tokens: number;
  private last: number;
  constructor(private readonly rate: number, private readonly burst: number, now: number) {
    this.tokens = burst;
    this.last = now;
  }
  take(now: number): boolean {
    this.tokens = Math.min(this.burst, this.tokens + (Math.max(0, now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}

interface Session {
  code: string;
  key: string;
  startedAt: number;
  host: RelayClient | null;
  /** When the filming phone was lost (while host is null). */
  hostLostAt: number;
  recording: boolean;
  /**
   * By slot. A place that has sent movement is never given to somebody else: in a recording "Player B" is one phone. A place
   * that was left without sending anything is free again.
   */
  phones: { name: string; device: string; key: string; client: RelayClient | null; sent: boolean }[];
}

export class RelayClient {
  session: Session | null = null;
  /** Slot of a player phone, -1 for the filming phone. */
  slot = -1;
  closed = false;
  /** Messages over the rate limit so far. */
  dropped = 0;
  readonly bucket: Bucket;
  constructor(readonly transport: RelayTransport, readonly connectedAt: number) {
    this.bucket = new Bucket(MT_MSG_RATE, MT_MSG_BURST, connectedAt);
  }
  send(msg: MtServerMessage): void {
    if (!this.closed) this.transport.send(JSON.stringify(msg));
  }
  refuse(code: MtErrorCode, message: string, close = 0): void {
    this.send({ t: 'error', code, message });
    if (close) this.transport.close(close, code);
  }
}

const newCode = (): string => Array.from({ length: MT_CODE_LENGTH }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join('');
const newKey = (): string => randomBytes(18).toString('base64url');

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isShort = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

function sampleOf(raw: unknown): WireSample | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null;
  const [dt, turn, tilt, roll, compass] = raw as unknown[];
  if (!isInt(dt, 0, 2000) || !isInt(turn, 0, 3599) || !isInt(tilt, -900, 900) || !isInt(roll, -1800, 1800)) return null;
  if (compass !== null && !isInt(compass, 0, 3599)) return null;
  return [dt, turn, tilt, roll, compass];
}

/** Checks one message and returns a clean copy, or null. Unknown fields are not carried over. */
export function parseRelayMessage(data: string): MtClientMessage | null {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  switch (m.t) {
    case 'ping':
      return isInt(m.id, 0, Number.MAX_SAFE_INTEGER) && typeof m.clientTime === 'number' && Number.isFinite(m.clientTime)
        ? { t: 'ping', id: m.id, clientTime: m.clientTime }
        : null;
    case 'host':
      if (m.code === undefined && m.key === undefined) return { t: 'host' };
      return isShort(m.code, 16) && isShort(m.key, 64) ? { t: 'host', code: m.code, key: m.key } : null;
    case 'join': {
      if (!isShort(m.code, 16)) return null;
      if (m.name !== undefined && !isShort(m.name, 256)) return null;
      if (m.key !== undefined && !isShort(m.key, 64)) return null;
      if (m.device !== undefined && !(isShort(m.device, 40) && /^[\w ,.()-]*$/.test(m.device))) return null;
      return { t: 'join', code: m.code, name: m.name as string | undefined, key: m.key as string | undefined, device: m.device as string | undefined };
    }
    case 'motion': {
      if (!isInt(m.t0, 0, Number.MAX_SAFE_INTEGER) || !isInt(m.clockErr, 0, 60_000) || !isInt(m.screen, 0, 359)) return null;
      if (m.compass !== 'none' && m.compass !== 'ios' && m.compass !== 'absolute') return null;
      if (!Array.isArray(m.s) || m.s.length < 1 || m.s.length > MT_MAX_SAMPLES) return null;
      const s: WireSample[] = [];
      for (const item of m.s) {
        const v = sampleOf(item);
        if (!v || (s.length > 0 && v[0] <= s[s.length - 1][0])) return null;
        s.push(v);
      }
      return { t: 'motion', t0: m.t0, s, compass: m.compass, clockErr: m.clockErr, screen: m.screen };
    }
    case 'rec':
      return typeof m.on === 'boolean' ? { t: 'rec', on: m.on } : null;
    case 'bye':
      return { t: 'bye' };
    default:
      return null;
  }
}

export class MotionRelay {
  private readonly clock: () => number;
  private readonly newCode: () => string;
  private readonly newKey: () => string;
  private readonly maxSessions: number;
  private readonly maxConnections: number;
  private readonly sessions = new Map<string, Session>();
  private readonly clients = new Set<RelayClient>();
  private readonly failedJoins: Bucket;

  constructor(opts: RelayOptions = {}) {
    this.clock = opts.clock ?? Date.now;
    this.newCode = opts.code ?? newCode;
    this.newKey = opts.key ?? newKey;
    this.maxSessions = opts.maxSessions ?? MT_MAX_SESSIONS;
    this.maxConnections = opts.maxConnections ?? MT_MAX_CONNECTIONS;
    this.failedJoins = new Bucket(FAILED_JOIN_RATE, FAILED_JOIN_BURST, this.clock());
  }

  stats(): { sessions: number; connections: number } {
    return { sessions: this.sessions.size, connections: this.clients.size };
  }

  /** False: no room for another connection. */
  get hasRoom(): boolean {
    return this.clients.size < this.maxConnections;
  }

  connect(transport: RelayTransport): RelayClient {
    const c = new RelayClient(transport, this.clock());
    this.clients.add(c);
    return c;
  }

  disconnect(c: RelayClient): void {
    if (c.closed) return;
    c.closed = true;
    this.clients.delete(c);
    const s = c.session;
    c.session = null;
    if (!s) return;
    if (s.host === c) {
      s.host = null;
      s.hostLostAt = this.clock();
      s.recording = false;
      this.tellPhones(s);
    } else if (s.phones[c.slot]?.client === c) {
      s.phones[c.slot].client = null;
      this.tellHost(s);
    }
  }

  /** `data` null = a binary message. */
  message(c: RelayClient, data: string | null): void {
    if (c.closed) return;
    const now = this.clock();
    if (!c.bucket.take(now)) {
      // A phone coming out of a dead spot sends its queue at once: drop that. Only a flood is cut off.
      if (++c.dropped > MAX_DROPPED) c.refuse('RATE_LIMITED', 'Too many messages.', MT_CLOSE_REFUSED);
      return;
    }
    const msg = data === null ? null : parseRelayMessage(data);
    if (!msg) {
      c.refuse('BAD_MESSAGE', 'Message not understood.', MT_CLOSE_REFUSED);
      return;
    }
    switch (msg.t) {
      case 'ping':
        c.send({ t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: this.clock() });
        return;
      case 'host':
        if (!c.session) this.host(c, msg, now);
        return;
      case 'join':
        if (!c.session) this.join(c, msg, now);
        return;
      case 'motion': {
        const s = c.session;
        if (!s || c.slot < 0 || !s.phones[c.slot] || Math.abs(msg.t0 - now) > MAX_CLOCK_SKEW_MS) return;
        s.phones[c.slot].sent = true;
        if (!s.host || s.host.transport.backlog > MAX_BACKLOG_BYTES) return;
        s.host.send({ ...msg, slot: c.slot });
        return;
      }
      case 'rec':
        if (c.session?.host === c && c.session.recording !== msg.on) {
          c.session.recording = msg.on;
          this.tellPhones(c.session);
        }
        return;
      case 'bye':
        if (c.session?.host === c) this.end(c.session);
        else c.transport.close(1000, 'bye');
    }
  }

  /** Ends what is too old. Called every few seconds. */
  sweep(): void {
    const now = this.clock();
    for (const s of [...this.sessions.values()]) {
      if (now - s.startedAt > MT_SESSION_MAX_MS || (!s.host && now - s.hostLostAt > MT_HOST_GRACE_MS)) this.end(s);
    }
    for (const c of [...this.clients]) {
      if (!c.session && now - c.connectedAt > MT_IDLE_MS) c.refuse('ENDED', 'No test was started or joined.', MT_CLOSE_REFUSED);
    }
  }

  private host(c: RelayClient, msg: { code?: string; key?: string }, now: number): void {
    let s = msg.code ? this.sessions.get(normalizeCode(msg.code)) : undefined;
    if (msg.code) {
      if (!s || !safeEqual(s.key, msg.key ?? '')) {
        this.refuseCode(c, now);
        return;
      }
      if (s.host) this.replace(s.host);
    } else {
      if (this.sessions.size >= this.maxSessions) {
        c.refuse('BUSY', 'Too many tests are running. Try again later.', MT_CLOSE_REFUSED);
        return;
      }
      let code = this.newCode();
      for (let i = 0; this.sessions.has(code) && i < 20; i++) code = this.newCode();
      s = { code, key: this.newKey(), startedAt: now, host: null, hostLostAt: now, recording: false, phones: [] };
      this.sessions.set(code, s);
    }
    if (!s) return;
    s.host = c;
    c.session = s;
    c.slot = -1;
    c.send({ t: 'hosting', code: s.code, key: s.key, phones: phoneList(s) });
    this.tellPhones(s);
  }

  private join(c: RelayClient, msg: { code: string; name?: string; key?: string; device?: string }, now: number): void {
    const s = this.sessions.get(normalizeCode(msg.code));
    if (!s) {
      this.refuseCode(c, now);
      return;
    }
    let slot = msg.key ? s.phones.findIndex((p) => safeEqual(p.key, msg.key as string)) : -1;
    if (slot < 0) {
      slot = s.phones.findIndex((p) => !p.client && !p.sent);
      if (slot < 0) slot = s.phones.length;
      if (slot >= MT_MAX_PHONES) {
        c.refuse('FULL', 'This test already has all its phones. Start a new one on the filming phone.', MT_CLOSE_REFUSED);
        return;
      }
      s.phones[slot] = { name: sanitizeName(msg.name, defaultName(slot)), device: msg.device ?? '', key: this.newKey(), client: null, sent: false };
    }
    const phone = s.phones[slot];
    if (phone.client) this.replace(phone.client);
    phone.client = c;
    c.session = s;
    c.slot = slot;
    c.send({ t: 'joined', code: s.code, slot, name: phone.name, key: phone.key });
    c.send({ t: 'state', host: s.host !== null, recording: s.recording });
    this.tellHost(s);
  }

  private refuseCode(c: RelayClient, now: number): void {
    if (this.failedJoins.take(now)) c.refuse('NOT_FOUND', 'No test with this code. It may have ended.', MT_CLOSE_REFUSED);
    else c.refuse('BUSY', 'Too many wrong codes. Wait a minute.', MT_CLOSE_REFUSED);
  }

  /** The same place was opened in another window. */
  private replace(old: RelayClient): void {
    old.session = null;
    old.transport.close(MT_CLOSE_REPLACED, 'opened elsewhere');
  }

  private end(s: Session): void {
    this.sessions.delete(s.code);
    for (const c of [s.host, ...s.phones.map((p) => p.client)]) {
      if (!c) continue;
      c.session = null;
      c.refuse('ENDED', 'The test has ended.', MT_CLOSE_ENDED);
    }
    s.host = null;
  }

  private tellHost(s: Session): void {
    s.host?.send({ t: 'phones', phones: phoneList(s) });
  }

  private tellPhones(s: Session): void {
    for (const p of s.phones) p.client?.send({ t: 'state', host: s.host !== null, recording: s.recording });
  }
}

const phoneList = (s: Session): MtPhone[] => s.phones.map((p, slot) => ({ slot, name: p.name, device: p.device, online: p.client !== null }));
const normalizeCode = (code: string): string => code.trim().toUpperCase();

export interface MotionTestServer {
  readonly relay: MotionRelay;
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  start(): void;
  /** Stops the timers and says goodbye; `force` cuts the sockets. */
  close(force?: boolean): void;
}

const SWEEP_MS = 5000;
/** Unsent data per socket. A client that does not read is cut off, as on the game's socket: every message is far smaller than this. */
const MAX_BUFFERED_BYTES = 256 * 1024;

export function createMotionTest(opts: MotionTestOptions = {}): MotionTestServer {
  const relay = new MotionRelay(opts);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MT_MAX_MESSAGE_BYTES, perMessageDeflate: false, clientTracking: true });
  const keepaliveMs = opts.keepaliveMs ?? 15_000;
  const maxBuffered = opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const alive = new WeakSet<WebSocket>();
  const timers: NodeJS.Timeout[] = [];

  function onConnection(ws: WebSocket): void {
    const client = relay.connect({
      send(data) {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > maxBuffered) ws.terminate();
        else ws.send(data);
      },
      close(code, reason) {
        if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
      },
      get backlog() {
        return ws.bufferedAmount;
      },
    });
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('message', (data, isBinary) => relay.message(client, isBinary ? null : String(data)));
    ws.on('close', () => relay.disconnect(client));
    // Oversized or broken frames: ws closes the socket itself. Not logged.
    ws.on('error', () => undefined);
  }

  return {
    relay,
    upgrade(req, socket, head) {
      if (!relay.hasRoom) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      wss.handleUpgrade(req, socket, head, onConnection);
    },
    start() {
      if (timers.length) return;
      timers.push(setInterval(() => relay.sweep(), opts.sweepMs ?? SWEEP_MS));
      if (keepaliveMs > 0) {
        timers.push(
          setInterval(() => {
            for (const ws of wss.clients) {
              if (!alive.delete(ws)) ws.terminate();
              else if (ws.readyState === WebSocket.OPEN) ws.ping();
            }
          }, keepaliveMs),
        );
      }
      for (const t of timers) t.unref();
    },
    close(force = false) {
      for (const t of timers.splice(0)) clearInterval(t);
      for (const ws of wss.clients) {
        if (force) ws.terminate();
        else ws.close(1001, 'Server shutting down');
      }
      wss.close();
    },
  };
}
