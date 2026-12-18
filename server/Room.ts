// One game room: players, lobby, match rules and shot validation (SPEC §4.2, §4.3).
//
// Pure game logic: no sockets and no timers. Time comes from an injected clock (message handlers)
// or the explicit `now` passed to tick(); outbound messages go through the injected RoomSink.

import {
  COUNTDOWN_MS,
  DEFAULT_SETTINGS,
  EMPTY_ROOM_TTL_MS,
  LONELY_ROOM_TTL_MS,
  MAX_PLAYERS,
  MIN_PLAYERS_TO_START,
  PLAYER_UPDATE_INTERVAL_MS,
  RECONNECT_GRACE_MS,
  SPAWN_PROTECTION_MS,
  type GameSettings,
  type HitZone,
  type TeamId,
  type WeaponId,
} from '../shared/constants';
import type {
  BlockReason,
  BodyAnchor,
  ClientMessage,
  EndReason,
  ErrorCode,
  LeftReason,
  MatchResults,
  Phase,
  PlayerState,
  RoomSnapshot,
  ServerMessage,
  ShotClaim,
  ShotEvent,
} from '../shared/protocol';
import {
  balancedTeams,
  clampAnchor,
  computeDamage,
  computeResults,
  createShotBucket,
  defaultPlayerName,
  firstFreeColor,
  isHitZone,
  isValidSettingsPatch,
  isValidSignature,
  isValidSwatch,
  isWeaponId,
  pickTeam,
  resetShotBucket,
  sanitizeName,
  takeShotToken,
  uniqueName,
  type ShotBucket,
} from '../shared/rules';
import { safeEqual, type IdSource } from './ids';

export interface RoomError {
  code: ErrorCode;
  message: string;
}

/** Where a room's outbound traffic goes (implemented by the RoomManager on top of the sockets). */
export interface RoomSink {
  /** Deliver `msg` to these players' connections; players without a connection are skipped. */
  send(playerIds: readonly string[], msg: ServerMessage): void;
  /**
   * A player was removed from the room (left / kicked / expired). The sink detaches their
   * connection (if any) and tells it `left{reason}`. Called before the room broadcasts the new snapshot.
   */
  playerRemoved(playerId: string, reason: LeftReason): void;
}

export interface RoomOptions {
  code: string;
  clock: () => number;
  sink: RoomSink;
  ids: Pick<IdSource, 'playerId' | 'token'>;
  settings?: GameSettings;
}

/** Messages handled by Room.handle (everything that requires being in the room). */
export type RoomCommand = Exclude<ClientMessage, { t: 'create' | 'join' | 'resume' | 'ping' | 'leave' }>;

export type AddPlayerResult = { ok: true; playerId: string; token: string } | { ok: false; error: RoomError };

interface PlayerRecord {
  /** Public state, sent as-is in snapshots. */
  state: PlayerState;
  token: string;
  /**
   * Shot rate limit (token bucket, ADR-0019). Not touched by death / respawn: it simply refills while the
   * player is dead. Reset to full at match start.
   */
  shotBucket: ShotBucket;
  /** When the connection dropped (null while connected). */
  disconnectedAt: number | null;
  /** Server time of the last snapshot broadcast this player triggered with name/ready/team/signature. */
  lastUpdateAt: number;
}

/** Signature values are stored with 4 decimals: plenty for colour histograms, ~3x smaller snapshots. */
const SIGNATURE_PRECISION = 1e4;

const err = (code: ErrorCode, message: string): RoomError => ({ code, message });

export class Room {
  readonly code: string;
  readonly createdAt: number;

  private readonly clock: () => number;
  private readonly sink: RoomSink;
  private readonly ids: Pick<IdSource, 'playerId' | 'token'>;
  /** Insertion order = join order. */
  private readonly records = new Map<string, PlayerRecord>();

  private _hostId: string | null = null;
  private _phase: Phase = 'lobby';
  private _phaseEndsAt: number | null = null;
  private _settings: GameSettings;
  private _teamScores: [number, number] | null = null;
  private _results: MatchResults | null = null;
  /** Since when nobody is connected (null while someone is). */
  private emptySince: number | null = null;
  /** At some point the room had two or more players (else it gets the short LONELY_ROOM_TTL_MS). */
  private everHadCompany = false;
  /** A throttled player update is not broadcast yet (tick() flushes it). */
  private broadcastPending = false;
  /** Server time of the last `room` snapshot broadcast. */
  private lastBroadcastAt = Number.NEGATIVE_INFINITY;

