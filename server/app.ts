// HTTP(S) + WebSocket server wiring (SPEC §4.1). Creates everything in-process so tests can run a
// real server on port 0: routes /healthz, /ws (upgrade) and static files, drives the room tick
// loop and the WebSocket keepalive. /motion-test/ws is the separate relay of the hidden test page (ADR-0043), /api/ and /auth/ are the
// optional accounts (ADR-0059).

import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { CLOSE_SERVER_RESTART, MAX_MESSAGE_BYTES, SERVER_TICK_MS } from '../shared/constants';
import { MOTION_TEST_WS_PATH } from '../shared/motionTest';
import type { Rng } from '../shared/bonus';
import { ACCOUNTS_OFF, type AccountService } from './account';
import type { IdSource } from './ids';
import { TRUST_NOBODY, resolveClientAddress, type ClientAddress, type ClientAddressConfig } from './clientAddress';
import type { AddressLimitValues } from './addressLimits';
import { createMotionTest, type MotionTestOptions } from './motionTest';
import type { BonusConfig } from './Room';
import { RoomManager, silentLogger, type Logger } from './RoomManager';
import { applySecurityHeaders, createStaticHandler } from './static';

export interface GameServerOptions {
  /** Built client to serve; null / undefined = no static files (API only). */
  staticDir?: string | null;
  /** PEM certificate + key: serve HTTPS / WSS. */
  tls?: { cert: string; key: string } | null;
  /** Server clock (epoch ms). Injectable for tests. */
  clock?: () => number;
  ids?: IdSource;
  logger?: Logger;
  /** Room tick interval (default SERVER_TICK_MS). 0 disables the automatic loop (tests call rooms.tick()). */
  tickMs?: number;
  /** WebSocket protocol ping interval (default 15 s); a client that misses a pong is terminated. 0 disables. */
  keepaliveMs?: number;
  /** Limits and timers of the movement test relay (tests; ADR-0043). */
  motionTest?: MotionTestOptions;
  maxRooms?: number;
  /** How to find the client's address behind a proxy (default: the socket's address; ADR-0046). */
  clientAddress?: ClientAddressConfig;
  addressLimits?: Partial<AddressLimitValues>;
  /** A client whose unsent backlog exceeds this is too slow and gets terminated. */
  maxBufferedBytes?: number;
  /** Random source of bonus schedules / reward rolls (tests). */
  random?: Rng;
  /** Bonus test hooks (server config with NEONTAG_TEST_HOOKS=1 only). */
  bonusConfig?: BonusConfig | null;
  /** Git commit of this build for /healthz; the release workflow waits for it (ADR-0042). */
  commit?: string | null;
  /** Optional sign-in (ADR-0059); null / undefined = switched off. Closed together with the server. */
  accounts?: AccountService | null;
}

export interface GameServer {
  /** Starts listening; resolves with the bound address (port 0 = random free port). */
  listen(port: number, host?: string): Promise<AddressInfo>;
  /** Closes all sockets (CLOSE_SERVER_RESTART) and stops listening. Idempotent. */
  close(): Promise<void>;
  address(): AddressInfo | null;
  readonly rooms: RoomManager;
  readonly secure: boolean;
  /** Underlying Node server. */
  readonly server: Server;
}

export const DEFAULT_KEEPALIVE_MS = 15_000;
const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024;
const SHUTDOWN_GRACE_MS = 1500;

function pathOf(url: string | undefined): string {
  try {
    return new URL(url ?? '/', 'http://localhost').pathname;
  } catch {
    return '';
  }
}

/** `?client` anywhere in the query: /healthz then also describes how the caller's address is seen. */
function asksForClient(url: string | undefined): boolean {
  const query = (url ?? '').split('?')[1] ?? '';
  return new URLSearchParams(query).has('client');
}

