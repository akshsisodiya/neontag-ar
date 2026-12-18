// Client mirror of the server room (SPEC §7.1).
//
// Applies every ServerMessage: `welcome` / `room` replace the snapshot; `shot` / `respawn` patch it (the server
// follows kills and respawns with a full snapshot anyway); `left` clears it. The session {code, playerId, token}
// is persisted in sessionStorage so a reload (or a dropped socket) resumes the same slot automatically: whenever
// the connection (re)opens and a session exists, `resume` is sent. The session is cleared on `left` and when a
// resume is rejected with SESSION_EXPIRED.
//
// Snapshots are treated as immutable: every patch creates new room / player objects, so screens may compare
// references to detect changes.

import { PROTOCOL_VERSION } from '../../../shared/constants';
import type {
  ClientMessage,
  ErrorCode,
  LeftReason,
  PlayerState,
  RespawnEvent,
  RoomSnapshot,
  ServerMessage,
  ShotEvent,
} from '../../../shared/protocol';
import { isValidRoomCode, normalizeRoomCode } from '../../../shared/rules';
import type { ConnectionApi, ConnectionStatus, RoomStoreApi } from '../types';

export const SESSION_STORAGE_KEY = 'neontag.session';

export interface StoredSession {
  code: string;
  playerId: string;
  token: string;
}

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultSessionStorage(): KeyValueStorage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    // Storage blocked (privacy mode, sandboxed iframe).
    return null;
  }
}

function isShortString(x: unknown, max: number): x is string {
  return typeof x === 'string' && x.length > 0 && x.length <= max;
}

/** Reads and validates the stored session (null when missing or malformed). */
export function readSession(storage: KeyValueStorage | null): StoredSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return null;
    const { code, playerId, token } = v as Record<string, unknown>;
    if (typeof code !== 'string' || !isValidRoomCode(code)) return null;
    if (!isShortString(playerId, 128) || !isShortString(token, 512)) return null;
    return { code, playerId, token };
  } catch {
    return null;
  }
}

export function writeSession(storage: KeyValueStorage | null, session: StoredSession): void {
  try {
    storage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Quota / blocked storage: resume after a reload will not work, everything else does.
  }
}

export function removeSession(storage: KeyValueStorage | null): void {
  try {
    storage?.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing stored either.
  }
}

/** Shot event applied to a snapshot (returns a new snapshot; players not involved keep their identity). */
export function applyShot(room: RoomSnapshot, e: ShotEvent): RoomSnapshot {
  const hit = e.hit;
  let changed = false;
  const players = room.players.map((p): PlayerState => {
    let next = p;
    if (p.id === e.shooterId) {
      next = {
        ...next,
        shots: next.shots + 1,
        hits: next.hits + (hit ? 1 : 0),
        headshots: next.headshots + (hit && hit.zone === 'head' ? 1 : 0),
        kills: next.kills + (hit && hit.killed ? 1 : 0),
      };
    }
    if (hit && p.id === hit.targetId) {
      next = {
        ...next,
        health: Math.max(0, hit.health),
        alive: hit.killed ? false : next.alive,
        deaths: next.deaths + (hit.killed ? 1 : 0),
        // Same rule as the server; the snapshot that follows a kill carries the authoritative value.
        respawnAt: hit.killed ? e.at + room.settings.respawnSec * 1000 : next.respawnAt,
        protectedUntil: hit.killed ? null : next.protectedUntil,
      };
    }
    if (next !== p) changed = true;
    return next;
  });
  return changed ? { ...room, players } : room;
}

/** Respawn event applied to a snapshot. */
export function applyRespawn(room: RoomSnapshot, e: RespawnEvent): RoomSnapshot {
  let changed = false;
  const players = room.players.map((p): PlayerState => {
    if (p.id !== e.playerId) return p;
    changed = true;
    return { ...p, alive: true, health: e.health, protectedUntil: e.protectedUntil, respawnAt: null };
  });
  return changed ? { ...room, players } : room;
}

export interface WelcomeInfo {
  /** True when the welcome answered an automatic `resume` (reload / reconnect). */
  resumed: boolean;
}

export interface RoomStoreOptions {
  /** Where the session is persisted (default: window.sessionStorage; null disables persistence). */
  storage?: KeyValueStorage | null;
}

type RoomRequest = Extract<ClientMessage, { t: 'create' } | { t: 'join' }>;

