// Connection-level protocol handling: routes validated client messages to rooms, owns the
// room registry, room codes, per-connection rate limits and the session <-> player bindings.
// Transport-agnostic (tests drive it with fake transports; app.ts plugs in `ws` sockets).

import {
  MAX_JOIN_FAILURES_PER_MIN,
  MAX_ROOMS,
  MOTION_MAX_BACKLOG_BYTES,
  MSG_BURST,
  MSG_RATE_PER_SEC,
  ROOM_CREATE_BURST,
  ROOM_CREATE_RATE_PER_SEC,
} from '../shared/constants';
import type { ClientMessage, ErrorCode, LeftReason, ServerMessage } from '../shared/protocol';
import { isValidRoomCode, normalizeRoomCode } from '../shared/rules';
import { AddressLimits, type AddressLimitValues } from './addressLimits';
import { cryptoIds, type IdSource } from './ids';
import type { Rng } from '../shared/bonus';
import { Room, type BonusConfig, type RoomCommand, type RoomError, type RoomSink } from './Room';
import { parseClientMessage } from './validate';

/** Minimal view of a client socket. */
export interface ClientTransport {
  /** Send one serialized message (dropped if the socket is not open). */
  send(data: string): void;
  close(code: number, reason: string): void;
  /** Cuts the socket at once, without a closing handshake (absent = close() is used). */
  terminate?(): void;
  /** Bytes not sent yet (absent = unknown, treated as none). */
  readonly backlog?: number;
}

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string, err?: unknown): void;
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export interface RoomManagerOptions {
  clock?: () => number;
  ids?: IdSource;
  maxRooms?: number;
  /** Server-wide `create` token bucket (default ROOM_CREATE_RATE_PER_SEC / ROOM_CREATE_BURST). */
  createRatePerSec?: number;
  createBurst?: number;
  /** Limits per client address (default DEFAULT_ADDRESS_LIMITS). */
  addressLimits?: Partial<AddressLimitValues>;
  logger?: Logger;
  /** Random source of the rooms' bonus schedules / reward rolls (default Math.random). */
  random?: Rng;
  /** Bonus test hooks (only from NEONTAG_TEST_HOOKS=1 server config). */
  bonusConfig?: BonusConfig;
}

/** WebSocket close code sent to a connection whose player resumed elsewhere. */
export const CLOSE_REPLACED = 4000;
/** Standard code "try again later". */
const CLOSE_TRY_AGAIN = 1013;

/** Rooms that are not running are ticked at most this often (expiry of players / empty rooms). */
const IDLE_TICK_MS = 1000;
const JOIN_FAILURE_WINDOW_MS = 60_000;
/** RATE_LIMITED notices for dropped messages are sent at most once per this interval. */
const RATE_NOTICE_INTERVAL_MS = 1000;
/** "Server full" / "room creation throttled" warnings are logged at most once per this interval. */
const CAPACITY_WARN_INTERVAL_MS = 10_000;

/** Per-connection state. */
export class ClientSession {
  entry: RoomEntry | null = null;
  playerId: string | null = null;
  closed = false;
  /** Token bucket (MSG_RATE_PER_SEC refill, MSG_BURST capacity). */
  tokens = MSG_BURST;
  lastRefill: number;
  lastRateNotice = Number.NEGATIVE_INFINITY;
  /** Times of recent failed join / resume attempts. */
  joinFailures: number[] = [];

  constructor(
    readonly id: number,
    readonly transport: ClientTransport,
    now: number,
    /** Groups the connections of one client address (clientAddress.ts); null = unknown. */
    readonly address: string | null = null,
  ) {
    this.lastRefill = now;
  }

  get inRoom(): boolean {
    return this.entry !== null;
  }

  send(msg: ServerMessage): void {
    if (!this.closed) this.transport.send(JSON.stringify(msg));
  }

  sendError(code: ErrorCode, message: string): void {
    this.send({ t: 'error', code, message });
  }
}

