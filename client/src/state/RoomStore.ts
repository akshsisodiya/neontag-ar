// Client mirror of the server room (SPEC §7.1).
//
// Applies every ServerMessage: `welcome` / `room` replace the snapshot; `shot` / `respawn` patch it (the server
// follows kills and respawns with a full snapshot anyway); `left` clears it. The session {code, playerId, token}
// is persisted (roomSession.ts, ADR-0039) so a reload, a dropped socket or a relaunched app resumes the same slot
// automatically: whenever the connection (re)opens and a session exists, `resume` is sent, after checking that no other
// window is using the slot. The session is cleared on `left` and when a resume is rejected with SESSION_EXPIRED; when the server
// had said that it restarts (CLOSE_SERVER_RESTART), that rejection is reported as 'restarted'.
//
// Snapshots are treated as immutable: every patch creates new room / player objects, so screens may compare
// references to detect changes.

import { CLOSE_SERVER_RESTART, KILL_POINTS, PROTOCOL_VERSION } from '../../../shared/constants';
import type {
  ClientMessage,
  ErrorCode,
  PlayerState,
  RespawnEvent,
  RoomSnapshot,
  ServerMessage,
  ShotEvent,
} from '../../../shared/protocol';
import { isBonusWeaponId, normalizeRoomCode } from '../../../shared/rules';
import type { ActiveBonus, BonusMessage, ConnectionApi, ConnectionStatus, RoomEndReason, RoomStoreApi } from '../types';
import {
  defaultSessionStorage,
  isFirstStart,
  readRelaunch,
  readSession,
  removeRelaunch,
  removeSession,
  writeRelaunch,
  writeSession,
  type KeyValueStorage,
  type SlotLock,
  type StoredSession,
} from './roomSession';

/** While in a room the relaunch copy's time is refreshed at most this often (server messages arrive every 2 s). */
export const RELAUNCH_STAMP_MS = 5_000;
/** How long to wait for a slot another window may be giving up (a reload, an app that is just closing). */
export const SLOT_WAIT_MS = 1_500;

/**
 * Shot event applied to a snapshot (returns a new snapshot; players not involved keep their identity).
 * v2 (ADR-0034): `hit.shield` updates the target's bonus shield (0 = broke), a bonus-weapon shot uses one of the
 * shooter's charges, a kill clears the victim's shield and bonus weapon, and team points follow kills.
 */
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
      const sp = next.special;
      if (sp && isBonusWeaponId(e.weapon) && sp.weapon === e.weapon) {
        const charges = Math.max(0, sp.charges - 1);
        next.special = charges > 0 ? { ...sp, charges } : null;
      }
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
      if (hit.killed) {
        next.shield = null;
        next.special = null;
      } else if (typeof hit.shield === 'number' && next.shield) {
        next.shield = hit.shield > 0 ? { ...next.shield, hp: hit.shield } : null;
      }
    }
    if (next !== p) changed = true;
    return next;
  });
  if (!changed) return room;
  let teamPoints = room.teamPoints ?? null;
  if (teamPoints && hit && hit.killed) {
    const shooter = room.players.find((p) => p.id === e.shooterId);
    if (shooter && (shooter.team === 0 || shooter.team === 1)) {
      teamPoints = shooter.team === 0 ? [teamPoints[0] + KILL_POINTS, teamPoints[1]] : [teamPoints[0], teamPoints[1] + KILL_POINTS];
    }
  }
  return { ...room, players, teamPoints };
}

/** `bonus_claimed` applied to a snapshot: points, claims (a claim is a hit), and the reward (ADR-0034). */
export function applyBonusClaimed(room: RoomSnapshot, m: Extract<ServerMessage, { t: 'bonus_claimed' }>): RoomSnapshot {
  let team: 0 | 1 | null = null;
  let changed = false;
  const players = room.players.map((p): PlayerState => {
    if (p.id !== m.playerId) return p;
    changed = true;
    if (p.team === 0 || p.team === 1) team = p.team;
    const next: PlayerState = { ...p, bonusPoints: m.bonusPoints, bonusClaims: p.bonusClaims + 1, hits: p.hits + 1 };
    const r = m.reward;
    if (r.kind === 'weapon') next.special = { weapon: r.weapon, until: r.until, charges: r.charges };
    else if (r.kind === 'shield') next.shield = { hp: r.hp, max: r.max, until: r.until };
    else next.health = r.health;
    return next;
  });
  if (!changed) return room;
  let teamPoints = room.teamPoints ?? null;
  if (teamPoints && team !== null) {
    teamPoints = team === 0 ? [teamPoints[0] + m.points, teamPoints[1]] : [teamPoints[0], teamPoints[1] + m.points];
  }
  return { ...room, players, teamPoints };
}

