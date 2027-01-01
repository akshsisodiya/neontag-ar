// One game room: players, lobby, match rules and shot validation (SPEC §4.2, §4.3).
//
// Pure game logic: no sockets and no timers. Time comes from an injected clock (message handlers)
// or the explicit `now` passed to tick(); outbound messages go through the injected RoomSink.

import {
  absorbDamage,
  applyHeal,
  bonusDelay,
  claimCheck,
  rewardWeights,
  rollReward,
  shieldHpFor,
  standingFraction,
  type ActiveBonusRecord,
  type BonusDelayKind,
  type Rng,
} from '../shared/bonus';
import {
  BONUS_AFTER_RESPAWN_MS,
  BONUS_AFTER_RESUME_MS,
  BONUS_CLAIM_GRACE_MS,
  BONUS_LIFETIME_MS,
  BONUS_NO_SPAWN_LAST_MS,
  BONUS_POINTS,
  BONUS_PROTOCOL_VERSION,
  BONUS_WEAPONS,
  COUNTDOWN_MS,
  DEFAULT_SETTINGS,
  KILL_POINTS,
  EMPTY_ROOM_TTL_MS,
  LONELY_ROOM_TTL_MS,
  MAX_PLAYERS,
  MIN_PLAYERS_TO_START,
  MOTION_MAX_AGE_MS,
  MOTION_MAX_AHEAD_MS,
  MOTION_MAX_PENDING,
  MOTION_MSG_BURST,
  MOTION_MSG_RATE,
  MOTION_OK_BATCHES,
  MOTION_PROTOCOL_VERSION,
  MOTION_SILENT_MS,
  MOTION_STATE_INTERVAL_MS,
  PLAYER_UPDATE_INTERVAL_MS,
  PROTOCOL_VERSION,
  RECONNECT_GRACE_MS,
  SHIELD_MS,
  SPAWN_PROTECTION_MS,
  type AnyWeaponId,
  type GameSettings,
  type HitZone,
  type RewardKind,
  type TeamId,
} from '../shared/constants';
import { MOTION_BATCH_MS, type MotionBatch } from '../shared/motionWire';
import type {
  BlockReason,
  BodyAnchor,
  ClientMessage,
  EndReason,
  ErrorCode,
  LeftReason,
  MatchResults,
  MotionReport,
  Phase,
  PlayerMotion,
  PlayerState,
  Reward,
  RewardEndReason,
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
  firstFreeLook,
  isAnyWeaponId,
  isBonusWeaponId,
  isHitZone,
  isValidLook,
  isValidSettingsPatch,
  isValidOutfit,
  isValidSignature,
  isValidSwatch,
  limitReached,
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
  /**
   * Deliver `msg` to these players' connections; players without a connection are skipped. `droppable`: skip those
   * who are behind with reading as well.
   */
  send(playerIds: readonly string[], msg: ServerMessage, droppable?: boolean): void;
  /**
   * A player was removed from the room (left / kicked / expired). The sink detaches their
   * connection (if any) and tells it `left{reason}`. Called before the room broadcasts the new snapshot.
   */
  playerRemoved(playerId: string, reason: LeftReason): void;
}

/**
 * Test hooks for bonus targets (server config, only with NEONTAG_TEST_HOOKS=1; never in production).
 * firstMs / intervalMs replace the random 'first' / 'next' delays; forceReward replaces the reward roll (a list
 * is cycled per player: the n-th claim of a match gets entry n mod length).
 */
export interface BonusConfig {
  firstMs?: number;
  intervalMs?: number;
  forceReward?: RewardKind | readonly RewardKind[];
}

export interface RoomOptions {
  code: string;
  clock: () => number;
  sink: RoomSink;
  ids: Pick<IdSource, 'playerId' | 'token'>;
  settings?: GameSettings;
  /** Random source for bonus schedules and reward rolls (default Math.random). */
  random?: Rng;
  bonusConfig?: BonusConfig;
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
  /** The player's private bonus target (ADR-0034), else null. */
  bonus: ActiveBonusRecord | null;
  /** When the next bonus target is due (null = not scheduled yet). */
  nextBonusAt: number | null;
  /** No bonus target spawns before this (respawn / resume gate). */
  bonusEarliestAt: number;
  /** Delay used when the schedule is (re)started: 'next' for mid-match joiners and protocol changes. */
  scheduleKind: BonusDelayKind;
  motion: MotionRecord;
}