  constructor(opts: RoomOptions) {
    this.code = opts.code;
    this.clock = opts.clock;
    this.sink = opts.sink;
    this.ids = opts.ids;
    this._settings = { ...(opts.settings ?? DEFAULT_SETTINGS) };
    this.createdAt = this.clock();
    this.emptySince = this.createdAt;
  }

  // -------------------------------------------------------------------------
  // Read access
  // -------------------------------------------------------------------------

  get phase(): Phase {
    return this._phase;
  }
  get hostId(): string | null {
    return this._hostId;
  }
  get phaseEndsAt(): number | null {
    return this._phaseEndsAt;
  }
  get settings(): Readonly<GameSettings> {
    return this._settings;
  }
  get teamScores(): readonly [number, number] | null {
    return this._teamScores;
  }
  get results(): MatchResults | null {
    return this._results;
  }
  /** Countdown or playing: the room needs the fast game-loop tick. */
  get running(): boolean {
    return this._phase === 'countdown' || this._phase === 'playing';
  }
  /** A throttled player update waits for tick(): the room wants the fast tick until it is sent. */
  get hasPendingBroadcast(): boolean {
    return this.broadcastPending;
  }
  get playerCount(): number {
    return this.records.size;
  }
  get connectedCount(): number {
    let n = 0;
    for (const r of this.records.values()) if (r.state.connected) n++;
    return n;
  }
  hasPlayer(id: string): boolean {
    return this.records.has(id);
  }
  player(id: string): Readonly<PlayerState> | undefined {
    return this.records.get(id)?.state;
  }
  /** Players in join order (live objects: do not mutate). */
  players(): readonly Readonly<PlayerState>[] {
    return [...this.records.values()].map((r) => r.state);
  }

  /**
   * True when the room should be deleted: no players at all, or nobody connected for EMPTY_ROOM_TTL_MS —
   * or only LONELY_ROOM_TTL_MS for a room that never had a second player (a creator who disconnected alone,
   * e.g. a create-then-close flood; ADR-0017). The disconnected creator's resume then gets SESSION_EXPIRED.
   */
  shouldDelete(now: number): boolean {
    if (this.records.size === 0) return true;
    if (this.emptySince === null) return false;
    return now - this.emptySince >= (this.everHadCompany ? EMPTY_ROOM_TTL_MS : LONELY_ROOM_TTL_MS);
  }

  snapshot(now: number = this.clock()): RoomSnapshot {
    const players: PlayerState[] = [];
    for (const r of this.records.values()) players.push({ ...r.state });
    return {
      code: this.code,
      hostId: this._hostId ?? '',
      phase: this._phase,
      phaseEndsAt: this._phaseEndsAt,
      settings: { ...this._settings },
      players,
      teamScores: this._teamScores ? [this._teamScores[0], this._teamScores[1]] : null,
      results: this._results,
      serverNow: now,
    };
  }

  // -------------------------------------------------------------------------
  // Membership
  // -------------------------------------------------------------------------

  /**
   * Adds a connected player (name sanitized + made unique, first free colour, smaller team in teams
   * mode). Joining mid-match spawns alive with full health and spawn protection. Sends nothing:
   * the caller binds the connection and then calls sendWelcome().
   */
  addPlayer(rawName: unknown): AddPlayerResult {
    if (this.records.size >= MAX_PLAYERS) return { ok: false, error: err('ROOM_FULL', 'This room is full') };
    const now = this.clock();
    let id = this.ids.playerId();
    while (this.records.has(id)) id = this.ids.playerId();
    const token = this.ids.token();
    const names = this.namesExcept(null);
    const name = uniqueName(sanitizeName(rawName, defaultPlayerName(names)), names);
    const state: PlayerState = {
      id,
      name,
      color: firstFreeColor([...this.records.values()].map((r) => r.state.color)),
      team: this._settings.mode === 'teams' ? pickTeam([...this.records.values()].map((r) => r.state.team)) : null,
      connected: true,
      ready: false,
      health: this._settings.maxHealth,
      alive: true,
      respawnAt: null,
      protectedUntil: this._phase === 'playing' ? now + SPAWN_PROTECTION_MS : null,
      kills: 0,
      deaths: 0,
      shots: 0,
      hits: 0,
      headshots: 0,
      signature: null,
      swatch: null,
      joinedAt: now,
    };
    this.records.set(id, {
      state,
      token,
      shotBucket: createShotBucket(),
      disconnectedAt: null,
      lastUpdateAt: Number.NEGATIVE_INFINITY,
    });
    this.emptySince = null;
    if (this.records.size >= 2) this.everHadCompany = true;
    this.ensureHost();
    return { ok: true, playerId: id, token };
  }

