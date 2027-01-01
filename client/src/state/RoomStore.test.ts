import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOSE_SERVER_RESTART, DEFAULT_SETTINGS, PROTOCOL_VERSION } from '../../../shared/constants';
import type { ClientMessage, PlayerState, RoomSnapshot, ServerMessage } from '../../../shared/protocol';
import type { ConnectionApi, ConnectionStatus } from '../types';
import { Connection, SOCKET_CONNECTING, SOCKET_OPEN, type SocketLike } from '../net/Connection';
import { RELAUNCH_STAMP_MS, RoomStore, applyBonusClaimed, applyRespawn, applyRewardEnd, applyShot } from './RoomStore';
import { RELAUNCH_MAX_AGE_MS, RELAUNCH_STORAGE_KEY, SESSION_STORAGE_KEY, readSession, type KeyValueStorage, type SlotClaim, type SlotLock } from './roomSession';
import type { BonusMessage } from '../types';
import { DEFAULT_LOCAL_SETTINGS, SETTINGS_STORAGE_KEY, clampName, loadSettings, parseSettings, storeSettings } from './settings';

class MemoryStorage implements KeyValueStorage {
  data = new Map<string, string>();
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
}

class FakeConn implements ConnectionApi {
  status: ConnectionStatus = 'idle';
  sent: ClientMessage[] = [];
  rttMs = 0;
  lastCloseCode: number | null = null;
  private msgCbs = new Set<(m: ServerMessage) => void>();
  private statusCbs = new Set<(s: ConnectionStatus) => void>();
  connect(): void {}
  close(): void {}
  send(msg: ClientMessage): boolean {
    if (this.status !== 'open') return false;
    this.sent.push(msg);
    return true;
  }
  onMessage(cb: (m: ServerMessage) => void): () => void {
    this.msgCbs.add(cb);
    return () => this.msgCbs.delete(cb);
  }
  onStatus(cb: (s: ConnectionStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => this.statusCbs.delete(cb);
  }
  serverNow(): number {
    return 42_000;
  }
  setStatus(s: ConnectionStatus): void {
    this.status = s;
    for (const cb of this.statusCbs) cb(s);
  }
  receive(m: ServerMessage): void {
    for (const cb of this.msgCbs) cb(m);
  }
}

function player(id: string, extra: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id.toUpperCase(),
    color: '#00E5FF',
    team: null,
    connected: true,
    ready: false,
    health: 100,
    alive: true,
    respawnAt: null,
    protectedUntil: null,
    kills: 0,
    deaths: 0,
    shots: 0,
    hits: 0,
    headshots: 0,
    signature: null,
    swatch: null,
    joinedAt: 1,
    protocol: 2,
    motion: 'none',
    bonusPoints: 0,
    bonusClaims: 0,
    shield: null,
    special: null,
    ...extra,
  };
}

function snapshot(extra: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    code: 'ABCD',
    hostId: 'p1',
    phase: 'lobby',
    phaseEndsAt: null,
    settings: { ...DEFAULT_SETTINGS },
    players: [player('p1'), player('p2')],
    teamScores: null,
    results: null,
    teamPoints: null,
    serverNow: 1000,
    ...extra,
  };
}

function setup(storage = new MemoryStorage()) {
  const conn = new FakeConn();
  const store = new RoomStore(conn, { storage });
  const changes = vi.fn();
  store.subscribe(changes);
  return { conn, store, storage, changes };
}