/** A room plus the sink that maps its player ids to live sessions. */
class RoomEntry implements RoomSink {
  readonly sessions = new Map<string, ClientSession>();
  /**
   * Connections whose player the host kicked: they may not join this room again. Only as strong as a
   * connection (a reload gets a new one). Not by address: the others on that Wi-Fi may play on.
   */
  readonly kicked = new WeakSet<ClientSession>();
  room!: Room;

  send(playerIds: readonly string[], msg: ServerMessage, droppable = false): void {
    // Serialize once for all recipients.
    let data: string | null = null;
    for (const id of playerIds) {
      const s = this.sessions.get(id);
      if (!s || s.closed) continue;
      if (droppable && (s.transport.backlog ?? 0) > MOTION_MAX_BACKLOG_BYTES) continue;
      data ??= JSON.stringify(msg);
      s.transport.send(data);
    }
  }

  playerRemoved(playerId: string, reason: LeftReason): void {
    const s = this.sessions.get(playerId);
    if (!s) return;
    this.sessions.delete(playerId);
    if (reason === 'kicked') this.kicked.add(s);
    s.entry = null;
    s.playerId = null;
    s.send({ t: 'left', reason });
  }

  bind(session: ClientSession, playerId: string): void {
    session.entry = this;
    session.playerId = playerId;
    this.sessions.set(playerId, session);
  }

  unbind(session: ClientSession): void {
    if (session.playerId !== null && this.sessions.get(session.playerId) === session) {
      this.sessions.delete(session.playerId);
    }
    session.entry = null;
    session.playerId = null;
  }
}

export interface ManagerStats {
  rooms: number;
  players: number;
  connections: number;
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly sessions = new Set<ClientSession>();
  readonly addresses: AddressLimits;
  private readonly clock: () => number;
  private readonly ids: IdSource;
  private readonly maxRooms: number;
  private readonly createRate: number;
  private readonly createBurst: number;
  /** Server-wide token bucket for `create` (a create-then-close flood uses a new connection each time). */
  private createTokens: number;
  private createRefilledAt: number;
  private lastCapacityWarn = Number.NEGATIVE_INFINITY;
  private lastAddressWarn = Number.NEGATIVE_INFINITY;
  private readonly log: Logger;
  private readonly random: Rng | undefined;
  private readonly bonusConfig: BonusConfig | undefined;
  private nextSessionId = 1;
  private lastIdleTick = Number.NEGATIVE_INFINITY;

  constructor(opts: RoomManagerOptions = {}) {
    this.clock = opts.clock ?? Date.now;
    this.ids = opts.ids ?? cryptoIds;
    this.maxRooms = opts.maxRooms ?? MAX_ROOMS;
    this.createRate = opts.createRatePerSec ?? ROOM_CREATE_RATE_PER_SEC;
    this.createBurst = opts.createBurst ?? ROOM_CREATE_BURST;
    this.createTokens = this.createBurst;
    this.createRefilledAt = this.clock();
    this.addresses = new AddressLimits(opts.addressLimits);
    this.log = opts.logger ?? silentLogger;
    this.random = opts.random;
    this.bonusConfig = opts.bonusConfig;
  }

  // -------------------------------------------------------------------------
  // Introspection (healthz, tests)
  // -------------------------------------------------------------------------

  get roomCount(): number {
    return this.rooms.size;
  }

  getRoom(code: string): Room | undefined {
    return this.rooms.get(normalizeRoomCode(code))?.room;
  }

  roomCodes(): string[] {
    return [...this.rooms.keys()];
  }

  stats(): ManagerStats {
    let players = 0;
    for (const e of this.rooms.values()) players += e.room.playerCount;
    return { rooms: this.rooms.size, players, connections: this.sessions.size };
  }

  // -------------------------------------------------------------------------
  // Connection lifecycle
  // -------------------------------------------------------------------------