  /** `welcome` to the (newly bound) player, `room` snapshot to everyone else. */
  sendWelcome(playerId: string): void {
    const rec = this.records.get(playerId);
    if (!rec) return;
    this.sink.send([playerId], { t: 'welcome', playerId, token: rec.token, room: this.snapshot() });
    this.broadcastRoom(playerId);
  }

  /** Constant-time check of a resume token. */
  checkToken(playerId: string, token: string): boolean {
    const rec = this.records.get(playerId);
    return rec !== undefined && safeEqual(rec.token, token);
  }

  /** Marks a player connected again after `resume` (caller verified the token and binds the socket). */
  reconnect(playerId: string): boolean {
    const rec = this.records.get(playerId);
    if (!rec) return false;
    rec.state.connected = true;
    rec.disconnectedAt = null;
    this.emptySince = null;
    this.ensureHost();
    return true;
  }

  /** The player's connection dropped: keep the slot for RECONNECT_GRACE_MS. */
  disconnect(playerId: string): void {
    const rec = this.records.get(playerId);
    if (!rec || !rec.state.connected) return;
    const now = this.clock();
    rec.state.connected = false;
    rec.state.ready = false;
    rec.disconnectedAt = now;
    this.ensureHost();
    if (this.connectedCount === 0) this.emptySince = now;
    this.broadcastRoom();
  }

  /** `leave`: removed immediately (the leaver receives `left{left}` through the sink). */
  leave(playerId: string): void {
    if (!this.records.has(playerId)) return;
    this.removePlayer(playerId, 'left');
    this.broadcastRoom();
  }

  // -------------------------------------------------------------------------
  // In-room commands
  // -------------------------------------------------------------------------

  /** Applies a validated command from `playerId`. Returns an error for the sender only, or null. */
  handle(playerId: string, msg: RoomCommand): RoomError | null {
    const rec = this.records.get(playerId);
    if (!rec) return err('NOT_IN_ROOM', 'You are not in this room');
    switch (msg.t) {
      case 'name':
        return this.setName(rec, msg.name);
      case 'ready':
        return this.setReady(rec, msg.ready);
      case 'team':
        return this.setTeam(rec, msg.team);
      case 'signature':
        return this.setSignature(rec, msg.signature, msg.swatch);
      case 'settings':
        return this.applySettings(rec, msg.settings);
      case 'start':
        return this.start(rec);
      case 'end':
        return this.endByHost(rec);
      case 'lobby':
        return this.backToLobby(rec);
      case 'kick':
        return this.kick(rec, msg.playerId);
      case 'shot':
        this.shot(rec, msg.seq, msg.weapon, msg.hit);
        return null;
      default: {
        const unknownMsg: never = msg;
        return err('BAD_REQUEST', `Unsupported message ${(unknownMsg as { t?: unknown }).t as string}`);
      }
    }
  }

  private setName(rec: PlayerRecord, raw: unknown): RoomError | null {
    // An empty / invisible new name keeps the current one.
    const name = uniqueName(sanitizeName(raw, rec.state.name), this.namesExcept(rec.state.id));
    if (name !== rec.state.name) {
      rec.state.name = name;
      this.broadcastPlayerUpdate(rec);
    }
    return null;
  }

  private setReady(rec: PlayerRecord, ready: unknown): RoomError | null {
    if (typeof ready !== 'boolean') return err('BAD_REQUEST', '"ready" must be a boolean');
    if (this._phase !== 'lobby') return err('INVALID_STATE', 'Ready can only be changed in the lobby');
    if (rec.state.ready !== ready) {
      rec.state.ready = ready;
      this.broadcastPlayerUpdate(rec);
    }
    return null;
  }

  private setTeam(rec: PlayerRecord, team: unknown): RoomError | null {
    if (team !== 0 && team !== 1) return err('BAD_REQUEST', '"team" must be 0 or 1');
    if (this._phase !== 'lobby') return err('INVALID_STATE', 'Teams can only be changed in the lobby');
    if (this._settings.mode !== 'teams') return err('INVALID_STATE', 'The room is not in teams mode');
    if (rec.state.team !== team) {
      rec.state.team = team;
      this.broadcastPlayerUpdate(rec);
    }
    return null;
  }