/** Movement of one player's phone. Batches stay here only until the next `motions` message. */
interface MotionRecord {
  pending: MotionBatch[];
  tokens: number;
  refilledAt: number;
  /** Accepted batches in a row (without a gap of MOTION_SILENT_MS). */
  streak: number;
  /** Last accepted batch, or when batches began to be expected (match start, reconnect). */
  heardAt: number;
  /** What PlayerState.motion should become; applied at most once per MOTION_STATE_INTERVAL_MS. */
  wanted: MotionReport;
  changedAt: number;
}

/** A queued reward_end, broadcast after the shot event. */
interface RewardEndNote {
  playerId: string;
  kind: 'weapon' | 'shield';
  reason: RewardEndReason;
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
  private readonly random: Rng;
  private readonly bonusConfig: BonusConfig;
  /** Last bonus target id handed out (per room, never reset). */
  private bonusSeq = 0;
  /** Insertion order = join order. */
  private readonly records = new Map<string, PlayerRecord>();

  private _hostId: string | null = null;
  private _phase: Phase = 'lobby';
  private _phaseEndsAt: number | null = null;
  private _settings: GameSettings;
  private _teamScores: [number, number] | null = null;
  /** Team points during a teams match with bonuses (ADR-0034), else null. */
  private _teamPoints: [number, number] | null = null;
  private _results: MatchResults | null = null;
  /** Since when nobody is connected (null while someone is). */
  private emptySince: number | null = null;
  /** At some point the room had two or more players (else it gets the short LONELY_ROOM_TTL_MS). */
  private everHadCompany = false;
  /** A throttled player update is not broadcast yet (tick() flushes it). */
  private broadcastPending = false;
  /** Server time of the last `room` snapshot broadcast. */
  private lastBroadcastAt = Number.NEGATIVE_INFINITY;
  /** When the next `motions` message is due. */
  private nextMotionsAt = 0;