describe('RoomStore', () => {
  it('applies welcome and room snapshots and persists the session', () => {
    const { conn, store, storage, changes } = setup();
    const welcomes: boolean[] = [];
    store.onWelcome((w) => welcomes.push(w.resumed));
    conn.setStatus('open');
    store.create('Alice');
    expect(conn.sent).toEqual([{ t: 'create', v: PROTOCOL_VERSION, name: 'Alice' }]);
    expect(store.busy).toBe(true);

    conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-1', room: snapshot() });
    expect(store.busy).toBe(false);
    expect(store.myId).toBe('p1');
    expect(store.room?.code).toBe('ABCD');
    expect(store.isHost()).toBe(true);
    expect(store.me()?.id).toBe('p1');
    expect(store.player('p2')?.name).toBe('P2');
    expect(store.player('nope')).toBeUndefined();
    expect(welcomes).toEqual([false]);
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY) ?? 'null')).toEqual({ code: 'ABCD', playerId: 'p1', token: 'tok-1' });

    const next = snapshot({ hostId: 'p2', players: [player('p1', { ready: true }), player('p2')] });
    conn.receive({ t: 'room', room: next });
    expect(store.room).toBe(next);
    expect(store.isHost()).toBe(false);
    expect(store.me()?.ready).toBe(true);
    expect(changes).toHaveBeenCalled();
    expect(store.serverNow()).toBe(42_000);
  });

  it('queues create/join until the socket opens and normalizes codes', () => {
    const { conn, store } = setup();
    store.join(' ab-cd ', 'Bob');
    expect(conn.sent).toEqual([]);
    expect(store.busy).toBe(true);
    conn.setStatus('open');
    expect(conn.sent).toEqual([{ t: 'join', v: PROTOCOL_VERSION, code: 'ABCD', name: 'Bob' }]);
  });

  it('cancelRequest drops a queued request', () => {
    const { conn, store } = setup();
    store.create('A');
    store.cancelRequest();
    expect(store.busy).toBe(false);
    conn.setStatus('open');
    expect(conn.sent).toEqual([]);
  });

  it('reports errors and clears the busy flag', () => {
    const { conn, store } = setup();
    const errors: string[] = [];
    store.onError((code) => errors.push(code));
    conn.setStatus('open');
    store.join('ZZZZ', 'Bob');
    conn.receive({ t: 'error', code: 'ROOM_NOT_FOUND', message: 'nope' });
    expect(errors).toEqual(['ROOM_NOT_FOUND']);
    expect(store.busy).toBe(false);
    expect(store.room).toBeNull();
  });

  it('resumes automatically on every (re)open when a session exists', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    const welcomes: boolean[] = [];
    store.onWelcome((w) => welcomes.push(w.resumed));
    expect(store.session?.playerId).toBe('p2');
    conn.setStatus('open');
    expect(conn.sent).toEqual([{ t: 'resume', v: PROTOCOL_VERSION, code: 'ABCD', playerId: 'p2', token: 't2' }]);
    expect(store.resuming).toBe(true);
    conn.receive({ t: 'welcome', playerId: 'p2', token: 't2', room: snapshot() });
    expect(store.resuming).toBe(false);
    expect(welcomes).toEqual([true]);

    // Socket drops and comes back: resume again.
    conn.setStatus('reconnecting');
    expect(store.room?.code).toBe('ABCD'); // stale view kept while reconnecting
    conn.setStatus('open');
    expect(conn.sent.filter((m) => m.t === 'resume')).toHaveLength(2);
  });

  it('holds create/join back while a resume is in flight', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    conn.setStatus('open');
    store.create('X');
    expect(conn.sent.map((m) => m.t)).toEqual(['resume']);
    // Resume rejected: the session is cleared and the queued create goes out.
    conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: 'expired' });
    expect(conn.sent.map((m) => m.t)).toEqual(['resume', 'create']);
  });

  it('a server restart is announced once, and the lost room is reported as restarted, not expired', () => {
    const { conn, store } = setup();
    const events: string[] = [];
    store.onServerRestart(() => events.push('restart'));
    store.onLeft((r) => events.push(r));
    conn.setStatus('open');
    conn.lastCloseCode = CLOSE_SERVER_RESTART;
    conn.setStatus('reconnecting'); // not in a room: nothing to say
    expect(events).toEqual([]);

    const drop = (code: number): void => {
      conn.lastCloseCode = null;
      conn.setStatus('open');
      conn.lastCloseCode = code;
      conn.setStatus('reconnecting');
    };
    conn.lastCloseCode = null;
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-1', room: snapshot() });
    drop(CLOSE_SERVER_RESTART);
    // The next attempts fail in another way: the reason stays.
    drop(1006);
    drop(CLOSE_SERVER_RESTART);
    expect(events).toEqual(['restart']);
    conn.setStatus('open');
    conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: 'x' });
    expect(events).toEqual(['restart', 'restarted']);

    // A later room that is lost without a restart is an ordinary expiry; a resume that works clears the reason too.
    conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-2', room: snapshot() });
    drop(CLOSE_SERVER_RESTART);
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-2', room: snapshot() });
    drop(1006);
    conn.setStatus('open');
    conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: 'x' });
    expect(events).toEqual(['restart', 'restarted', 'restart', 'expired']);
  });

  it('clears the session when a resume is rejected (SESSION_EXPIRED) and reports left(expired)', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    const left: string[] = [];
    const errors: string[] = [];
    store.onLeft((r) => left.push(r));
    store.onError((c) => errors.push(c));
    conn.setStatus('open');
    conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: 'x' });
    expect(store.session).toBeNull();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(store.resuming).toBe(false);
    expect(left).toEqual(['expired']);
    expect(errors).toEqual(['SESSION_EXPIRED']);
    // Next open: no resume.
    conn.setStatus('reconnecting');
    conn.setStatus('open');
    expect(conn.sent.filter((m) => m.t === 'resume')).toHaveLength(1);
  });

  it('keeps the session on other errors', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    conn.setStatus('open');
    conn.receive({ t: 'error', code: 'VERSION_MISMATCH', message: 'x' });
    expect(store.session).not.toBeNull();
    expect(store.resuming).toBe(false);
  });

  it('clears everything on left (kicked / replaced) and ignores late room messages', () => {
    const { conn, store, storage } = setup();
    const left: string[] = [];
    store.onLeft((r) => left.push(r));
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p2', token: 't', room: snapshot() });
    conn.receive({ t: 'left', reason: 'kicked' });
    expect(left).toEqual(['kicked']);
    expect(store.room).toBeNull();
    expect(store.myId).toBeNull();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    conn.receive({ t: 'room', room: snapshot() });
    expect(store.room).toBeNull();
    // After 'replaced' the next open must not resume.
    conn.setStatus('reconnecting');
    conn.setStatus('open');
    expect(conn.sent.some((m) => m.t === 'resume')).toBe(false);
  });

  it('leave() sends leave, forgets the room at once and ignores the server confirmation', () => {
    const { conn, store, storage } = setup();
    const left: string[] = [];
    store.onLeft((r) => left.push(r));
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p2', token: 't', room: snapshot() });
    expect(store.leave()).toBe(true);
    expect(conn.sent[conn.sent.length - 1]).toEqual({ t: 'leave' });
    expect(store.room).toBeNull();
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    conn.receive({ t: 'left', reason: 'left' });
    expect(left).toEqual(['left']);
  });

  it('leave() while offline still forgets the session (no resume later)', () => {
    const { conn, store } = setup();
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p2', token: 't', room: snapshot() });
    conn.setStatus('reconnecting');
    expect(store.leave()).toBe(false);
    conn.setStatus('open');
    expect(conn.sent.some((m) => m.t === 'resume')).toBe(false);
  });

  it('leave() outside a room sends nothing', () => {
    const { conn, store } = setup();
    conn.setStatus('open');
    expect(store.leave()).toBe(false);
    expect(conn.sent).toEqual([]);
  });

  it('leave() during a resume discards the late welcome', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    conn.setStatus('open');
    store.leave();
    conn.receive({ t: 'welcome', playerId: 'p2', token: 't2', room: snapshot() });
    expect(store.room).toBeNull();
    expect(store.session).toBeNull();
  });

  for (const code of ['SESSION_EXPIRED', 'RATE_LIMITED'] as const) {
    it(`leave() during a resume that is rejected (${code}) does not swallow the next welcome (SRV-3)`, () => {
      const storage = new MemoryStorage();
      storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
      const { conn, store } = setup(storage);
      const errors: string[] = [];
      store.onError((c) => errors.push(c));
      conn.setStatus('open'); // resume sent
      store.leave();
      conn.receive({ t: 'error', code, message: 'rejected' }); // answer to the resume
      conn.receive({ t: 'error', code: 'NOT_IN_ROOM', message: 'You are not in a room' }); // answer to the leave
      store.create('Bob');
      expect(conn.sent.map((m) => m.t)).toEqual(['resume', 'leave', 'create']);
      expect(store.busy).toBe(true);
      conn.receive({ t: 'welcome', playerId: 'p9', token: 't9', room: snapshot({ code: 'WXYZ', hostId: 'p9' }) });
      expect(store.room?.code).toBe('WXYZ');
      expect(store.myId).toBe('p9');
      expect(store.busy).toBe(false);
      // The stale answers were consumed silently (no error toast on Home).
      expect(errors).toEqual([]);
    });
  }

  it('create right after leave-during-resume: the stale NOT_IN_ROOM does not clear busy early', () => {
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p2', token: 't2' }));
    const { conn, store } = setup(storage);
    conn.setStatus('open');
    store.leave();
    store.create('Bob'); // sent before the server answered resume + leave
    conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: 'expired' });
    conn.receive({ t: 'error', code: 'NOT_IN_ROOM', message: 'not in a room' });
    expect(store.busy).toBe(true);
    conn.receive({ t: 'welcome', playerId: 'p9', token: 't9', room: snapshot({ code: 'WXYZ' }) });
    expect(store.room?.code).toBe('WXYZ');
    expect(store.busy).toBe(false);
  });

  it('patches shots and respawns and emits events after patching', () => {
    const { conn, store } = setup();
    conn.setStatus('open');
    conn.receive({ t: 'welcome', playerId: 'p1', token: 't', room: snapshot({ phase: 'playing' }) });
    const seen: number[] = [];
    store.onShot(() => seen.push(store.player('p2')?.health ?? -1));
    conn.receive({
      t: 'shot',
      shooterId: 'p1',
      weapon: 'blaster',
      seq: 1,
      at: 5000,
      hit: { targetId: 'p2', zone: 'head', damage: 34, health: 66, killed: false, anchor: null },
      blocked: null,
    });
    expect(seen).toEqual([66]);
    expect(store.player('p1')).toMatchObject({ shots: 1, hits: 1, headshots: 1, kills: 0 });

    conn.receive({
      t: 'shot',
      shooterId: 'p1',
      weapon: 'rail',
      seq: 2,
      at: 6000,
      hit: { targetId: 'p2', zone: 'torso', damage: 66, health: 0, killed: true, anchor: { u: 0, v: 0.5 } },
      blocked: null,
    });
    expect(store.player('p2')).toMatchObject({ health: 0, alive: false, deaths: 1, respawnAt: 6000 + DEFAULT_SETTINGS.respawnSec * 1000 });
    expect(store.player('p1')).toMatchObject({ shots: 2, hits: 2, kills: 1 });

    // Miss / blocked shots only count as shots.
    conn.receive({ t: 'shot', shooterId: 'p1', weapon: 'blaster', seq: 3, at: 6100, hit: null, blocked: { targetId: 'p2', reason: 'dead', anchor: null } });
    expect(store.player('p1')).toMatchObject({ shots: 3, hits: 2 });

    const respawns: string[] = [];
    store.onRespawn((e) => respawns.push(e.playerId));
    conn.receive({ t: 'respawn', playerId: 'p2', health: 100, protectedUntil: 20_000, at: 17_000 });
    expect(respawns).toEqual(['p2']);
    expect(store.player('p2')).toMatchObject({ alive: true, health: 100, protectedUntil: 20_000, respawnAt: null });
  });
});