  private setSignature(rec: PlayerRecord, signature: unknown, swatch: unknown): RoomError | null {
    if (signature !== null && !isValidSignature(signature)) {
      return err('BAD_REQUEST', 'Invalid outfit signature');
    }
    if (swatch !== null && !isValidSwatch(swatch)) return err('BAD_REQUEST', 'Invalid swatch colour');
    const rounded =
      signature === null ? null : signature.map((x) => Math.round(x * SIGNATURE_PRECISION) / SIGNATURE_PRECISION);
    // Unchanged (e.g. re-sent after a resume): nothing to tell the others.
    if (swatch === rec.state.swatch && sameSignature(rounded, rec.state.signature)) return null;
    rec.state.signature = rounded;
    rec.state.swatch = swatch;
    this.broadcastPlayerUpdate(rec);
    return null;
  }

  private applySettings(rec: PlayerRecord, patch: unknown): RoomError | null {
    if (rec.state.id !== this._hostId) return err('NOT_HOST', 'Only the host can change the settings');
    if (this._phase !== 'lobby') return err('INVALID_STATE', 'Settings can only be changed in the lobby');
    if (!isValidSettingsPatch(patch)) return err('BAD_REQUEST', 'Unknown setting or value not allowed');
    const prevMode = this._settings.mode;
    const next = { ...this._settings, ...patch };
    // Nothing changed: no snapshot (the host's own updates are throttled like a player's, see below).
    if ((Object.keys(next) as (keyof GameSettings)[]).every((k) => next[k] === this._settings[k])) return null;
    this._settings = next;
    if (this._settings.mode !== prevMode) {
      if (this._settings.mode === 'teams') this.balanceTeams();
      else for (const r of this.records.values()) r.state.team = null;
    }
    // Lobby health follows the configured maximum so the player list shows the right numbers.
    for (const r of this.records.values()) r.state.health = this._settings.maxHealth;
    this.broadcastPlayerUpdate(rec);
    return null;
  }

  private start(rec: PlayerRecord): RoomError | null {
    if (rec.state.id !== this._hostId) return err('NOT_HOST', 'Only the host can start the match');
    if (this._phase !== 'lobby') return err('INVALID_STATE', 'The match has already started');
    if (this.connectedCount < MIN_PLAYERS_TO_START) {
      return err('INVALID_STATE', `At least ${MIN_PLAYERS_TO_START} connected players are needed to start`);
    }
    const now = this.clock();
    const teams = this._settings.mode === 'teams';
    if (teams) {
      let red = 0;
      let blue = 0;
      let unassigned = 0;
      for (const r of this.records.values()) {
        if (r.state.team === 0) red++;
        else if (r.state.team === 1) blue++;
        else unassigned++;
      }
      if (red === 0 || blue === 0) this.balanceTeams();
      else if (unassigned > 0) {
        for (const r of this.records.values()) {
          if (r.state.team === null) r.state.team = pickTeam(this.players().map((p) => p.team));
        }
      }
    }
    for (const r of this.records.values()) {
      const p = r.state;
      p.health = this._settings.maxHealth;
      p.alive = true;
      p.kills = 0;
      p.deaths = 0;
      p.shots = 0;
      p.hits = 0;
      p.headshots = 0;
      p.protectedUntil = null;
      p.respawnAt = null;
      resetShotBucket(r.shotBucket);
    }
    this._results = null;
    this._teamScores = teams ? [0, 0] : null;
    this._phase = 'countdown';
    this._phaseEndsAt = now + COUNTDOWN_MS;
    this.broadcastRoom();
    return null;
  }

  private endByHost(rec: PlayerRecord): RoomError | null {
    if (rec.state.id !== this._hostId) return err('NOT_HOST', 'Only the host can end the match');
    if (!this.running) return err('INVALID_STATE', 'No match is running');
    this.end('host_ended', this.clock());
    return null;
  }

  private backToLobby(rec: PlayerRecord): RoomError | null {
    if (rec.state.id !== this._hostId) return err('NOT_HOST', 'Only the host can return to the lobby');
    if (this._phase !== 'ended') return err('INVALID_STATE', 'The match has not ended');
    this._phase = 'lobby';
    this._phaseEndsAt = null;
    this._teamScores = null;
    // Results stay visible until the next start. Everybody is "alive" again in the lobby.
    for (const r of this.records.values()) {
      r.state.ready = false;
      r.state.alive = true;
      r.state.health = this._settings.maxHealth;
      r.state.respawnAt = null;
      r.state.protectedUntil = null;
    }
    this.broadcastRoom();
    return null;
  }