  connect(transport: ClientTransport, address: string | null = null): ClientSession {
    const session = new ClientSession(this.nextSessionId++, transport, this.clock(), address);
    this.sessions.add(session);
    const surplus = this.addresses.connect(address, session, session.lastRefill);
    if (surplus) {
      this.warnAddress(address, 'too many connections outside a room, closing the oldest', session.lastRefill);
      this.disconnect(surplus);
      // No closing handshake: a client that does not answer it would keep the socket for half a minute.
      if (surplus.transport.terminate) surplus.transport.terminate();
      else surplus.transport.close(CLOSE_TRY_AGAIN, 'Too many connections');
    }
    return session;
  }

  /** The socket closed: the player (if any) keeps their slot for the reconnect grace period. */
  disconnect(session: ClientSession): void {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session);
    this.addresses.disconnect(session.address, session);
    const entry = session.entry;
    const playerId = session.playerId;
    if (!entry || playerId === null) return;
    entry.unbind(session);
    this.guard(() => entry.room.disconnect(playerId), `disconnect in room ${entry.room.code}`);
    this.deleteIfDone(entry);
  }

  /**
   * One incoming frame. `data` is the text payload, or null for a binary frame.
   * Rate-limited first (every frame costs a token), then parsed, validated and dispatched.
   */
  message(session: ClientSession, data: string | null): void {
    if (session.closed) return;
    const now = this.clock();
    if (!this.takeToken(session, now)) return;
    if (data === null) {
      session.sendError('BAD_REQUEST', 'Binary messages are not supported');
      return;
    }
    const parsed = parseClientMessage(data);
    if (!parsed.ok) {
      session.sendError(parsed.code, parsed.message);
      return;
    }
    try {
      this.dispatch(session, parsed.msg, now);
    } catch (e) {
      this.log.error(`Error handling "${parsed.msg.t}"`, e);
      session.sendError('BAD_REQUEST', 'The server could not process this message');
    }
  }

  /**
   * Advances all rooms: running rooms (and rooms holding a throttled snapshot) every call, idle rooms about
   * once per second.
   */
  tick(now: number = this.clock()): void {
    const idle = now - this.lastIdleTick >= IDLE_TICK_MS;
    if (idle) this.lastIdleTick = now;
    this.addresses.sweep(now);
    for (const entry of [...this.rooms.values()]) {
      if (entry.room.running || entry.room.hasPendingBroadcast || idle) this.guard(() => entry.room.tick(now), `tick of room ${entry.room.code}`);
      this.deleteIfDone(entry, now);
    }
  }

  /** Closes every session (server shutdown). */
  closeAll(code: number, reason: string): void {
    for (const s of [...this.sessions]) s.transport.close(code, reason);
  }

  // -------------------------------------------------------------------------
  // Dispatch
  // -------------------------------------------------------------------------

  private dispatch(session: ClientSession, msg: ClientMessage, now: number): void {
    switch (msg.t) {
      case 'ping':
        session.send({ t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: now });
        return;
      case 'create':
        this.create(session, msg.name, msg.v, now);
        return;
      case 'join':
        this.join(session, msg.code, msg.name, msg.v, now);
        return;
      case 'resume':
        this.resume(session, msg.code, msg.playerId, msg.token, msg.v, now);
        return;
      case 'leave': {
        const entry = session.entry;
        const playerId = session.playerId;
        if (!entry || playerId === null) {
          session.sendError('NOT_IN_ROOM', 'You are not in a room');
          return;
        }
        entry.room.leave(playerId); // the sink sends `left{left}` and unbinds the session
        this.deleteIfDone(entry);
        return;
      }
      default:
        this.roomCommand(session, msg);
    }
  }

  private roomCommand(session: ClientSession, msg: RoomCommand): void {
    const entry = session.entry;
    const playerId = session.playerId;
    if (!entry || playerId === null) {
      // The last batches of a player who was just removed are nobody's mistake.
      if (msg.t !== 'motion') session.sendError('NOT_IN_ROOM', 'You are not in a room');
      return;
    }
    const error = entry.room.handle(playerId, msg);
    if (error) session.sendError(error.code, error.message);
    this.deleteIfDone(entry);
  }

  private create(session: ClientSession, name: string, protocol: number, now: number): void {
    if (session.entry) {
      session.sendError('INVALID_STATE', 'Already in a room: leave it first');
      return;
    }
    if (this.rooms.size >= this.maxRooms) {
      this.warnCapacity(now, `server full: ${this.rooms.size} rooms, refusing create`);
      session.sendError('SERVER_FULL', 'The server is full, please try again later');
      return;
    }
    if (this.addressFull(session, now)) return;
    // Before the server-wide bucket: one address must not use it up for everybody.
    if (!this.addresses.takeCreate(session.address, now)) {
      this.warnAddress(session.address, 'too many new rooms', now);
      session.sendError('RATE_LIMITED', 'Too many new rooms from your network, please try again in a moment');
      return;
    }
    if (!this.takeCreateToken(now)) {
      this.warnCapacity(now, 'room creation rate limit reached (possible create flood)');
      session.sendError('RATE_LIMITED', 'Too many new rooms right now, please try again in a moment');
      return;
    }
    const code = this.allocateCode();
    if (code === null) {
      session.sendError('SERVER_FULL', 'No free room code, please try again later');
      return;
    }
    const entry = new RoomEntry();
    entry.room = new Room({
      code,
      clock: this.clock,
      sink: entry,
      ids: this.ids,
      random: this.random,
      bonusConfig: this.bonusConfig,
    });
    this.rooms.set(code, entry);
    const added = entry.room.addPlayer(name, protocol);
    if (!added.ok) {
      // Cannot happen for an empty room; keep the registry clean anyway.
      this.rooms.delete(code);
      session.sendError(added.error.code, added.error.message);
      return;
    }
    entry.bind(session, added.playerId);
    entry.room.sendWelcome(added.playerId);
    this.log.info(`room ${code} created (${this.rooms.size} rooms)`);
  }

  private join(session: ClientSession, rawCode: string, name: string, protocol: number, now: number): void {
    if (session.entry) {
      session.sendError('INVALID_STATE', 'Already in a room: leave it first');
      return;
    }
    if (this.tooManyJoinFailures(session, now)) {
      session.sendError('RATE_LIMITED', 'Too many failed attempts. Wait a minute and try again.');
      return;
    }
    // Counted per address too, so that reconnecting does not give new guesses.
    if (this.addresses.joinBlocked(session.address, now)) {
      this.warnAddress(session.address, 'too many wrong room codes', now);
      session.sendError('RATE_LIMITED', 'Too many failed attempts from your network. Wait a moment and try again.');
      return;
    }
    if (this.addressFull(session, now)) return;
    const code = normalizeRoomCode(rawCode);
    const entry = isValidRoomCode(code) ? this.rooms.get(code) : undefined;
    if (!entry) {
      session.joinFailures.push(now);
      this.addresses.joinFailed(session.address, now);
      session.sendError('ROOM_NOT_FOUND', `Room ${code || '?'} does not exist`);
      return;
    }
    if (entry.kicked.has(session)) {
      // No dedicated error code (protocol unchanged): INVALID_STATE with an explicit message.
      session.sendError('INVALID_STATE', 'The host removed you from this room');
      return;
    }
    const added = entry.room.addPlayer(name, protocol);
    if (!added.ok) {
      session.sendError(added.error.code, added.error.message);
      return;
    }
    entry.bind(session, added.playerId);
    entry.room.sendWelcome(added.playerId);
  }

  private resume(
    session: ClientSession,
    rawCode: string,
    playerId: string,
    token: string,
    protocol: number,
    now: number,
  ): void {
    const code = normalizeRoomCode(rawCode);
    if (session.entry) {
      // Idempotent: a duplicate resume for the slot this connection already holds re-sends `welcome`.
      if (session.entry.room.code === code && session.playerId === playerId && session.entry.room.checkToken(playerId, token)) {
        session.entry.room.sendWelcome(playerId);
      } else {
        session.sendError('INVALID_STATE', 'Already in a room: leave it first');
      }
      return;
    }
    if (this.tooManyJoinFailures(session, now)) {
      session.sendError('RATE_LIMITED', 'Too many failed attempts. Wait a minute and try again.');
      return;
    }
    const entry = isValidRoomCode(code) ? this.rooms.get(code) : undefined;
    if (!entry || !entry.room.checkToken(playerId, token)) {
      // Not counted per address: after a restart every player on a Wi-Fi fails once, and the answer tells nothing about codes.
      session.joinFailures.push(now);
      session.sendError('SESSION_EXPIRED', 'Your session has expired');
      return;
    }
    // The same player still attached through another socket: that socket is replaced.
    const previous = entry.sessions.get(playerId);
    if (previous && previous !== session) {
      entry.unbind(previous);
      previous.send({ t: 'left', reason: 'replaced' });
      previous.transport.close(CLOSE_REPLACED, 'Session resumed on another connection');
    }
    entry.room.reconnect(playerId, protocol);
    entry.bind(session, playerId);
    entry.room.sendWelcome(playerId);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private takeToken(session: ClientSession, now: number): boolean {
    const elapsedSec = Math.max(0, now - session.lastRefill) / 1000;
    session.tokens = Math.min(MSG_BURST, session.tokens + elapsedSec * MSG_RATE_PER_SEC);
    session.lastRefill = now;
    if (session.tokens >= 1) {
      session.tokens -= 1;
      return true;
    }
    if (now - session.lastRateNotice >= RATE_NOTICE_INTERVAL_MS) {
      session.lastRateNotice = now;
      session.sendError('RATE_LIMITED', 'Too many messages: some were dropped');
    }
    return false;
  }

  private takeCreateToken(now: number): boolean {
    const elapsedSec = Math.max(0, now - this.createRefilledAt) / 1000;
    this.createTokens = Math.min(this.createBurst, this.createTokens + elapsedSec * this.createRate);
    this.createRefilledAt = now;
    if (this.createTokens < 1) return false;
    this.createTokens -= 1;
    return true;
  }

  /** Too many players in rooms from this address: says so and returns true. Not asked for `resume`. */
  private addressFull(session: ClientSession, now: number): boolean {
    if (!this.addresses.roomsFull(session.address)) return false;
    this.warnAddress(session.address, 'too many players in rooms', now);
    session.sendError('RATE_LIMITED', 'Too many players from your network, please try again later');
    return true;
  }

  private warnCapacity(now: number, msg: string): void {
    if (now - this.lastCapacityWarn < CAPACITY_WARN_INTERVAL_MS) return;
    this.lastCapacityWarn = now;
    this.log.warn(msg);
  }

  /** An address reached one of its limits: logged without the address, at most once per interval. */
  warnAddress(address: string | null, what: string, now: number = this.clock()): void {
    if (address === null || now - this.lastAddressWarn < CAPACITY_WARN_INTERVAL_MS) return;
    this.lastAddressWarn = now;
    this.log.warn(`client ${this.addresses.tag(address)}: ${what}`);
  }

  private tooManyJoinFailures(session: ClientSession, now: number): boolean {
    session.joinFailures = session.joinFailures.filter((t) => now - t < JOIN_FAILURE_WINDOW_MS);
    return session.joinFailures.length >= MAX_JOIN_FAILURES_PER_MIN;
  }

  private allocateCode(): string | null {
    for (let attempt = 0; attempt < 100; attempt++) {
      const code = this.ids.roomCode();
      if (isValidRoomCode(code) && !this.rooms.has(code)) return code;
    }
    return null;
  }

  private deleteIfDone(entry: RoomEntry, now: number = this.clock()): void {
    if (this.rooms.get(entry.room.code) !== entry || !entry.room.shouldDelete(now)) return;
    this.rooms.delete(entry.room.code);
    // Normally nobody is bound any more (the room is empty or fully disconnected).
    for (const s of [...entry.sessions.values()]) {
      entry.unbind(s);
      s.send({ t: 'left', reason: 'expired' });
    }
    this.log.info(`room ${entry.room.code} deleted (${this.rooms.size} rooms)`);
  }

  private guard(fn: () => void, what: string): void {
    try {
      fn();
    } catch (e) {
      this.log.error(`Error during ${what}`, e);
    }
  }
}

export type { RoomError };