/** `reward_end` applied to a snapshot: the player's bonus weapon or shield is gone. */
export function applyRewardEnd(room: RoomSnapshot, m: Extract<ServerMessage, { t: 'reward_end' }>): RoomSnapshot {
  let changed = false;
  const players = room.players.map((p): PlayerState => {
    if (p.id !== m.playerId) return p;
    if (m.kind === 'weapon' ? p.special === null : p.shield === null) return p;
    changed = true;
    return m.kind === 'weapon' ? { ...p, special: null } : { ...p, shield: null };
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
  /** Where the copy for a relaunched app is kept (window.localStorage in the app; default: none). */
  relaunchStorage?: KeyValueStorage | null;
  /** Tells whether another window is using a slot (default: none, then a relaunch never resumes). */
  slotLock?: SlotLock | null;
  /** Room code of the invite link this window was opened with: a relaunch does not go back to another room. */
  inviteCode?: string | null;
}

type RoomRequest = Extract<ClientMessage, { t: 'create' } | { t: 'join' }>;

export class RoomStore implements RoomStoreApi {
  private readonly conn: ConnectionApi;
  private readonly storage: KeyValueStorage | null;
  private readonly relaunchStorage: KeyValueStorage | null;
  private readonly slotLock: SlotLock | null;
  /** This window's stored session is not used before it is clear that no other window has it. */
  private claiming = false;
  /** Date.now() of the last server message while in a room, and the one last written to the relaunch copy. */
  private lastHeardAt = 0;
  private lastStampAt = 0;
  private _room: RoomSnapshot | null = null;
  private _myId: string | null = null;
  private _session: StoredSession | null;
  /** A `resume` was sent and its answer (welcome / error) has not arrived yet. */
  private _resuming = false;
  /** The server closed the connection to restart while we were in a room. */
  private serverRestarted = false;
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
  private readonly bonusListeners = new Set<(m: BonusMessage) => void>();
  /** The local player's active bonus target (ADR-0034): state, so a screen mounted later still sees it. */
  private _myBonus: ActiveBonus | null = null;
  private readonly welcomeListeners = new Set<(info: WelcomeInfo) => void>();
  private readonly leftListeners = new Set<(reason: RoomEndReason) => void>();
  private readonly restartListeners = new Set<() => void>();
  private readonly slotBusyListeners = new Set<(code: string) => void>();
  private readonly errorListeners = new Set<(code: ErrorCode, message: string) => void>();

  constructor(conn: ConnectionApi, opts: RoomStoreOptions = {}) {
    this.conn = conn;
    this.storage = opts.storage === undefined ? defaultSessionStorage() : opts.storage;
    this.relaunchStorage = opts.relaunchStorage ?? null;
    this.slotLock = opts.slotLock ?? null;
    this._session = readSession(this.storage);
    // A window that only reloads never takes a slot it did not have: the window that has it may be reloading too.
    const firstStart = isFirstStart(this.storage);
    if (this._session) {
      if (this.slotLock) void this.claimSlot(this._session, this.slotLock);
    } else if (firstStart) {
      const last = readRelaunch(this.relaunchStorage, Date.now());
      // Without a lock it cannot be told whether the window that stored it is still playing.
      if (last && this.slotLock && (!opts.inviteCode || opts.inviteCode === last.code)) void this.claimRelaunch(last, this.slotLock);
    }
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

  onBonus(cb: (m: BonusMessage) => void): () => void {
    return addListener(this.bonusListeners, cb);
  }

  get myBonus(): ActiveBonus | null {
    return this._myBonus;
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

  /** True while an automatic resume is in flight (or about to be sent). */
  get resuming(): boolean {
    return this._resuming || this.claiming;
  }

  /** True while a create/join is queued or waiting for its answer. */
  get busy(): boolean {
    return this.pending !== null || this.awaitingReply;
  }

  onWelcome(cb: (info: WelcomeInfo) => void): () => void {
    return addListener(this.welcomeListeners, cb);
  }

  /** No longer in the room: server `left`, local leave(), or a resume rejected as expired. */
  onLeft(cb: (reason: RoomEndReason) => void): () => void {
    return addListener(this.leftListeners, cb);
  }

  /** The server restarts while this player is in a room. onLeft('restarted') follows when it is back without the room. */
  onServerRestart(cb: () => void): () => void {
    return addListener(this.restartListeners, cb);
  }

  /** The stored session was not resumed: another window of this browser is using it. */
  onSlotBusy(cb: (code: string) => void): () => void {
    return addListener(this.slotBusyListeners, cb);
  }

  /** The page is being hidden or closed: brings the relaunch copy up to date. */
  stampSession(): void {
    if (!this._myId || !this._session || this.lastHeardAt === 0) return;
    this.lastStampAt = this.lastHeardAt;
    writeRelaunch(this.relaunchStorage, this._session, this.lastHeardAt);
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

  /** A new window: takes over the slot of a closed one. Until that is certain, Home works as if there were none. */
  private async claimRelaunch(last: StoredSession, lock: SlotLock): Promise<void> {
    const claim = await lock.claim(last, SLOT_WAIT_MS);
    if (this._session) return;
    if (this.busy) {
      // The player created or joined a room meanwhile.
      lock.release();
      return;
    }
    if (claim === 'busy') emit(this.slotBusyListeners, last.code);
    if (claim !== 'held') return;
    this._session = last;
    writeSession(this.storage, last);
    if (this.conn.status === 'open') this.handleStatus('open');
    else this.emitChange();
  }

  /** A reload (or a duplicated tab, which starts with a copy of sessionStorage). */
  private async claimSlot(session: StoredSession, lock: SlotLock): Promise<void> {
    this.claiming = true;
    const claim = await lock.claim(session, SLOT_WAIT_MS);
    // Left meanwhile.
    if (this._session !== session) return;
    this.claiming = false;
    if (claim === 'busy') {
      // The relaunch copy stays: it belongs to the window that is playing.
      this._session = null;
      removeSession(this.storage);
      emit(this.slotBusyListeners, session.code);
    }
    if (this.conn.status === 'open') this.handleStatus('open');
    else this.emitChange();
  }

  private request(msg: RoomRequest): void {
    this.pending = msg;
    this.flush();
    this.emitChange();
  }

  /** Sends the queued create/join when possible (socket open, no resume in flight). */
  private flush(): void {
    const msg = this.pending;
    if (!msg || this.conn.status !== 'open' || this.resuming) return;
    if (this.conn.send(msg)) {
      this.pending = null;
      this.awaitingReply = true;
    }
  }

  private handleStatus(s: ConnectionStatus): void {
    if (s === 'open') {
      if (this._session && !this.claiming) {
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
      if (this._session && !this.serverRestarted && this.conn.lastCloseCode === CLOSE_SERVER_RESTART) {
        this.serverRestarted = true;
        emit(this.restartListeners, undefined);
      }
    }
    this.emitChange();
  }

  /** Applies one server message. Public for tests and for replaying messages. */
  apply(msg: ServerMessage): void {
    if (this._myId) {
      this.lastHeardAt = Date.now();
      if (Math.abs(this.lastHeardAt - this.lastStampAt) >= RELAUNCH_STAMP_MS) this.stampSession();
    }
    switch (msg.t) {
      case 'welcome':
        this.applyWelcome(msg.playerId, msg.token, msg.room);
        return;
      case 'room':
        if (!this._myId || !this._room || msg.room.code !== this._room.code) return;
        this._room = msg.room;
        this.dropStaleBonus();
        this.emitChange();
        return;
      case 'shot': {
        if (!this._room) return;
        this._room = applyShot(this._room, msg);
        this.dropStaleBonus();
        emit(this.shotListeners, msg);
        this.emitChange();
        return;
      }
      case 'bonus_spawn':
        if (!this._room || !this._myId) return;
        this._myBonus = { id: msg.id, spawnAt: msg.at, expiresAt: msg.expiresAt };
        this.emitBonus(msg);
        return;
      case 'bonus_end':
        if (this._myBonus && this._myBonus.id === msg.id) this._myBonus = null;
        this.emitBonus(msg);
        return;
      case 'bonus_claimed':
        if (!this._room) return;
        if (msg.playerId === this._myId && this._myBonus && this._myBonus.id === msg.id) this._myBonus = null;
        this._room = applyBonusClaimed(this._room, msg);
        this.emitBonus(msg);
        return;
      case 'reward_end':
        if (!this._room) return;
        this._room = applyRewardEnd(this._room, msg);
        this.emitBonus(msg);
        return;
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
        // 'replaced': the slot lives on in another window, and so does the relaunch copy.
        this.forget(msg.reason === 'replaced');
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
    this.serverRestarted = false;
    this._myId = playerId;
    this._room = room;
    // A resume re-sends an active bonus after the welcome (and a fresh connection never has one).
    this._myBonus = null;
    this._session = { code: room.code, playerId, token };
    writeSession(this.storage, this._session);
    this.lastHeardAt = Date.now();
    this.stampSession();
    void this.slotLock?.claim(this._session, SLOT_WAIT_MS);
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
      const reason = this.serverRestarted ? 'restarted' : 'expired';
      this.forget();
      if (hadRoom) this.emitLeft(reason);
    }
    for (const cb of [...this.errorListeners]) if (this.errorListeners.has(cb)) safeCall(() => cb(code, message));
    this.emitChange();
    // A create/join queued behind the failed resume can go now.
    this.flush();
  }

  private forget(keepRelaunch = false): void {
    if (this._session && !keepRelaunch) removeRelaunch(this.relaunchStorage, this._session);
    this.slotLock?.release();
    this.claiming = false;
    this.serverRestarted = false;
    this.lastHeardAt = 0;
    this._myBonus = null;
    this._room = null;
    this._myId = null;
    this._session = null;
    this._resuming = false;
    removeSession(this.storage);
  }

  /** The bonus target ends with the match phase or the local player's death (the server withdraws it). */
  private dropStaleBonus(): void {
    if (!this._myBonus) return;
    const me = this.me();
    if (!this._room || this._room.phase !== 'playing' || !me || !me.alive) this._myBonus = null;
  }

  private emitBonus(m: BonusMessage): void {
    emit(this.bonusListeners, m);
    this.emitChange();
  }

  private emitLeft(reason: RoomEndReason): void {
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