  private kick(rec: PlayerRecord, targetId: unknown): RoomError | null {
    if (rec.state.id !== this._hostId) return err('NOT_HOST', 'Only the host can remove players');
    if (this._phase !== 'lobby') return err('INVALID_STATE', 'Players can only be removed in the lobby');
    if (typeof targetId !== 'string' || !this.records.has(targetId)) return err('BAD_REQUEST', 'No such player');
    if (targetId === rec.state.id) return err('BAD_REQUEST', 'You cannot remove yourself');
    this.removePlayer(targetId, 'kicked');
    this.broadcastRoom();
    return null;
  }

  // -------------------------------------------------------------------------
  // Shots
  // -------------------------------------------------------------------------

  private shot(shooter: PlayerRecord, seq: number, weapon: WeaponId, claim: ShotClaim | null): void {
    // Shots outside the match, from dead players, unknown weapons or too fast are dropped silently.
    if (this._phase !== 'playing' || !shooter.state.alive || !isWeaponId(weapon)) return;
    const now = this.clock();
    if (!takeShotToken(shooter.shotBucket, weapon, now)) return;
    shooter.state.shots++;

    const event: ShotEvent = { t: 'shot', shooterId: shooter.state.id, weapon, seq, at: now, hit: null, blocked: null };
    let killed = false;
    let killLimitReached = false;

    if (claim !== null) {
      const anchor = clampAnchor(claim.anchor);
      const zone: HitZone | null = isHitZone(claim.zone) ? claim.zone : null;
      const target = typeof claim.targetId === 'string' ? this.records.get(claim.targetId) : undefined;
      const block = (targetId: string, reason: BlockReason, a: BodyAnchor | null): void => {
        event.blocked = { targetId, reason, anchor: a };
      };
      if (!target || target === shooter || zone === null) {
        block(String(claim.targetId), 'unknown_target', anchor);
      } else if (!target.state.alive) {
        block(target.state.id, 'dead', anchor);
      } else if (!target.state.connected) {
        block(target.state.id, 'disconnected', anchor);
      } else if (
        this._settings.mode === 'teams' &&
        target.state.team !== null &&
        target.state.team === shooter.state.team
      ) {
        block(target.state.id, 'friendly', anchor);
      } else if (target.state.protectedUntil !== null && target.state.protectedUntil > now) {
        block(target.state.id, 'protected', anchor);
      } else {
        const damage = computeDamage(weapon, zone);
        const t = target.state;
        t.health = Math.max(0, t.health - damage);
        shooter.state.hits++;
        if (zone === 'head') shooter.state.headshots++;
        if (t.health === 0) {
          killed = true;
          t.alive = false;
          t.deaths++;
          t.respawnAt = now + this._settings.respawnSec * 1000;
          t.protectedUntil = null;
          shooter.state.kills++;
          killLimitReached = this.registerKill(shooter.state);
        }
        event.hit = { targetId: t.id, zone, damage, health: t.health, killed, anchor };
      }
    }

    this.broadcast(event);
    if (killLimitReached) this.end('kill_limit', now);
    else if (killed) this.broadcastRoom();
  }

  /** Updates team scores; returns true when the kill limit is reached. */
  private registerKill(shooter: PlayerState): boolean {
    const limit = this._settings.killLimit;
    if (this._settings.mode === 'teams') {
      if (this._teamScores && (shooter.team === 0 || shooter.team === 1)) {
        this._teamScores[shooter.team]++;
        return limit > 0 && this._teamScores[shooter.team] >= limit;
      }
      return false;
    }
    return limit > 0 && shooter.kills >= limit;
  }

  // -------------------------------------------------------------------------
  // Game loop
  // -------------------------------------------------------------------------