export class RoomStore implements RoomStoreApi {
  private readonly conn: ConnectionApi;
  private readonly storage: KeyValueStorage | null;
  private _room: RoomSnapshot | null = null;
  private _myId: string | null = null;
  private _session: StoredSession | null;
  /** A `resume` was sent and its answer (welcome / error) has not arrived yet. */
  private _resuming = false;
  /** create/join waiting for the socket to open. */
  private pending: RoomRequest | null = null;
  /** create/join sent, waiting for welcome / error. */
  private awaitingReply = false;
  /**
   * leave() was called while a resume was in flight: the resume's answer (welcome or error) is stale and is
   * consumed silently. The server answers in order, so it is the next welcome / error to arrive.
   */
  private discardResumeReply = false;
  /** That stale resume was rejected, so the server answers our `leave` with NOT_IN_ROOM: consume it too. */
  private discardNotInRoom = false;

  private readonly changeListeners = new Set<() => void>();
  private readonly shotListeners = new Set<(e: ShotEvent) => void>();
  private readonly respawnListeners = new Set<(e: RespawnEvent) => void>();
  private readonly welcomeListeners = new Set<(info: WelcomeInfo) => void>();
  private readonly leftListeners = new Set<(reason: LeftReason) => void>();
  private readonly errorListeners = new Set<(code: ErrorCode, message: string) => void>();

  constructor(conn: ConnectionApi, opts: RoomStoreOptions = {}) {
    this.conn = conn;
    this.storage = opts.storage === undefined ? defaultSessionStorage() : opts.storage;
    this._session = readSession(this.storage);
    conn.onMessage((msg) => this.apply(msg));
    conn.onStatus((s) => this.handleStatus(s));
    if (conn.status === 'open') this.handleStatus('open');
  }

  // ---------------------------------------------------------------------------------------------------------
  // RoomStoreApi
  // ---------------------------------------------------------------------------------------------------------

  get room(): RoomSnapshot | null {
    return this._room;
  }

  get myId(): string | null {
    return this._myId;
  }

  me(): PlayerState | null {
    return this._myId ? (this.player(this._myId) ?? null) : null;
  }

  player(id: string): PlayerState | undefined {
    const players = this._room?.players;
    if (!players) return undefined;
    for (const p of players) if (p.id === id) return p;
    return undefined;
  }

  isHost(): boolean {
    return this._myId !== null && this._room !== null && this._room.hostId === this._myId;
  }

  subscribe(cb: () => void): () => void {
    return addListener(this.changeListeners, cb);
  }

  onShot(cb: (e: ShotEvent) => void): () => void {
    return addListener(this.shotListeners, cb);
  }

  onRespawn(cb: (e: RespawnEvent) => void): () => void {
    return addListener(this.respawnListeners, cb);
  }

  serverNow(): number {
    return this.conn.serverNow();
  }

  // ---------------------------------------------------------------------------------------------------------
  // Extras used by the app shell
  // ---------------------------------------------------------------------------------------------------------

  /** The persisted session (set while in a room or while a resume is possible). */
  get session(): StoredSession | null {
    return this._session;
  }

  /** True while an automatic resume is in flight. */
  get resuming(): boolean {
    return this._resuming;
  }

  /** True while a create/join is queued or waiting for its answer. */
  get busy(): boolean {
    return this.pending !== null || this.awaitingReply;
  }

  onWelcome(cb: (info: WelcomeInfo) => void): () => void {
    return addListener(this.welcomeListeners, cb);
  }

  /** No longer in the room: server `left`, local leave(), or a resume rejected as expired. */
  onLeft(cb: (reason: LeftReason) => void): () => void {
    return addListener(this.leftListeners, cb);
  }

  onError(cb: (code: ErrorCode, message: string) => void): () => void {
    return addListener(this.errorListeners, cb);
  }

  /** Creates a room (sent as soon as the socket is open). */
  create(name: string): void {
    this.request({ t: 'create', v: PROTOCOL_VERSION, name });
  }

  /** Joins a room by code (normalized; sent as soon as the socket is open). */
  join(code: string, name: string): void {
    this.request({ t: 'join', v: PROTOCOL_VERSION, code: normalizeRoomCode(code), name });
  }

  /** Drops a create/join that is still waiting for the socket. */
  cancelRequest(): void {
    if (!this.pending) return;
    this.pending = null;
    this.emitChange();
  }