describe('pure patch helpers', () => {
  it('keep unrelated players and return the same room when nothing changes', () => {
    const room = snapshot();
    const out = applyShot(room, { t: 'shot', shooterId: 'ghost', weapon: 'blaster', seq: 1, at: 1, hit: null, blocked: null });
    expect(out).toBe(room);
    const out2 = applyShot(room, { t: 'shot', shooterId: 'p1', weapon: 'blaster', seq: 1, at: 1, hit: null, blocked: null });
    expect(out2).not.toBe(room);
    expect(out2.players[1]).toBe(room.players[1]);
    expect(applyRespawn(room, { t: 'respawn', playerId: 'ghost', health: 100, protectedUntil: 1, at: 1 })).toBe(room);
  });
});

describe('bonus targets (ADR-0034)', () => {
  function inMatch() {
    const t = setup();
    t.conn.setStatus('open');
    t.store.create('Alice');
    t.conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok', room: snapshot({ phase: 'playing', phaseEndsAt: 300_000 }) });
    const msgs: BonusMessage[] = [];
    t.store.onBonus((m) => msgs.push(m));
    return { ...t, msgs };
  }

  it('keeps myBonus as state: set by bonus_spawn, cleared by bonus_end / claim / death / phase', () => {
    const { conn, store, msgs, changes } = inMatch();
    expect(store.myBonus).toBeNull();
    changes.mockClear();
    conn.receive({ t: 'bonus_spawn', id: 3, at: 10_000, expiresAt: 20_000 });
    expect(store.myBonus).toEqual({ id: 3, spawnAt: 10_000, expiresAt: 20_000 });
    expect(msgs.map((m) => m.t)).toEqual(['bonus_spawn']);
    expect(changes).toHaveBeenCalled();
    // A different id does not clear it.
    conn.receive({ t: 'bonus_end', id: 2, reason: 'expired' });
    expect(store.myBonus?.id).toBe(3);
    conn.receive({ t: 'bonus_end', id: 3, reason: 'expired' });
    expect(store.myBonus).toBeNull();

    conn.receive({ t: 'bonus_spawn', id: 4, at: 30_000, expiresAt: 40_000 });
    conn.receive({ t: 'bonus_claimed', playerId: 'p1', id: 4, reward: { kind: 'heal', amount: 40, health: 90 }, points: 25, bonusPoints: 25, at: 31_000 });
    expect(store.myBonus).toBeNull();
    expect(store.me()).toMatchObject({ bonusPoints: 25, bonusClaims: 1, hits: 1, health: 90 });

    // Death (a kill on me) drops it.
    conn.receive({ t: 'bonus_spawn', id: 5, at: 50_000, expiresAt: 60_000 });
    conn.receive({ t: 'shot', shooterId: 'p2', weapon: 'rail', seq: 1, at: 51_000, hit: { targetId: 'p1', zone: 'head', damage: 100, health: 0, killed: true, anchor: null }, blocked: null });
    expect(store.myBonus).toBeNull();

    // The match ending drops it.
    conn.receive({ t: 'room', room: snapshot({ phase: 'playing' }) });
    conn.receive({ t: 'bonus_spawn', id: 6, at: 70_000, expiresAt: 80_000 });
    conn.receive({ t: 'room', room: snapshot({ phase: 'ended' }) });
    expect(store.myBonus).toBeNull();
  });

  it('applies rewards to any player and reward_end clears them', () => {
    const { conn, store } = inMatch();
    conn.receive({ t: 'bonus_claimed', playerId: 'p2', id: 1, reward: { kind: 'shield', hp: 50, max: 50, until: 90_000 }, points: 25, bonusPoints: 25, at: 80_000 });
    expect(store.player('p2')?.shield).toEqual({ hp: 50, max: 50, until: 90_000 });
    conn.receive({ t: 'bonus_claimed', playerId: 'p2', id: 2, reward: { kind: 'weapon', weapon: 'nova', until: 95_000, charges: 6 }, points: 25, bonusPoints: 50, at: 80_000 });
    expect(store.player('p2')).toMatchObject({ special: { weapon: 'nova', until: 95_000, charges: 6 }, bonusPoints: 50, bonusClaims: 2 });
    conn.receive({ t: 'reward_end', playerId: 'p2', kind: 'shield', reason: 'expired', at: 90_000 });
    expect(store.player('p2')?.shield).toBeNull();
    expect(store.player('p2')?.special).not.toBeNull();
    conn.receive({ t: 'reward_end', playerId: 'p2', kind: 'weapon', reason: 'depleted', at: 91_000 });
    expect(store.player('p2')?.special).toBeNull();
  });

  it('applyShot: shield HP from the hit, nova charges, a kill clears rewards and adds team points', () => {
    const room = snapshot({
      phase: 'playing',
      teamPoints: [100, 0],
      players: [
        player('p1', { team: 0, special: { weapon: 'nova', until: 9e9, charges: 2 } }),
        player('p2', { team: 1, shield: { hp: 50, max: 50, until: 9e9 }, special: { weapon: 'nova', until: 9e9, charges: 6 } }),
      ],
    });
    const absorbed = applyShot(room, { t: 'shot', shooterId: 'p1', weapon: 'nova', seq: 1, at: 1, hit: { targetId: 'p2', zone: 'limb', damage: 0, health: 100, killed: false, anchor: null, shielded: 45, shield: 5 }, blocked: null });
    expect(absorbed.players[1].shield?.hp).toBe(5);
    expect(absorbed.players[0].special?.charges).toBe(1);
    expect(absorbed.teamPoints).toEqual([100, 0]);
    const broke = applyShot(absorbed, { t: 'shot', shooterId: 'p1', weapon: 'nova', seq: 2, at: 2, hit: { targetId: 'p2', zone: 'torso', damage: 65, health: 35, killed: false, anchor: null, shielded: 5, shield: 0 }, blocked: null });
    expect(broke.players[1].shield).toBeNull();
    expect(broke.players[0].special).toBeNull(); // last charge
    const kill = applyShot(room, { t: 'shot', shooterId: 'p1', weapon: 'rail', seq: 3, at: 3, hit: { targetId: 'p2', zone: 'head', damage: 100, health: 0, killed: true, anchor: null }, blocked: null });
    expect(kill.players[1]).toMatchObject({ shield: null, special: null, alive: false });
    expect(kill.teamPoints).toEqual([200, 0]);
    // A regular weapon does not touch nova charges.
    expect(kill.players[0].special?.charges).toBe(2);
  });

  it('pure helpers return the same room when nothing changes', () => {
    const room = snapshot({ teamPoints: [0, 0], players: [player('p1', { team: 1 })] });
    expect(applyRewardEnd(room, { t: 'reward_end', playerId: 'p1', kind: 'shield', reason: 'expired', at: 1 })).toBe(room);
    expect(applyBonusClaimed(room, { t: 'bonus_claimed', playerId: 'zz', id: 1, reward: { kind: 'heal', amount: 1, health: 2 }, points: 25, bonusPoints: 25, at: 1 })).toBe(room);
    const next = applyBonusClaimed(room, { t: 'bonus_claimed', playerId: 'p1', id: 1, reward: { kind: 'heal', amount: 0, health: 100 }, points: 25, bonusPoints: 25, at: 1 });
    expect(next.teamPoints).toEqual([0, 25]);
  });

  it('a welcome (resume) forgets a stale bonus; leave() too', () => {
    const { conn, store } = inMatch();
    conn.receive({ t: 'bonus_spawn', id: 9, at: 1, expiresAt: 2 });
    conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok', room: snapshot({ phase: 'playing' }) });
    expect(store.myBonus).toBeNull();
    conn.receive({ t: 'bonus_spawn', id: 10, at: 1, expiresAt: 2 });
    store.leave();
    expect(store.myBonus).toBeNull();
    // No room: bonus messages are ignored.
    conn.receive({ t: 'bonus_spawn', id: 11, at: 1, expiresAt: 2 });
    expect(store.myBonus).toBeNull();
  });
});