function rawToString(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function sendPlain(res: ServerResponse, status: number, text: string, head: boolean, extra: Record<string, string> = {}): void {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(head ? undefined : body);
}

export function createGameServer(opts: GameServerOptions = {}): GameServer {
  const clock = opts.clock ?? Date.now;
  const log = opts.logger ?? silentLogger;
  const tickMs = opts.tickMs ?? SERVER_TICK_MS;
  const keepaliveMs = opts.keepaliveMs ?? DEFAULT_KEEPALIVE_MS;
  const maxBuffered = opts.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const startedAt = clock();
  const rooms = new RoomManager({
    clock,
    ids: opts.ids,
    maxRooms: opts.maxRooms,
    addressLimits: opts.addressLimits,
    logger: log,
    random: opts.random,
    bonusConfig: opts.bonusConfig ?? undefined,
  });
  const serveStatic = opts.staticDir ? createStaticHandler({ root: opts.staticDir }) : null;

  const addressConfig = opts.clientAddress ?? { trust: TRUST_NOBODY, header: null };
  const addressOf = (req: IncomingMessage): ClientAddress => resolveClientAddress(req.socket.remoteAddress, req.headers, addressConfig);

  const accounts = opts.accounts ?? ACCOUNTS_OFF;
  const motionTest = createMotionTest({ clock, keepaliveMs, ...opts.motionTest });

  let closing = false;
  let closePromise: Promise<void> | null = null;
  let tickTimer: NodeJS.Timeout | null = null;
  let keepaliveTimer: NodeJS.Timeout | null = null;

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = pathOf(req.url);
    const method = req.method ?? 'GET';
    const head = method === 'HEAD';
    if (path === '/healthz') {
      if (method !== 'GET' && !head) {
        sendPlain(res, 405, 'Method not allowed', false, { Allow: 'GET, HEAD' });
        return;
      }
      const s = rooms.stats();
      const client = asksForClient(req.url) ? addressOf(req) : null;
      const body = JSON.stringify({
        ok: true,
        rooms: s.rooms,
        players: s.players,
        uptimeSec: Math.max(0, Math.floor((clock() - startedAt) / 1000)),
        commit: opts.commit ?? null,
        // For scripts/check-client-address.mjs. Only about the caller, and never the address itself.
        ...(client && { client: { source: client.source, group: client.key === null ? null : rooms.addresses.tag(client.key) } }),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      res.end(head ? undefined : body);
      return;
    }
    if (path === '/ws' || path === MOTION_TEST_WS_PATH) {
      sendPlain(res, 426, 'This is a WebSocket endpoint: upgrade required', head, { Upgrade: 'websocket' });
      return;
    }
    if (await accounts.handle(req, res, path)) return;
    if (serveStatic) {
      await serveStatic(req, res);
      return;
    }
    sendPlain(res, 404, 'Not found', head);
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    applySecurityHeaders(res);
    handleRequest(req, res).catch((e: unknown) => {
      // Without the query of a sign-in: it carries codes.
      const url = req.url ?? '';
      log.error(`HTTP ${req.method ?? '?'} ${/^\/(auth|api)\//.test(url) ? url.split('?')[0] : url} failed`, e);
      if (!res.headersSent) sendPlain(res, 500, 'Internal server error', false);
      else res.destroy();
    });
  };

  const server: Server = opts.tls
    ? (createHttpsServer({ cert: opts.tls.cert, key: opts.tls.key }, onRequest) as unknown as Server)
    : createHttpServer(onRequest);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    perMessageDeflate: false,
    clientTracking: true,
  });
  /** Sockets that answered the last protocol ping. */
  const alive = new WeakSet<WebSocket>();

  function onConnection(ws: WebSocket, address: string | null): void {
    const session = rooms.connect({
      send(data) {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > maxBuffered) {
          log.warn('terminating a client that does not read its messages');
          ws.terminate();
          return;
        }
        ws.send(data);
      },
      close(code, reason) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code, reason);
      },
      terminate: () => ws.terminate(),
      get backlog() {
        return ws.bufferedAmount;
      },
    }, address);
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('message', (data, isBinary) => rooms.message(session, isBinary ? null : rawToString(data)));
    ws.on('close', () => rooms.disconnect(session));
    // Protocol errors (oversized frame, invalid UTF-8, ...): ws closes the socket itself.
    ws.on('error', (e) => log.warn(`websocket error: ${e.message}`));
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, headBuf: Buffer) => {
    socket.on('error', () => socket.destroy());
    const path = pathOf(req.url);
    if (closing || (path !== '/ws' && path !== MOTION_TEST_WS_PATH)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (socket.destroyed) return;
    const address = addressOf(req).key;
    if (path === '/ws') {
      // Never refused here: a player coming back into a match must get through (RoomManager.connect makes room).
      wss.handleUpgrade(req, socket, headBuf, (ws) => onConnection(ws, address));
      return;
    }
    const release = rooms.addresses.connectTest(address, clock());
    if (!release) {
      rooms.warnAddress(address, 'too many movement test connections');
      socket.end('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    socket.once('close', release);
    motionTest.upgrade(req, socket, headBuf);
  });

  server.on('clientError', (_e, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  function startTimers(): void {
    if (tickMs > 0 && !tickTimer) {
      tickTimer = setInterval(() => rooms.tick(), tickMs);
      tickTimer.unref();
    }
    if (keepaliveMs > 0 && !keepaliveTimer) {
      keepaliveTimer = setInterval(() => {
        for (const ws of wss.clients) {
          if (!alive.has(ws)) {
            ws.terminate(); // missed the previous ping
            continue;
          }
          alive.delete(ws);
          if (ws.readyState === WebSocket.OPEN) ws.ping();
        }
      }, keepaliveMs);
      keepaliveTimer.unref();
    }
  }

  function stopTimers(): void {
    if (tickTimer) clearInterval(tickTimer);
    if (keepaliveTimer) clearInterval(keepaliveTimer);
    tickTimer = null;
    keepaliveTimer = null;
  }

  return {
    rooms,
    server,
    secure: Boolean(opts.tls),

    listen(port: number, host?: string): Promise<AddressInfo> {
      return new Promise((resolve, reject) => {
        const onError = (e: Error): void => {
          server.off('listening', onListening);
          reject(e);
        };
        const onListening = (): void => {
          server.off('error', onError);
          startTimers();
          motionTest.start();
          resolve(server.address() as AddressInfo);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
    },

    address(): AddressInfo | null {
      const a = server.address();
      return a !== null && typeof a === 'object' ? a : null;
    },

    close(): Promise<void> {
      if (closePromise) return closePromise;
      closing = true;
      stopTimers();
      closePromise = new Promise<void>((resolve) => {
        for (const ws of wss.clients) ws.close(CLOSE_SERVER_RESTART, 'Server is updating');
        motionTest.close();
        // Clients that do not complete the closing handshake in time are cut off.
        const force = setTimeout(() => {
          for (const ws of wss.clients) ws.terminate();
          motionTest.close(true);
          server.closeAllConnections();
        }, SHUTDOWN_GRACE_MS);
        force.unref();
        wss.close();
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        server.closeIdleConnections();
      }).then(() => accounts.close());
      return closePromise;
    },
  };
}