  /**
   * Leaves the room for good: tells the server (when connected) and forgets the session and room right away,
   * so an offline leave never resumes later. Returns whether the message was sent.
   */
  leave(): boolean {
    const wasInRoom = this._myId !== null || this._session !== null || this._resuming;
    // Not in a room: nothing to tell the server (it would answer NOT_IN_ROOM).
    const sent = wasInRoom && this.conn.send({ t: 'leave' });
    if (this._resuming && sent) this.discardResumeReply = true;
    this.pending = null;
    this.awaitingReply = false;
    this.forget();
    if (wasInRoom) {
      this.emitLeft('left');
      this.emitChange();
    }
    return sent;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Message handling
  // ---------------------------------------------------------------------------------------------------------

  private request(msg: RoomRequest): void {
    this.pending = msg;
    this.flush();
    this.emitChange();
  }

  /** Sends the queued create/join when possible (socket open, no resume in flight). */
  private flush(): void {
    const msg = this.pending;
    if (!msg || this.conn.status !== 'open' || this._resuming) return;
    if (this.conn.send(msg)) {
      this.pending = null;
      this.awaitingReply = true;
    }
  }

  private handleStatus(s: ConnectionStatus): void {
    if (s === 'open') {
      if (this._session) {
        const { code, playerId, token } = this._session;
        this._resuming = this.conn.send({ t: 'resume', v: PROTOCOL_VERSION, code, playerId, token });
      }
      this.flush();
    } else {
      // Whatever was in flight is lost with the socket; resume is re-sent on the next open.
      this._resuming = false;
      this.awaitingReply = false;
      this.discardResumeReply = false;
      this.discardNotInRoom = false;
    }
    this.emitChange();
  }

  /** Applies one server message. Public for tests and for replaying messages. */
  apply(msg: ServerMessage): void {
    switch (msg.t) {
      case 'welcome':
        this.applyWelcome(msg.playerId, msg.token, msg.room);
        return;
      case 'room':
        if (!this._myId || !this._room || msg.room.code !== this._room.code) return;
        this._room = msg.room;
        this.emitChange();
        return;
      case 'shot': {
        if (!this._room) return;
        this._room = applyShot(this._room, msg);
        emit(this.shotListeners, msg);
        this.emitChange();
        return;
      }
      case 'respawn': {
        if (!this._room) return;
        this._room = applyRespawn(this._room, msg);
        emit(this.respawnListeners, msg);
        this.emitChange();
        return;
      }
      case 'error':
        this.applyError(msg.code, msg.message);
        return;
      case 'left': {
        // Already left locally (leave() was called): the server's confirmation changes nothing.
        if (!this._myId && !this._session) return;
        this.forget();
        this.emitLeft(msg.reason);
        this.emitChange();
        return;
      }
      case 'pong':
        return;
    }
  }

  private applyWelcome(playerId: string, token: string, room: RoomSnapshot): void {
    if (this.discardResumeReply) {
      // Answer to a resume sent before leave(): the server processes our `leave` right after it.
      // A create/join sent after leave() is still outstanding: awaitingReply stays as it is.
      this.discardResumeReply = false;
      this._resuming = false;
      this.emitChange();
      return;
    }
    this.discardNotInRoom = false;
    const resumed = this._resuming;
    this._resuming = false;
    this.awaitingReply = false;
    this.pending = null;
    this._myId = playerId;
    this._room = room;
    this._session = { code: room.code, playerId, token };
    writeSession(this.storage, this._session);
    this.emitChange();
    emit(this.welcomeListeners, { resumed });
  }

  private applyError(code: ErrorCode, message: string): void {
    if (this.discardResumeReply) {
      // The abandoned resume was rejected (SESSION_EXPIRED, RATE_LIMITED, ...): nothing to undo, the store
      // already forgot the room. Without this the flag would stay set and swallow the welcome of the
      // player's next create/join (SRV-3). Our `leave` then finds no room: its NOT_IN_ROOM is stale too.
      this.discardResumeReply = false;
      this.discardNotInRoom = true;
      return;
    }
    if (this.discardNotInRoom && code === 'NOT_IN_ROOM') {
      this.discardNotInRoom = false;
      return;
    }
    const wasResuming = this._resuming;
    if (wasResuming) {
      this._resuming = false;
    } else {
      this.awaitingReply = false;
    }
    if (code === 'SESSION_EXPIRED' && (wasResuming || this._session)) {
      const hadRoom = this._myId !== null || this._session !== null;
      this.forget();
      if (hadRoom) this.emitLeft('expired');
    }
    for (const cb of [...this.errorListeners]) if (this.errorListeners.has(cb)) safeCall(() => cb(code, message));
    this.emitChange();
    // A create/join queued behind the failed resume can go now.
    this.flush();
  }

  private forget(): void {
    this._room = null;
    this._myId = null;
    this._session = null;
    this._resuming = false;
    removeSession(this.storage);
  }

  private emitLeft(reason: LeftReason): void {
    emit(this.leftListeners, reason);
  }

  private emitChange(): void {
    for (const cb of [...this.changeListeners]) if (this.changeListeners.has(cb)) safeCall(cb);
  }
}

function addListener<T>(set: Set<T>, cb: T): () => void {
  set.add(cb);
  return () => {
    set.delete(cb);
  };
}

/** Calls every listener; one unsubscribed by an earlier listener during this emit is skipped. */
function emit<T>(set: Set<(v: T) => void>, value: T): void {
  for (const cb of [...set]) if (set.has(cb)) safeCall(() => cb(value));
}

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error('[neontag] store listener failed', err);
  }
}