describe('session persistence helpers', () => {
  it('rejects malformed sessions', () => {
    const s = new MemoryStorage();
    expect(readSession(s)).toBeNull();
    s.setItem(SESSION_STORAGE_KEY, '{bad json');
    expect(readSession(s)).toBeNull();
    s.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'AB', playerId: 'p', token: 't' }));
    expect(readSession(s)).toBeNull();
    s.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: '', token: 't' }));
    expect(readSession(s)).toBeNull();
    s.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'ABCD', playerId: 'p', token: 't' }));
    expect(readSession(s)).toEqual({ code: 'ABCD', playerId: 'p', token: 't' });
    expect(readSession(null)).toBeNull();
  });
});

describe('RoomStore + Connection integration (mock WebSocket)', () => {
  class MockSocket implements SocketLike {
    readyState = SOCKET_CONNECTING;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onclose: ((ev: { code: number; reason: string }) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    send(d: string): void {
      this.sent.push(d);
    }
    close(): void {
      this.readyState = 3;
    }
  }

  it('resumes the same player after the socket drops', () => {
    vi.useFakeTimers();
    try {
      const sockets: MockSocket[] = [];
      const conn = new Connection('ws://x/ws', {
        random: () => 1,
        socketFactory: () => {
          const s = new MockSocket();
          sockets.push(s);
          return s;
        },
      });
      const store = new RoomStore(conn, { storage: new MemoryStorage() });
      conn.connect();
      const open = (s: MockSocket) => {
        s.readyState = SOCKET_OPEN;
        s.onopen?.();
      };
      open(sockets[0]);
      store.join('abcd', 'Guest');
      sockets[0].onmessage?.({ data: JSON.stringify({ t: 'welcome', playerId: 'p2', token: 'tok', room: snapshot() }) });
      expect(store.myId).toBe('p2');
      sockets[0].readyState = 3;
      sockets[0].onclose?.({ code: 1006, reason: '' });
      vi.advanceTimersByTime(500);
      expect(sockets).toHaveLength(2);
      open(sockets[1]);
      const first = JSON.parse(sockets[1].sent[0]) as ClientMessage;
      expect(first).toEqual({ t: 'resume', v: PROTOCOL_VERSION, code: 'ABCD', playerId: 'p2', token: 'tok' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('local settings', () => {
  it('parses with defaults and drops invalid fields', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_LOCAL_SETTINGS);
    expect(parseSettings('not json')).toEqual(DEFAULT_LOCAL_SETTINGS);
    expect(parseSettings(JSON.stringify({ name: 'Zed', model: 'huge', muted: 'yes', haptics: false }))).toEqual({
      ...DEFAULT_LOCAL_SETTINGS,
      name: 'Zed',
      haptics: false,
    });
  });

  it('round-trips through storage', () => {
    const s = new MemoryStorage();
    const settings = { ...DEFAULT_LOCAL_SETTINGS, name: 'Ana', model: 'full' as const, leftHanded: true, testerReport: true };
    storeSettings(settings, s);
    expect(s.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();
    expect(loadSettings(s)).toEqual(settings);
    expect(loadSettings(null)).toEqual(DEFAULT_LOCAL_SETTINGS);
  });

  it('clamps names to 16 code points and strips control characters', () => {
    expect(clampName('a\u0007b')).toBe('ab');
    expect(Array.from(clampName('😀'.repeat(20)))).toHaveLength(16);
  });
});

/** Windows of one browser: they share the relaunch copy and see each other's slot locks. */
class FakeSlotLock implements SlotLock {
  static held = new Set<string>();
  key: string | null = null;
  constructor(private readonly answer: SlotClaim | null = null) {}
  claim(s: { code: string; playerId: string }): Promise<SlotClaim> {
    if (this.answer) return Promise.resolve(this.answer);
    const key = `${s.code}:${s.playerId}`;
    if (this.key === key) return Promise.resolve('held');
    if (FakeSlotLock.held.has(key)) return Promise.resolve('busy');
    this.release();
    this.key = key;
    FakeSlotLock.held.add(key);
    return Promise.resolve('held');
  }
  release(): void {
    if (this.key) FakeSlotLock.held.delete(this.key);
    this.key = null;
  }
}

describe('RoomStore: relaunch (ADR-0039)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    FakeSlotLock.held.clear();
  });
  afterEach(() => void vi.useRealTimers());

  function openWindow(local: KeyValueStorage, opts: { storage?: KeyValueStorage; lock?: SlotLock | null; inviteCode?: string } = {}) {
    const conn = new FakeConn();
    const storage = opts.storage ?? new MemoryStorage();
    const slotLock = opts.lock === undefined ? new FakeSlotLock() : opts.lock;
    const store = new RoomStore(conn, { storage, relaunchStorage: local, slotLock, inviteCode: opts.inviteCode ?? null });
    const left: string[] = [];
    const busy: string[] = [];
    store.onLeft((r) => left.push(r));
    store.onSlotBusy((c) => busy.push(c));
    return { conn, store, storage, slotLock, left, busy };
  }
  function enterRoom(w: ReturnType<typeof openWindow>): void {
    w.conn.setStatus('open');
    w.store.create('Alice');
    w.conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-1', room: snapshot() });
  }
  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
  const resume = { t: 'resume', v: PROTOCOL_VERSION, code: 'ABCD', playerId: 'p1', token: 'tok-1' };
  const stampOf = (local: KeyValueStorage): number => (JSON.parse(local.getItem(RELAUNCH_STORAGE_KEY) ?? '{}') as { lastConnectedAt: number }).lastConnectedAt;

  it('a relaunch resumes the slot, even when the stored time lags behind', async () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release(); // the window is gone
    vi.setSystemTime(Date.now() + RELAUNCH_MAX_AGE_MS - 1);
    const b = openWindow(local);
    b.conn.setStatus('open');
    // Not before the slot is known to be free; Home stays usable until then.
    expect(b.conn.sent).toEqual([]);
    expect(b.store.session).toBeNull();
    expect(b.store.resuming).toBe(false);
    await settle();
    expect(b.conn.sent).toEqual([resume]);
    expect(b.store.resuming).toBe(true);
    expect(readSession(b.storage)?.playerId).toBe('p1'); // a reload before the answer resumes too
    const welcomes: boolean[] = [];
    b.store.onWelcome((w) => welcomes.push(w.resumed));
    b.conn.receive({ t: 'welcome', playerId: 'p1', token: 'tok-1', room: snapshot() });
    expect(welcomes).toEqual([true]);
    expect(readSession(b.storage)).toEqual({ code: 'ABCD', playerId: 'p1', token: 'tok-1' });
  });

  it('a copy that is too old does not resume and the entry is removed', async () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release();
    vi.setSystemTime(Date.now() + RELAUNCH_MAX_AGE_MS);
    const b = openWindow(local);
    b.conn.setStatus('open');
    await settle();
    expect(b.store.session).toBeNull();
    expect(b.conn.sent).toEqual([]);
    expect(local.data.size).toBe(0);
  });

  it('the time follows the last server message, not the time the page is hidden', () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    const t0 = Date.now();
    const pong = { t: 'pong', id: 1, clientTime: 0, serverTime: 0 } as const;
    vi.setSystemTime(t0 + RELAUNCH_STAMP_MS - 1);
    a.conn.receive(pong);
    expect(stampOf(local)).toBe(t0); // written at most every RELAUNCH_STAMP_MS ...
    a.store.stampSession();
    expect(stampOf(local)).toBe(t0 + RELAUNCH_STAMP_MS - 1); // ... and at once when the page goes away
    vi.setSystemTime(t0 + 20_000);
    a.conn.receive(pong);
    expect(stampOf(local)).toBe(t0 + 20_000);
    a.conn.setStatus('reconnecting');
    vi.setSystemTime(t0 + 50_000);
    a.store.stampSession();
    expect(stampOf(local)).toBe(t0 + 20_000);
  });

  it.each(['leave', 'kicked', 'SESSION_EXPIRED'] as const)('%s clears both copies and frees the slot', (how) => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    expect(local.data.size).toBe(1);
    if (how === 'leave') a.store.leave();
    else if (how === 'kicked') a.conn.receive({ t: 'left', reason: 'kicked' });
    else a.conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: '' });
    expect(readSession(a.storage)).toBeNull();
    expect(local.data.size).toBe(0);
    expect(FakeSlotLock.held.size).toBe(0);
    a.store.stampSession();
    expect(local.data.size).toBe(0);
  });

  it('replaced: the relaunch copy stays for the window that has the slot now', () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.conn.receive({ t: 'left', reason: 'replaced' });
    expect(readSession(a.storage)).toBeNull();
    expect(local.data.size).toBe(1);
  });

  it.each(['new window', 'duplicated tab'])('a %s does not take the slot of a window that is playing', async (kind) => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    const storage = new MemoryStorage();
    if (kind === 'duplicated tab') storage.data = new Map((a.storage as MemoryStorage).data); // sessionStorage is copied
    const b = openWindow(local, { storage });
    b.conn.setStatus('open');
    await settle();
    expect(b.conn.sent).toEqual([]);
    expect(b.store.session).toBeNull();
    expect(b.store.resuming).toBe(false);
    expect(readSession(storage)).toBeNull();
    expect(b.busy).toEqual(['ABCD']);
    expect(b.left).toEqual([]);
    expect(local.data.size).toBe(1); // still the playing window's
    b.store.create('Bob');
    expect(b.conn.sent).toEqual([{ t: 'create', v: PROTOCOL_VERSION, name: 'Bob' }]);
  });

  it('without a usable lock a reload still resumes, a relaunch does not', async () => {
    for (const lock of [null, new FakeSlotLock('unsupported')]) {
      const local = new MemoryStorage();
      const a = openWindow(local, { lock });
      enterRoom(a);
      const reload = openWindow(local, { lock, storage: a.storage });
      reload.conn.setStatus('open');
      await settle();
      expect(reload.conn.sent).toEqual([resume]);
      const relaunch = openWindow(local, { lock });
      relaunch.conn.setStatus('open');
      await settle();
      expect(relaunch.conn.sent).toEqual([]);
      expect(relaunch.store.session).toBeNull();
      expect(relaunch.busy).toEqual([]);
    }
  });

  it('an invite link to another room wins over the relaunch; one to the same room resumes', async () => {
    for (const [inviteCode, sent] of [['WXYZ', 0], ['ABCD', 1]] as const) {
      FakeSlotLock.held.clear();
      const local = new MemoryStorage();
      const a = openWindow(local);
      enterRoom(a);
      a.slotLock?.release();
      const b = openWindow(local, { inviteCode });
      b.conn.setStatus('open');
      await settle();
      expect(b.conn.sent).toHaveLength(sent);
    }
  });

  it('a window that only reloads does not take a slot it did not have', async () => {
    const local = new MemoryStorage();
    const home = openWindow(local);
    await settle();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release(); // both windows reload at once after an app update; Home is first
    const homeAgain = openWindow(local, { storage: home.storage });
    const again = openWindow(local, { storage: a.storage });
    for (const w of [homeAgain, again]) w.conn.setStatus('open');
    await settle();
    expect(homeAgain.conn.sent).toEqual([]);
    expect(again.conn.sent).toEqual([resume]);
  });

  it('a slot the server gave away ends as expired and is forgotten', async () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release();
    const b = openWindow(local);
    b.conn.setStatus('open');
    await settle();
    b.conn.receive({ t: 'error', code: 'SESSION_EXPIRED', message: '' });
    expect(b.left).toEqual(['expired']);
    expect(local.data.size).toBe(0);
    expect(FakeSlotLock.held.size).toBe(0);
  });

  it('creating a room while a relaunch is being checked wins', async () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release();
    const b = openWindow(local);
    b.conn.setStatus('open');
    b.store.create('Bob');
    await settle();
    expect(b.conn.sent).toEqual([{ t: 'create', v: PROTOCOL_VERSION, name: 'Bob' }]);
    expect(b.store.session).toBeNull();
    expect(FakeSlotLock.held.size).toBe(0);
  });

  /** A lock whose answer the test gives. */
  function manualLock(): SlotLock & { answer: (c: SlotClaim) => void } {
    const asked: Array<(c: SlotClaim) => void> = [];
    return { claim: () => new Promise((r) => asked.push(r)), release: () => undefined, answer: (c) => asked[0](c) };
  }

  it.each(['busy', 'held'] as const)('a late "%s" for a slot left meanwhile does not touch the new room', async (answer) => {
    const lock = manualLock();
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'EFGH', playerId: 'old', token: 't' }));
    const w = openWindow(new MemoryStorage(), { storage, lock });
    w.conn.setStatus('open');
    w.store.leave();
    enterRoom(w);
    const sent = w.conn.sent.length;
    lock.answer(answer);
    await settle();
    expect(w.store.session?.playerId).toBe('p1');
    expect(w.conn.sent).toHaveLength(sent);
    expect(w.busy).toEqual([]);
  });

  it('a busy slot frees Home while the server is out of reach', async () => {
    const lock = manualLock();
    const storage = new MemoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ code: 'EFGH', playerId: 'old', token: 't' }));
    const w = openWindow(new MemoryStorage(), { storage, lock });
    w.conn.setStatus('reconnecting');
    expect(w.store.resuming).toBe(true);
    const seen: Array<[unknown, boolean]> = [];
    w.store.subscribe(() => seen.push([w.store.session, w.store.resuming]));
    lock.answer('busy');
    await settle();
    expect(seen.at(-1)).toEqual([null, false]);
  });

  it('leave() while the slot is being checked: no resume, a queued create goes out', async () => {
    const local = new MemoryStorage();
    const a = openWindow(local);
    enterRoom(a);
    a.slotLock?.release();
    const b = openWindow(local, { storage: a.storage });
    b.conn.setStatus('open');
    b.store.leave();
    b.store.create('Bob');
    await settle();
    expect(b.conn.sent.filter((m) => m.t !== 'leave')).toEqual([{ t: 'create', v: PROTOCOL_VERSION, name: 'Bob' }]);
    expect(local.data.size).toBe(0);
  });

  it('storage that throws: playing works, nothing resumes', async () => {
    const broken: KeyValueStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    const a = openWindow(broken, { storage: broken });
    enterRoom(a);
    a.store.stampSession();
    expect(a.store.room?.code).toBe('ABCD');
    a.store.leave();
    const b = openWindow(broken, { storage: broken });
    b.conn.setStatus('open');
    await settle();
    expect(b.conn.sent).toEqual([]);
  });
});
