// Helpers for the server integration tests: a promise-based WebSocket test client, a raw HTTP(S)
// request helper (no URL normalization, no transparent decompression) and a controllable clock.

import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { WebSocket, type ClientOptions } from 'ws';
import type { ServerMessage } from '../../shared/protocol';

export type Msg<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>;

interface Waiter {
  match: (m: ServerMessage) => boolean;
  resolve: (m: ServerMessage) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** WebSocket client that queues incoming messages; `next()` takes the first matching one. */
export class WsTestClient {
  private inbox: ServerMessage[] = [];
  private waiters: Waiter[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(String(data)) as ServerMessage;
      const i = this.waiters.findIndex((w) => w.match(msg));
      if (i >= 0) {
        const [w] = this.waiters.splice(i, 1);
        clearTimeout(w!.timer);
        w!.resolve(msg);
      } else {
        this.inbox.push(msg);
      }
    });
    this.closed = new Promise((resolve) => {
      ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    ws.on('error', () => {
      /* surfaced through `closed` */
    });
  }

  static connect(url: string, opts?: ClientOptions): Promise<WsTestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, opts);
      const client = new WsTestClient(ws);
      ws.once('open', () => resolve(client));
      ws.once('error', reject);
    });
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendRaw(data: string | Buffer, binary = false): void {
    this.ws.send(data, { binary });
  }

  /** Resolves with the first (queued or future) message of type `t` matching `pred`. */
  next<T extends ServerMessage['t']>(t: T, pred: (m: Msg<T>) => boolean = () => true, timeoutMs = 3000): Promise<Msg<T>> {
    const match = (m: ServerMessage): boolean => m.t === t && pred(m as Msg<T>);
    const i = this.inbox.findIndex(match);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0] as Msg<T>);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve: (m) => resolve(m as Msg<T>),
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          reject(new Error(`timed out waiting for "${t}"; queued: ${this.inbox.map((m) => m.t).join(',') || 'none'}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  /** Waits for the next error message and returns its code. */
  async nextError(timeoutMs?: number): Promise<string> {
    return (await this.next('error', () => true, timeoutMs)).code;
  }

  /** Messages received but not consumed yet (optionally only of one type); clears them. */
  drain(t?: ServerMessage['t']): ServerMessage[] {
    const out = t ? this.inbox.filter((m) => m.t === t) : this.inbox.slice();
    this.inbox = t ? this.inbox.filter((m) => m.t !== t) : [];
    return out;
  }

  /** Asserts that no message of type `t` (any type when omitted) arrives within `ms`. */
  async expectSilence(t?: ServerMessage['t'], ms = 150): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    const got = this.inbox.filter((m) => !t || m.t === t);
    if (got.length > 0) throw new Error(`unexpected messages: ${JSON.stringify(got)}`);
  }

  close(): Promise<{ code: number; reason: string }> {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close();
    return this.closed;
  }
}

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** Raw HTTP(S) request: the path is sent verbatim (no dot-segment normalization). */
export function rawRequest(
  port: number,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; tls?: { ca: string } } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const common = { host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers ?? {}, agent: false as const };
    const onResponse = (res: import('node:http').IncomingMessage): void => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    };
    const req = opts.tls
      ? httpsRequest({ ...common, ca: opts.tls.ca, servername: 'localhost' }, onResponse)
      : httpRequest(common, onResponse);
    req.on('error', reject);
    req.end();
  });
}

/** A clock the test moves by hand. */
export function fakeClock(start = Date.now()): { now: number; fn: () => number; advance(ms: number): void } {
  const c = {
    now: start,
    fn: () => c.now,
    advance(ms: number) {
      c.now += ms;
    },
  };
  return c;
}

export const quietLogger = { info() {}, warn() {}, error() {} };