  constructor(opts: RoomOptions) {
    this.code = opts.code;
    this.clock = opts.clock;
    this.sink = opts.sink;
    this.ids = opts.ids;
    this.random = opts.random ?? Math.random;
    this.bonusConfig = { ...opts.bonusConfig };
    this._settings = { ...DEFAULT_SETTINGS, ...opts.settings };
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
  get teamPoints(): readonly [number, number] | null {
    return this._teamPoints;
  }
  /** A player's active bonus target (tests / introspection). */
  activeBonus(id: string): Readonly<ActiveBonusRecord> | null {
    return this.records.get(id)?.bonus ?? null;
  }
  /** When a player's next bonus target is due, or null (tests / introspection). */
  nextBonusAt(id: string): number | null {
    return this.records.get(id)?.nextBonusAt ?? null;
  }
  get results(): MatchResults | null {
    return this._results;
  }
  /** Countdown or playing: the room needs the fast game-loop tick. */
  get running(): boolean {
    return this._phase === 'countdown' || this._phase === 'playing';
  }
  /** Phone movement is passed on: match running, strangers may be around. */
  private get relaysMotion(): boolean {
    return this.running && this._settings.place === 'public';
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
    for (const r of this.records.values()) {
      const s = r.state;
      players.push({
        ...s,
        shield: s.shield ? { ...s.shield } : null,
        special: s.special ? { ...s.special } : null,
      });
    }
    return {
      code: this.code,
      hostId: this._hostId ?? '',
      phase: this._phase,
      phaseEndsAt: this._phaseEndsAt,
      settings: { ...this._settings },
      players,
      teamScores: this._teamScores ? [this._teamScores[0], this._teamScores[1]] : null,
      teamPoints: this._teamPoints ? [this._teamPoints[0], this._teamPoints[1]] : null,
      results: this._results,
      serverNow: now,
    };
  }

  // -------------------------------------------------------------------------
  // Membership
  // -------------------------------------------------------------------------

  /**
   * Adds a connected player (name sanitized + made unique, first free colour, smaller team in teams
   * mode). Joining mid-match spawns alive with full health and spawn protection (and gets the 'next' bonus
   * delay, never an immediate bonus). `protocol` = the connection's protocol version; a protocol-1 creator
   * starts the room with bonuses off (ADR-0034). Sends nothing:
   * the caller binds the connection and then calls sendWelcome().
   */
  addPlayer(rawName: unknown, protocol: number = PROTOCOL_VERSION): AddPlayerResult {
    if (this.records.size >= MAX_PLAYERS) return { ok: false, error: err('ROOM_FULL', 'This room is full') };
    const now = this.clock();
    let id = this.ids.playerId();
    while (this.records.has(id)) id = this.ids.playerId();
    const token = this.ids.token();
    const names = this.namesExcept(null);
    const name = uniqueName(sanitizeName(rawName, defaultPlayerName(names)), names);
    if (this.records.size === 0 && protocol < BONUS_PROTOCOL_VERSION && this._settings.bonuses) {
      // The creator's (protocol-1) lobby has no bonuses control and shows kill-based rules: start with bonuses
      // off so the rules everyone plays by match what the host sees (ADR-0034).
      this._settings = { ...this._settings, bonuses: false };
    }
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
      outfit: null,
      swatch: null,
      joinedAt: now,
      protocol,
      bonusPoints: 0,
      bonusClaims: 0,
      shield: null,
      special: null,
      motion: 'none',
      look: firstFreeLook([...this.records.values()].map((r) => r.state.look)),
    };
    this.records.set(id, {
      state,
      token,
      shotBucket: createShotBucket(),
      disconnectedAt: null,
      lastUpdateAt: Number.NEGATIVE_INFINITY,
      bonus: null,
      nextBonusAt: null,
      bonusEarliestAt: 0,
      scheduleKind: this._phase === 'playing' ? 'next' : 'first',
      motion: {
        pending: [],
        tokens: MOTION_MSG_BURST,
        refilledAt: now,
        streak: 0,
        heardAt: now,
        wanted: 'none',
        changedAt: Number.NEGATIVE_INFINITY,
      },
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
    // Only on an idempotent duplicate resume of the same live connection can a bonus still be active:
    // re-send it so the client (which may have reset its state) can show it again.
    const b = rec.bonus;
    if (b && rec.state.protocol >= BONUS_PROTOCOL_VERSION) {
      this.sink.send([playerId], { t: 'bonus_spawn', id: b.id, at: b.spawnedAt, expiresAt: b.expiresAt });
    }
    this.broadcastRoom(playerId);
  }

  /** Constant-time check of a resume token. */
  checkToken(playerId: string, token: string): boolean {
    const rec = this.records.get(playerId);
    return rec !== undefined && safeEqual(rec.token, token);
  }

  /**
   * Marks a player connected again after `resume` (caller verified the token and binds the socket).
   * `protocol` = the new connection's protocol (a reload may have brought a different build).
   * Bonus targets: an active one is withdrawn (the camera restarts), the next one waits at least
   * BONUS_AFTER_RESUME_MS; a protocol change restarts the schedule with the 'next' delay. A downgrade below
   * BONUS_PROTOCOL_VERSION also takes the shield and the bonus weapon (that client can neither see nor use them);
   * the welcome / room snapshots that follow show it to everyone.
   */
  reconnect(playerId: string, protocol: number = PROTOCOL_VERSION): boolean {
    const rec = this.records.get(playerId);
    if (!rec) return false;
    const now = this.clock();
    if (protocol !== rec.state.protocol) {
      rec.state.protocol = protocol;
      if (protocol < BONUS_PROTOCOL_VERSION) {
        rec.state.shield = null;
        rec.state.special = null;
      }
      rec.bonus = null;
      rec.nextBonusAt = null;
      rec.scheduleKind = 'next';
    } else if (rec.bonus) {
      // The previous socket was replaced without a disconnect: nobody saw an end message, nothing to send.
      rec.bonus = null;
      if (this._phase === 'playing') rec.nextBonusAt = now + this.delayFor(rec, 'next');
    }
    if (protocol < MOTION_PROTOCOL_VERSION) rec.motion.wanted = rec.state.motion = 'none';
    this.expectMotion(rec, now);
    rec.bonusEarliestAt = now + BONUS_AFTER_RESUME_MS;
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
    rec.motion.pending = [];
    if (rec.bonus) {
      // Withdrawn without a message (the owner is gone); rewards keep their clocks running.
      rec.bonus = null;
      rec.nextBonusAt = now + this.delayFor(rec, 'next');
    }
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
        return this.setName(rec, msg.name, msg.look);
      case 'ready':
        return this.setReady(rec, msg.ready, msg.motion);
      case 'team':
        return this.setTeam(rec, msg.team);
      case 'signature':
        return this.setSignature(rec, msg.signature, msg.swatch, msg.outfit ?? null);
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
        this.shot(rec, msg.seq, msg.weapon, msg.hit, msg.bonus);
        return null;
      case 'motion':
        this.addMotion(rec, msg);
        return null;
      default: {
        const unknownMsg: never = msg;
        return err('BAD_REQUEST', `Unsupported message ${(unknownMsg as { t?: unknown }).t as string}`);
      }
    }
  }

  private setName(rec: PlayerRecord, raw: unknown, look?: number): RoomError | null {
    if (look !== undefined && !isValidLook(look)) return err('BAD_REQUEST', 'Unknown look');
    // An empty / invisible new name keeps the current one.
    const name = uniqueName(sanitizeName(raw, rec.state.name), this.namesExcept(rec.state.id));
    const nextLook = look ?? rec.state.look;
    if (name !== rec.state.name || nextLook !== rec.state.look) {
      rec.state.name = name;
      rec.state.look = nextLook;
      this.broadcastPlayerUpdate(rec);
    }
    return null;
  }

  private setReady(rec: PlayerRecord, ready: unknown, motion?: boolean): RoomError | null {
    if (typeof ready !== 'boolean') return err('BAD_REQUEST', '"ready" must be a boolean');
    // A phone's report about its sensors can cross the host's Start. Nobody asked for anything, so there is nothing to complain about.
    if (this._phase !== 'lobby') return motion !== undefined ? null : err('INVALID_STATE', 'Ready can only be changed in the lobby');
    if (motion !== undefined) rec.motion.wanted = motion ? 'ok' : 'none';
    const motionChanged = this.applyMotionState(rec, this.clock());
    if (rec.state.ready !== ready || motionChanged) {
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

  private setSignature(rec: PlayerRecord, signature: unknown, swatch: unknown, outfit: unknown): RoomError | null {
    if (signature !== null && !isValidSignature(signature)) {
      return err('BAD_REQUEST', 'Invalid outfit signature');
    }
    if (swatch !== null && !isValidSwatch(swatch)) return err('BAD_REQUEST', 'Invalid swatch colour');
    if (outfit !== null && !isValidOutfit(outfit)) return err('BAD_REQUEST', 'Invalid outfit description');
    // It belongs to the signature: older clients compare that one.
    const described = signature === null ? null : outfit;
    const rounded =
      signature === null ? null : signature.map((x) => Math.round(x * SIGNATURE_PRECISION) / SIGNATURE_PRECISION);
    // Unchanged (e.g. re-sent after a resume): nothing to tell the others.
    if (swatch === rec.state.swatch && described === rec.state.outfit && sameSignature(rounded, rec.state.signature)) return null;
    rec.state.signature = rounded;
    rec.state.outfit = described;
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
      p.bonusPoints = 0;
      p.bonusClaims = 0;
      p.shield = null;
      p.special = null;
      resetShotBucket(r.shotBucket);
      this.resetBonusSchedule(r);
      this.expectMotion(r, now);
    }
    this.nextMotionsAt = now + MOTION_BATCH_MS;
    this._results = null;
    this._teamScores = teams ? [0, 0] : null;
    this._teamPoints = teams && this._settings.bonuses ? [0, 0] : null;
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
    this._teamPoints = null;
    // Results stay visible until the next start. Everybody is "alive" again in the lobby.
    for (const r of this.records.values()) {
      this.clearBonusState(r);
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

  private shot(
    shooter: PlayerRecord,
    seq: number,
    weapon: AnyWeaponId,
    claim: ShotClaim | null,
    bonusId: number | undefined,
  ): void {
    // Shots outside the match, from dead players, unknown weapons or too fast are dropped silently.
    if (this._phase !== 'playing' || !shooter.state.alive || !isAnyWeaponId(weapon)) return;
    const now = this.clock();
    const sp = shooter.state;
    const rewardEnds: RewardEndNote[] = [];
    /** A victim whose bonus target the kill withdrew (bonus_end goes out after the shot event). */
    let withdrawn: { rec: PlayerRecord; id: number } | null = null;
    // A bonus weapon fires only while held (with charges, until its time + grace). Dropped before the rate
    // check so a forged bonus-weapon shot costs no token.
    if (isBonusWeaponId(weapon)) {
      const special = sp.special;
      if (!special || special.weapon !== weapon || special.charges <= 0 || now > special.until + BONUS_CLAIM_GRACE_MS) return;
    }
    if (!takeShotToken(shooter.shotBucket, weapon, now)) return;
    sp.shots++;
    if (isBonusWeaponId(weapon) && sp.special) {
      sp.special.charges--;
      if (sp.special.charges <= 0) {
        sp.special = null;
        rewardEnds.push({ playerId: sp.id, kind: 'weapon', reason: 'depleted' });
      }
    }

    const event: ShotEvent = { t: 'shot', shooterId: sp.id, weapon, seq, at: now, hit: null, blocked: null };
    let killed = false;
    let limitHit = false;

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
        target.state.team === sp.team
      ) {
        block(target.state.id, 'friendly', anchor);
      } else if (target.state.protectedUntil !== null && target.state.protectedUntil > now) {
        block(target.state.id, 'protected', anchor);
      } else {
        const t = target.state;
        let damage = computeDamage(weapon, zone);
        let shielded: number | undefined;
        let shieldLeft: number | undefined;
        // The bonus shield absorbs first (spawn protection above takes precedence), overflow reaches health.
        if (t.shield && now < t.shield.until) {
          const a = absorbDamage(t.shield.hp, damage);
          shielded = a.shielded;
          shieldLeft = a.shieldLeft;
          damage = a.toHealth;
          if (a.shieldLeft <= 0) {
            t.shield = null;
            rewardEnds.push({ playerId: t.id, kind: 'shield', reason: 'depleted' });
          } else {
            t.shield.hp = a.shieldLeft;
          }
        }
        t.health = Math.max(0, t.health - damage);
        sp.hits++;
        if (zone === 'head') sp.headshots++;
        if (t.health === 0) {
          killed = true;
          t.alive = false;
          t.deaths++;
          t.respawnAt = now + this._settings.respawnSec * 1000;
          t.protectedUntil = null;
          // Death takes the rewards (no reward_end: clients clear them on hit.killed) and the active bonus.
          t.shield = null;
          t.special = null;
          // A shield that just broke on the killing shot is implied by the kill as well.
          for (let i = rewardEnds.length - 1; i >= 0; i--) if (rewardEnds[i]!.playerId === t.id) rewardEnds.splice(i, 1);
          if (target.bonus) {
            const id = target.bonus.id;
            target.bonus = null;
            target.nextBonusAt = t.respawnAt + BONUS_AFTER_RESPAWN_MS + this.delayFor(target, 'next');
            withdrawn = { rec: target, id };
          }
          sp.kills++;
          this.registerKill(sp);
          limitHit = limitReached(this._settings, sp, this._teamPoints, this._teamScores);
        }
        event.hit = { targetId: t.id, zone, damage, health: t.health, killed, anchor };
        if (shielded !== undefined) {
          event.hit.shielded = shielded;
          event.hit.shield = shieldLeft;
        }
      }
    }

    // Bonus claim (v2): a shot with `bonus` and no hit claim. Dead shooters never get here.
    let claimed: Extract<ServerMessage, { t: 'bonus_claimed' }> | null = null;
    if (bonusId !== undefined && claim === null && this.bonusEligible(shooter)) {
      const check = claimCheck(shooter.bonus, bonusId, now);
      if (check === 'ok') {
        claimed = this.grantReward(shooter, bonusId, now);
        limitHit = limitReached(this._settings, sp, this._teamPoints, this._teamScores);
      } else if (check === 'expired') {
        this.expireBonus(shooter, now);
      }
      // 'too_early' (the client retries) and 'unknown' are dropped silently.
    }

    this.broadcastShot(event);
    if (withdrawn) this.sendIfBonusCapable(withdrawn.rec, { t: 'bonus_end', id: withdrawn.id, reason: 'withdrawn' });
    for (const n of rewardEnds) {
      this.broadcastV2({ t: 'reward_end', playerId: n.playerId, kind: n.kind, reason: n.reason, at: now });
    }
    if (claimed) this.broadcastV2(claimed);
    if (limitHit) this.end('kill_limit', now);
    else if (killed) this.broadcastRoom();
    else if (claimed && this.hasLegacyListener()) {
      // Protocol-1 clients do not understand bonus_claimed: they learn the new score / health from a snapshot.
      this.broadcastPlayerUpdate(shooter);
    }
  }

  /** Updates team kills and team points after a kill. */
  private registerKill(shooter: PlayerState): void {
    if (this._settings.mode !== 'teams' || (shooter.team !== 0 && shooter.team !== 1)) return;
    if (this._teamScores) this._teamScores[shooter.team]++;
    if (this._teamPoints) this._teamPoints[shooter.team] += KILL_POINTS;
  }

  // -------------------------------------------------------------------------
  // Bonus targets (ADR-0034)
  // -------------------------------------------------------------------------

  /** Bonuses on, match running, v2 client, connected and alive. */
  private bonusEligible(rec: PlayerRecord): boolean {
    const p = rec.state;
    return (
      this._settings.bonuses &&
      this._phase === 'playing' &&
      p.protocol >= BONUS_PROTOCOL_VERSION &&
      p.connected &&
      p.alive
    );
  }

  /** Delay to the next bonus target of `rec` (test hooks replace the random delays). */
  private delayFor(rec: PlayerRecord, kind: BonusDelayKind): number {
    if (kind === 'first' && this.bonusConfig.firstMs !== undefined) return this.bonusConfig.firstMs;
    if (kind === 'next' && this.bonusConfig.intervalMs !== undefined) return this.bonusConfig.intervalMs;
    const standing = standingFraction(this.players(), rec.state.id, this._settings.mode, this._teamPoints);
    return bonusDelay(this.random, kind, this.connectedCount, standing);
  }

  /** Rolls and applies the reward of a valid claim; returns the bonus_claimed message to broadcast. */
  private grantReward(rec: PlayerRecord, id: number, now: number): Extract<ServerMessage, { t: 'bonus_claimed' }> {
    const p = rec.state;
    const max = this._settings.maxHealth;
    const forced = this.bonusConfig.forceReward;
    const kind: RewardKind =
      (typeof forced === 'string' ? forced : forced && forced.length > 0 ? forced[p.bonusClaims % forced.length] : undefined) ??
      rollReward(
        this.random,
        rewardWeights({
          health: p.health,
          maxHealth: max,
          standing: standingFraction(this.players(), p.id, this._settings.mode, this._teamPoints),
          hasShield: p.shield !== null,
          hasSpecial: p.special !== null,
          allowHeal: true,
        }),
      );
    let reward: Reward;
    if (kind === 'weapon') {
      const def = BONUS_WEAPONS.nova;
      p.special = { weapon: def.id, until: now + def.durationMs, charges: def.charges };
      reward = { kind: 'weapon', weapon: def.id, until: p.special.until, charges: def.charges };
    } else if (kind === 'shield') {
      const hp = shieldHpFor(max);
      p.shield = { hp, max: hp, until: now + SHIELD_MS };
      reward = { kind: 'shield', hp, max: hp, until: p.shield.until };
    } else {
      const heal = applyHeal(p.health, max);
      p.health = heal.health;
      reward = { kind: 'heal', amount: heal.amount, health: heal.health };
    }
    p.bonusPoints += BONUS_POINTS;
    p.bonusClaims++;
    p.hits++; // a claim is a hit (and the shot was counted above)
    if (this._teamPoints && (p.team === 0 || p.team === 1)) this._teamPoints[p.team] += BONUS_POINTS;
    rec.bonus = null;
    rec.nextBonusAt = now + this.delayFor(rec, 'next');
    return { t: 'bonus_claimed', playerId: p.id, id, reward, points: BONUS_POINTS, bonusPoints: p.bonusPoints, at: now };
  }

  /** The active bonus ran out unclaimed: tell the owner, schedule the next one. */
  private expireBonus(rec: PlayerRecord, now: number): void {
    const b = rec.bonus;
    if (!b) return;
    rec.bonus = null;
    rec.nextBonusAt = now + this.delayFor(rec, 'next');
    this.sendIfBonusCapable(rec, { t: 'bonus_end', id: b.id, reason: 'expired' });
  }

  /** Per-player bonus step of tick() (phase 'playing', after the respawn step). Fixed order, see SPEC §4.3. */
  private tickBonus(rec: PlayerRecord, now: number): void {
    const p = rec.state;
    // Reward expiry.
    if (p.special && now > p.special.until + BONUS_CLAIM_GRACE_MS) {
      p.special = null;
      this.broadcastV2({ t: 'reward_end', playerId: p.id, kind: 'weapon', reason: 'expired', at: now });
    }
    if (p.shield && now >= p.shield.until) {
      p.shield = null;
      this.broadcastV2({ t: 'reward_end', playerId: p.id, kind: 'shield', reason: 'expired', at: now });
    }
    // Bonus expiry.
    if (rec.bonus && now > rec.bonus.expiresAt + BONUS_CLAIM_GRACE_MS) this.expireBonus(rec, now);
    if (!this.bonusEligible(rec) || rec.bonus !== null) return;
    // Scheduling: relative to when the player became eligible.
    if (rec.nextBonusAt === null) {
      rec.nextBonusAt = now + this.delayFor(rec, rec.scheduleKind);
      rec.scheduleKind = 'next';
    }
    // Spawn.
    if (
      now >= rec.nextBonusAt &&
      now >= rec.bonusEarliestAt &&
      this._phaseEndsAt !== null &&
      this._phaseEndsAt - now > BONUS_NO_SPAWN_LAST_MS
    ) {
      const b: ActiveBonusRecord = { id: ++this.bonusSeq, spawnedAt: now, expiresAt: now + BONUS_LIFETIME_MS };
      rec.bonus = b;
      rec.nextBonusAt = null;
      this.sink.send([p.id], { t: 'bonus_spawn', id: b.id, at: b.spawnedAt, expiresAt: b.expiresAt });
    }
  }

  /** Clears a player's bonus target and schedule (start: fresh 'first' schedule). */
  private resetBonusSchedule(rec: PlayerRecord): void {
    rec.bonus = null;
    rec.nextBonusAt = null;
    rec.bonusEarliestAt = 0;
    rec.scheduleKind = 'first';
  }

  /** Match over / back to lobby: no bonus target, rewards or schedule survive. */
  private clearBonusState(rec: PlayerRecord): void {
    rec.bonus = null;
    rec.nextBonusAt = null;
    rec.bonusEarliestAt = 0;
    rec.state.shield = null;
    rec.state.special = null;
  }

  // -------------------------------------------------------------------------
  // Phone movement (public place): passed on, never kept or logged
  // -------------------------------------------------------------------------

  /** Old batches are forgotten and the silence is counted from now. */
  private expectMotion(rec: PlayerRecord, now: number): void {
    rec.motion.pending = [];
    rec.motion.streak = 0;
    rec.motion.heardAt = now;
  }

  /** Batches outside a public match, too many, or with a wrong clock are dropped silently. */
  private addMotion(rec: PlayerRecord, msg: MotionBatch): void {
    if (!this.relaysMotion) return;
    const m = rec.motion;
    const now = this.clock();
    m.tokens = Math.min(MOTION_MSG_BURST, m.tokens + (Math.max(0, now - m.refilledAt) / 1000) * MOTION_MSG_RATE);
    m.refilledAt = now;
    if (m.tokens < 1) return;
    m.tokens--;
    if (now - msg.t0 > MOTION_MAX_AGE_MS || msg.t0 - now > MOTION_MAX_AHEAD_MS) return;
    m.streak = now - m.heardAt < MOTION_SILENT_MS ? m.streak + 1 : 1;
    m.heardAt = now;
    m.pending.push({ t0: msg.t0, s: msg.s, compass: msg.compass, clockErr: msg.clockErr, screen: msg.screen });
    if (m.pending.length > MOTION_MAX_PENDING) m.pending.shift();
  }

  /** The waiting batches to everybody but their senders, then forgotten. */
  private sendMotions(now: number): void {
    if (now < this.nextMotionsAt) return;
    // Ticks are coarser than the interval: count from the due time so that the average stays right.
    this.nextMotionsAt = Math.max(this.nextMotionsAt + MOTION_BATCH_MS, now);
    const all: PlayerMotion[] = [];
    for (const r of this.records.values()) {
      for (const batch of r.motion.pending) all.push({ id: r.state.id, ...batch });
      r.motion.pending = [];
    }
    if (all.length === 0) return;
    for (const { state } of this.records.values()) {
      if (!state.connected || state.protocol < MOTION_PROTOCOL_VERSION) continue;
      const from = all.filter((b) => b.id !== state.id);
      if (from.length > 0) this.sink.send([state.id], { t: 'motions', from }, true);
    }
  }

  /** During a public match the batches decide; otherwise what the phone said in the lobby stands. */
  private tickMotionState(rec: PlayerRecord, now: number): void {
    const m = rec.motion;
    if (this.relaysMotion && rec.state.connected) {
      if (now - m.heardAt >= MOTION_SILENT_MS) m.wanted = 'none';
      else if (m.streak >= MOTION_OK_BATCHES) m.wanted = 'ok';
    }
    if (this.applyMotionState(rec, now)) this.broadcastPending = true;
  }

  /** True when PlayerState.motion changed: the caller broadcasts it. */
  private applyMotionState(rec: PlayerRecord, now: number): boolean {
    const m = rec.motion;
    if (m.wanted === rec.state.motion || now - m.changedAt < MOTION_STATE_INTERVAL_MS) return false;
    rec.state.motion = m.wanted;
    m.changedAt = now;
    return true;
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
          r.bonusEarliestAt = now + BONUS_AFTER_RESPAWN_MS;
          this.broadcast({ t: 'respawn', playerId: p.id, health: p.health, protectedUntil: p.protectedUntil, at: now });
          dirty = true;
        } else if (p.protectedUntil !== null && p.protectedUntil <= now) {
          // Expired protection is cleared silently (clients compare against server time anyway).
          p.protectedUntil = null;
        }
        // Bonus targets and rewards never trigger snapshots: clients apply their messages incrementally.
        this.tickBonus(r, now);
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

    if (this.relaysMotion) this.sendMotions(now);
    for (const r of this.records.values()) this.tickMotionState(r, now);

    // A throttled player update (see broadcastPlayerUpdate) goes out once the interval has passed.
    if (dirty || (this.broadcastPending && now - this.lastBroadcastAt >= PLAYER_UPDATE_INTERVAL_MS)) {
      this.broadcastRoom();
    }
  }

  private end(reason: EndReason, now: number): void {
    this._phase = 'ended';
    this._phaseEndsAt = null;
    this._results = computeResults(
      this.players(),
      this._settings.mode,
      reason,
      now,
      this._teamScores,
      this._teamPoints,
      this._settings.bonuses,
    );
    for (const r of this.records.values()) {
      const b = r.bonus;
      this.clearBonusState(r);
      r.motion.pending = [];
      if (b) this.sendIfBonusCapable(r, { t: 'bonus_end', id: b.id, reason: 'match_end' });
    }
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

  /** Connected players whose client understands bonus messages (v2+), or the others (v1). */
  private idsByProtocol(bonusCapable: boolean): string[] {
    const out: string[] = [];
    for (const r of this.records.values()) {
      if (!r.state.connected) continue;
      if (r.state.protocol >= BONUS_PROTOCOL_VERSION === bonusCapable) out.push(r.state.id);
    }
    return out;
  }

  /** Some connected player runs a protocol-1 client. */
  private hasLegacyListener(): boolean {
    for (const r of this.records.values()) if (r.state.connected && r.state.protocol < BONUS_PROTOCOL_VERSION) return true;
    return false;
  }

  /** Bonus / reward messages go to v2 clients only. */
  private broadcastV2(msg: ServerMessage): void {
    const ids = this.idsByProtocol(true);
    if (ids.length > 0) this.sink.send(ids, msg);
  }

  private sendIfBonusCapable(rec: PlayerRecord, msg: ServerMessage): void {
    if (rec.state.connected && rec.state.protocol >= BONUS_PROTOCOL_VERSION) this.sink.send([rec.state.id], msg);
  }

  /**
   * The shot event to everyone. A bonus-weapon shot is relayed to protocol-1 clients as its `legacyAs`
   * weapon (two sends; the RoomSink interface stays the same).
   */
  private broadcastShot(event: ShotEvent): void {
    if (!isBonusWeaponId(event.weapon)) {
      this.broadcast(event);
      return;
    }
    const modern = this.idsByProtocol(true);
    const legacy = this.idsByProtocol(false);
    if (modern.length > 0) this.sink.send(modern, event);
    if (legacy.length > 0) this.sink.send(legacy, { ...event, weapon: BONUS_WEAPONS[event.weapon].legacyAs });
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