  /**
   * Advances the room to time `now`: countdown -> playing, due respawns, match timer, expiry of
   * disconnected players and the "not enough players" rule. Called every SERVER_TICK_MS while
   * running and about once per second otherwise.
   */
  tick(now: number): void {
    let dirty = false;

    if (this._phase === 'countdown' && this._phaseEndsAt !== null && now >= this._phaseEndsAt) {
      this._phase = 'playing';
      this._phaseEndsAt = now + this._settings.durationSec * 1000;
      dirty = true;
    }

    if (this._phase === 'playing') {
      for (const r of this.records.values()) {
        const p = r.state;
        if (!p.alive && p.respawnAt !== null && now >= p.respawnAt) {
          p.alive = true;
          p.health = this._settings.maxHealth;
          p.respawnAt = null;
          p.protectedUntil = now + SPAWN_PROTECTION_MS;
          this.broadcast({ t: 'respawn', playerId: p.id, health: p.health, protectedUntil: p.protectedUntil, at: now });
          dirty = true;
        } else if (p.protectedUntil !== null && p.protectedUntil <= now) {
          // Expired protection is cleared silently (clients compare against server time anyway).
          p.protectedUntil = null;
        }
      }
      if (this._phaseEndsAt !== null && now >= this._phaseEndsAt) {
        this.end('time', now);
        dirty = false;
      }
    }

    for (const r of [...this.records.values()]) {
      if (!r.state.connected && r.disconnectedAt !== null && now - r.disconnectedAt >= RECONNECT_GRACE_MS) {
        this.removePlayer(r.state.id, 'expired');
        dirty = true;
      }
    }

    if (this.running && this.records.size < MIN_PLAYERS_TO_START) {
      this.end('not_enough_players', now);
      dirty = false;
    }

    // A throttled player update (see broadcastPlayerUpdate) goes out once the interval has passed.
    if (dirty || (this.broadcastPending && now - this.lastBroadcastAt >= PLAYER_UPDATE_INTERVAL_MS)) {
      this.broadcastRoom();
    }
  }

  private end(reason: EndReason, now: number): void {
    this._phase = 'ended';
    this._phaseEndsAt = null;
    this._results = computeResults(this.players(), this._settings.mode, reason, now, this._teamScores);
    this.broadcastRoom();
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private removePlayer(playerId: string, reason: LeftReason): void {
    if (!this.records.delete(playerId)) return;
    this.sink.playerRemoved(playerId, reason);
    this.ensureHost();
    if (this.connectedCount === 0 && this.emptySince === null) this.emptySince = this.clock();
  }

  /**
   * Keeps a valid host: the current one while connected, otherwise the earliest-joined connected
   * player, otherwise (nobody connected) the earliest-joined player at all.
   */
  private ensureHost(): void {
    const current = this._hostId !== null ? this.records.get(this._hostId) : undefined;
    if (current?.state.connected) return;
    let first: PlayerRecord | undefined;
    for (const r of this.records.values()) {
      first ??= r;
      if (r.state.connected) {
        this._hostId = r.state.id;
        return;
      }
    }
    this._hostId = first ? first.state.id : null;
  }

  /** Alternating teams in join order (red, blue, red, ...). */
  private balanceTeams(): void {
    const teams = balancedTeams(this.records.size);
    let i = 0;
    for (const r of this.records.values()) r.state.team = teams[i++] as TeamId;
  }

  private namesExcept(playerId: string | null): string[] {
    const out: string[] = [];
    for (const r of this.records.values()) if (r.state.id !== playerId) out.push(r.state.name);
    return out;
  }

  private connectedIds(except?: string): string[] {
    const out: string[] = [];
    for (const r of this.records.values()) if (r.state.connected && r.state.id !== except) out.push(r.state.id);
    return out;
  }

  private broadcast(msg: ServerMessage, except?: string): void {
    const ids = this.connectedIds(except);
    if (ids.length > 0) this.sink.send(ids, msg);
  }

  private broadcastRoom(except?: string): void {
    // Every snapshot carries the full state, so it also delivers any throttled player update.
    this.broadcastPending = false;
    this.lastBroadcastAt = this.clock();
    this.broadcast({ t: 'room', room: this.snapshot() }, except);
  }

  /**
   * Snapshot after a player's own name / ready / team / signature change. Each of these is a full snapshot to
   * every peer, so one (modified) client could otherwise make the room broadcast at the message rate limit
   * (40/s). The change is applied at once; the broadcast happens right away at most once per
   * PLAYER_UPDATE_INTERVAL_MS per player, otherwise tick() sends one coalesced snapshot later (ADR-0018).
   */
  private broadcastPlayerUpdate(rec: PlayerRecord): void {
    const now = this.clock();
    if (now - rec.lastUpdateAt >= PLAYER_UPDATE_INTERVAL_MS) {
      rec.lastUpdateAt = now;
      this.broadcastRoom();
    } else {
      this.broadcastPending = true;
    }
  }
}

function sameSignature(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
