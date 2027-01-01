// Dev harness for the game and outfit-scan screens (dev only, never shipped).
//
// Builds a REAL AppContext from the finished modules (Camera, VisionPipeline, Sfx, Haptics) plus an in-memory
// fake connection / room store / server that applies the same shot, kill and respawn rules as the game server.
// The room has me + BOB (+ CARA); test helpers on `window.__game` emit shots, respawns and phase changes.
//
// URL parameters:
//   screen=game|calibrate      (default game)        returnTo=lobby|home (calibrate)   room=0 (calibrate, no room)
//   mode=practice|online       (default practice)    players=1|2 other players (default 2)
//   phase=playing|countdown|lobby (online start phase, default playing)   teams=1   host=0
//   place=public|private (default private)
//   latency=<ms> (default 60)  skeleton=1  report=1  left=1  muted=1  model=lite|full  delegate=auto|gpu|cpu
//   thread=auto|worker|main    bobsig=1 (BOB gets the outfit signature saved by the scan screen)

// The app shell's styles.css (which declares the fonts) is not loaded here: bring the bundled faces in directly.
import '@fontsource-variable/inter';
import '@fontsource-variable/inter-tight';
import { COUNTDOWN_MS, DEFAULT_SETTINGS, PLAYER_COLORS, SPAWN_PROTECTION_MS } from '../../shared/constants';
import type { GameSettings, HitZone, TeamId, WeaponId } from '../../shared/constants';
import type {
  BlockReason,
  ClientMessage,
  EndReason,
  Phase,
  PlayerState,
  RoomSnapshot,
  ServerMessage,
  ShotClaim,
  ShotEvent,
} from '../../shared/protocol';
import {
  clampAnchor,
  computeDamage,
  computeResults,
  createShotBucket,
  takeShotToken,
  teamKillTotals,
  type ShotBucket,
} from '../../shared/rules';
import { Camera } from '../src/ar/Camera';
import { createBrowserMotionSensor } from '../src/ar/MotionSensor';
import { VisionPipeline } from '../src/ar/VisionPipeline';
import { Haptics } from '../src/audio/Haptics';
import { Sfx } from '../src/audio/Sfx';
import { loadSavedSignature } from '../src/game/signatureStore';
import { createCalibrateScreen } from '../src/ui/screens/CalibrateScreen';
import { createGameScreen } from '../src/ui/screens/GameScreen';
import type {
  AppContext,
  ConnectionApi,
  ConnectionStatus,
  LocalSettings,
  RoomStoreApi,
  Route,
  Screen,
  VisionPipelineApi,
} from '../src/types';
import type { RespawnEvent } from '../../shared/protocol';

const params = new URLSearchParams(location.search);
const param = (k: string, d: string): string => params.get(k) ?? d;
const flag = (k: string): boolean => params.get(k) === '1';

const ME = 'me-0000000001';
const BOB = 'bob-000000002';
const CARA = 'cara-00000003';
const LATENCY = Math.max(0, Number(param('latency', '60')) || 0);

// ===========================================================================================================
// Fake connection: records sent messages, hands them to the fake server, delivers server messages.
// ===========================================================================================================

class FakeConnection implements ConnectionApi {
  status: ConnectionStatus = 'open';
  rttMs = 42;
  readonly lastCloseCode = null;
  readonly sent: ClientMessage[] = [];
  handler: ((msg: ClientMessage) => void) | null = null;
  private readonly msgListeners = new Set<(m: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: ConnectionStatus) => void>();

  connect(): void {
    this.setStatus('open');
  }
  close(): void {
    this.setStatus('closed');
  }
  send(msg: ClientMessage): boolean {
    if (this.status !== 'open') return false;
    this.sent.push(msg);
    const handler = this.handler;
    if (handler) setTimeout(() => handler(msg), LATENCY / 2);
    return true;
  }
  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.msgListeners.add(cb);
    return () => this.msgListeners.delete(cb);
  }
  onStatus(cb: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }
  serverNow(): number {
    return Date.now();
  }
  setStatus(s: ConnectionStatus): void {
    if (s === this.status) return;
    this.status = s;
    for (const cb of this.statusListeners) cb(s);
  }
  /** Server → client delivery (after half the simulated round trip). */
  deliver(msg: ServerMessage): void {
    setTimeout(() => {
      for (const cb of this.msgListeners) cb(msg);
    }, LATENCY / 2);
  }
}

// ===========================================================================================================
// Fake room store (client mirror), same semantics as SPEC §7.1 RoomStore.
// ===========================================================================================================

class FakeStore implements RoomStoreApi {
  room: RoomSnapshot | null = null;
  myId: string | null = null;
  private readonly subs = new Set<() => void>();
  private readonly shotListeners = new Set<(e: ShotEvent) => void>();
  private readonly respawnListeners = new Set<(e: RespawnEvent) => void>();

  constructor(private readonly conn: FakeConnection) {
    conn.onMessage((m) => this.apply(m));
  }

  me(): PlayerState | null {
    return this.room?.players.find((p) => p.id === this.myId) ?? null;
  }
  player(id: string): PlayerState | undefined {
    return this.room?.players.find((p) => p.id === id);
  }
  isHost(): boolean {
    return !!this.room && this.room.hostId === this.myId;
  }
  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }
  onShot(cb: (e: ShotEvent) => void): () => void {
    this.shotListeners.add(cb);
    return () => this.shotListeners.delete(cb);
  }
  onRespawn(cb: (e: RespawnEvent) => void): () => void {
    this.respawnListeners.add(cb);
    return () => this.respawnListeners.delete(cb);
  }
  /** The dev harness simulates no bonus targets (ADR-0034). */
  readonly myBonus = null;
  onBonus(): () => void {
    return () => undefined;
  }
  serverNow(): number {
    return this.conn.serverNow();
  }

  apply(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        this.myId = m.playerId;
        this.room = m.room;
        break;
      case 'room':
        this.room = m.room;
        break;
      case 'shot': {
        const shooter = this.player(m.shooterId);
        if (shooter) {
          shooter.shots++;
          if (m.hit) shooter.hits++;
        }
        if (m.hit) {
          const target = this.player(m.hit.targetId);
          if (target) {
            target.health = m.hit.health;
            target.alive = !m.hit.killed;
          }
        }
        for (const cb of this.shotListeners) cb(m);
        break;
      }
      case 'respawn': {
        const p = this.player(m.playerId);
        if (p) {
          p.alive = true;
          p.health = m.health;
          p.protectedUntil = m.protectedUntil;
          p.respawnAt = null;
        }
        for (const cb of this.respawnListeners) cb(m);
        break;
      }
      case 'left':
        this.room = null;
        break;
      default:
        return;
    }
    for (const cb of this.subs) cb();
  }
}

// ===========================================================================================================
// Fake server: authoritative room copy + the SPEC §4.3 shot / kill / respawn / phase rules.
// ===========================================================================================================

class FakeServer {
  readonly room: RoomSnapshot;
  /** Shot rate limit per shooter (the server's token bucket, ADR-0019). */
  private readonly shotBuckets = new Map<string, ShotBucket>();
  private readonly seqs = new Map<string, number>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly conn: FakeConnection,
    settings: GameSettings,
    others: number,
    phase: Phase,
    host: boolean,
  ) {
    const now = Date.now();
    const teams = settings.mode === 'teams';
    const mk = (id: string, name: string, i: number, team: TeamId | null): PlayerState => ({
      id,
      name,
      color: PLAYER_COLORS[i],
      team: teams ? team : null,
      connected: true,
      ready: true,
      health: settings.maxHealth,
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
      joinedAt: now - 60_000 + i,
      protocol: 2,
      motion: 'none',
      bonusPoints: 0,
      bonusClaims: 0,
      shield: null,
      special: null,
    });
    const players = [mk(ME, 'ACE', 0, 0), mk(BOB, 'BOB', 1, 1)];
    if (others >= 2) players.push(mk(CARA, 'CARA', 2, 0));
    this.room = {
      code: 'TEST',
      hostId: host ? ME : BOB,
      phase,
      phaseEndsAt: phase === 'playing' ? now + settings.durationSec * 1000 : phase === 'countdown' ? now + COUNTDOWN_MS : null,
      settings,
      players,
      teamScores: teams ? [0, 0] : null,
      teamPoints: null,
      results: null,
      serverNow: now,
    };
    conn.handler = (msg) => this.handle(msg);
    this.timer = setInterval(() => this.tick(), 100);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  player(id: string): PlayerState | undefined {
    return this.room.players.find((p) => p.id === id);
  }

  snapshot(): RoomSnapshot {
    return structuredClone({ ...this.room, serverNow: Date.now() });
  }

  welcome(): void {
    this.conn.deliver({ t: 'welcome', playerId: ME, token: 'dev-token', room: this.snapshot() });
  }

  broadcastRoom(): void {
    this.conn.deliver({ t: 'room', room: this.snapshot() });
  }

  handle(msg: ClientMessage): void {
    switch (msg.t) {
      case 'shot':
        // The dev harness has no bonus targets: bonus-weapon shots are ignored.
        if (msg.weapon !== 'nova') this.shot(ME, msg.weapon, msg.hit, msg.seq, false);
        break;
      case 'end':
        if (this.room.hostId === ME && (this.room.phase === 'playing' || this.room.phase === 'countdown')) this.end('host_ended');
        break;
      case 'leave':
        this.conn.deliver({ t: 'left', reason: 'left' });
        break;
      case 'signature': {
        const me = this.player(ME);
        if (me) {
          me.signature = msg.signature;
          me.swatch = msg.swatch;
          this.broadcastRoom();
        }
        break;
      }
      case 'ping':
        this.conn.deliver({ t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: Date.now() });
        break;
      default:
        break;
    }
  }

  /**
   * Shot handling as in SPEC §4.3. `forcedDamage` (test helper) replaces the weapon damage table and skips
   * the rate check.
   */
  shot(shooterId: string, weapon: WeaponId, claim: ShotClaim | null, seq: number | null, force: boolean, forcedDamage?: number): ShotEvent | null {
    const now = Date.now();
    const room = this.room;
    const shooter = this.player(shooterId);
    if (room.phase !== 'playing' || !shooter || !shooter.alive) return null;
    if (!force) {
      let bucket = this.shotBuckets.get(shooterId);
      if (!bucket) this.shotBuckets.set(shooterId, (bucket = createShotBucket()));
      if (!takeShotToken(bucket, weapon, now)) return null;
    }
    const nextSeq = seq ?? (this.seqs.get(shooterId) ?? 0) + 1;
    this.seqs.set(shooterId, nextSeq);
    shooter.shots++;
    const e: ShotEvent = { t: 'shot', shooterId, weapon, seq: nextSeq, at: now, hit: null, blocked: null };
    let killed = false;
    if (claim) {
      const target = this.player(claim.targetId);
      const anchor = clampAnchor(claim.anchor);
      let reason: BlockReason | null = null;
      if (!target || target.id === shooterId) reason = 'unknown_target';
      else if (!target.alive) reason = 'dead';
      else if (!target.connected) reason = 'disconnected';
      else if (room.settings.mode === 'teams' && target.team === shooter.team) reason = 'friendly';
      else if (target.protectedUntil !== null && target.protectedUntil > now) reason = 'protected';
      if (reason || !target) {
        e.blocked = { targetId: claim.targetId, reason: reason ?? 'unknown_target', anchor };
      } else {
        const damage = forcedDamage ?? computeDamage(weapon, claim.zone);
        target.health = Math.max(0, target.health - damage);
        shooter.hits++;
        if (claim.zone === 'head') shooter.headshots++;
        killed = target.health === 0;
        if (killed) {
          target.alive = false;
          target.deaths++;
          target.respawnAt = now + room.settings.respawnSec * 1000;
          target.protectedUntil = null;
          shooter.kills++;
          if (room.teamScores) room.teamScores = teamKillTotals(room.players);
        }
        e.hit = { targetId: target.id, zone: claim.zone, damage, health: target.health, killed, anchor };
      }
    }
    this.conn.deliver(e);
    if (killed) {
      this.broadcastRoom();
      const limit = room.settings.killLimit;
      if (limit > 0) {
        const score = room.teamScores ? Math.max(...room.teamScores) : shooter.kills;
        if (score >= limit) this.end('kill_limit');
      }
    }
    return e;
  }

  respawn(id: string): void {
    const p = this.player(id);
    if (!p || p.alive) return;
    const now = Date.now();
    p.alive = true;
    p.health = this.room.settings.maxHealth;
    p.respawnAt = null;
    p.protectedUntil = now + SPAWN_PROTECTION_MS;
    this.conn.deliver({ t: 'respawn', playerId: id, health: p.health, protectedUntil: p.protectedUntil, at: now });
    this.broadcastRoom();
  }

  setPhase(phase: Phase): void {
    const now = Date.now();
    const room = this.room;
    if (phase === 'countdown') {
      for (const p of room.players) {
        Object.assign(p, { health: room.settings.maxHealth, alive: true, respawnAt: null, protectedUntil: null });
        Object.assign(p, { kills: 0, deaths: 0, shots: 0, hits: 0, headshots: 0 });
      }
      room.teamScores = room.settings.mode === 'teams' ? [0, 0] : null;
      room.results = null;
    }
    room.phase = phase;
    room.phaseEndsAt =
      phase === 'countdown' ? now + COUNTDOWN_MS : phase === 'playing' ? now + room.settings.durationSec * 1000 : null;
    if (phase === 'lobby') for (const p of room.players) p.ready = false;
    this.broadcastRoom();
  }

  end(reason: EndReason): void {
    const room = this.room;
    room.phase = 'ended';
    room.phaseEndsAt = null;
    room.results = computeResults(room.players, room.settings.mode, reason, Date.now(), room.teamScores);
    this.broadcastRoom();
  }

  private tick(): void {
    const now = Date.now();
    const room = this.room;
    if (room.phase === 'countdown' && room.phaseEndsAt !== null && now >= room.phaseEndsAt) {
      room.phase = 'playing';
      room.phaseEndsAt = now + room.settings.durationSec * 1000;
      this.broadcastRoom();
    } else if (room.phase === 'playing') {
      for (const p of room.players) if (!p.alive && p.respawnAt !== null && now >= p.respawnAt) this.respawn(p.id);
      if (room.phaseEndsAt !== null && now >= room.phaseEndsAt) this.end('time');
    }
  }
}

// ===========================================================================================================
// AppContext
// ===========================================================================================================

const settings: LocalSettings = {
  name: 'ACE',
  model: param('model', 'lite') === 'full' ? 'full' : 'lite',
  muted: flag('muted'),
  haptics: true,
  showSkeleton: flag('skeleton'),
  leftHanded: flag('left'),
  motionRefused: false,
  look: null,
  testerReport: flag('report'),
};

const delegateParam = param('delegate', 'auto').toUpperCase();
const threadParam = param('thread', 'auto');
let pipeline: VisionPipeline | null = null;

function ensureVision(onProgress?: (stage: string, fraction: number) => void): Promise<VisionPipelineApi> {
  pipeline ??= new VisionPipeline({
    model: settings.model,
    delegate: delegateParam === 'GPU' || delegateParam === 'CPU' ? delegateParam : 'auto',
    thread: threadParam === 'worker' || threadParam === 'main' ? threadParam : 'auto',
  });
  const p = pipeline;
  return p.init(onProgress).then(() => p);
}

const conn = new FakeConnection();
const store = new FakeStore(conn);
const sfx = new Sfx();
sfx.setMuted(settings.muted);
const haptics = new Haptics();
const camera = new Camera();

const screenParam = param('screen', 'game');
const modeParam = param('mode', 'practice') === 'online' ? 'online' : 'practice';
const wantRoom = screenParam === 'calibrate' ? param('room', '1') !== '0' : modeParam === 'online';
const phaseParam = param('phase', 'playing');
const startPhase: Phase = phaseParam === 'countdown' || phaseParam === 'lobby' || phaseParam === 'ended' ? phaseParam : 'playing';
const server: FakeServer | null = wantRoom
  ? new FakeServer(
      conn,
      { ...DEFAULT_SETTINGS, mode: flag('teams') ? 'teams' : 'ffa', place: param('place', 'private') === 'public' ? 'public' : 'private' },
      param('players', '2') === '1' ? 1 : 2,
      startPhase,
      param('host', '1') !== '0',
    )
  : null;
if (server && flag('bobsig')) {
  const saved = loadSavedSignature();
  const bob = server.player(BOB);
  if (saved && bob) {
    bob.signature = saved.signature;
    bob.swatch = saved.swatch;
  }
}
// Apply the welcome synchronously so the screen sees the room on its first frame.
if (server) store.apply({ t: 'welcome', playerId: ME, token: 'dev-token', room: server.snapshot() });

const routes: Route[] = [];
const toasts: Array<{ message: string; kind: string }> = [];
const app = document.getElementById('app') as HTMLElement;
const toastBox = document.getElementById('toasts') as HTMLElement;
let screen: Screen | null = null;

interface NeontagHook {
  route?: string;
  [key: string]: unknown;
}
const hookWindow = window as unknown as { __neontag?: NeontagHook };

function setRoute(name: string): void {
  hookWindow.__neontag = { ...(hookWindow.__neontag ?? {}), route: name };
}

const ctx: AppContext = {
  conn,
  store,
  camera,
  motion: createBrowserMotionSensor(),
  // The fake server runs on this computer's clock.
  clock: { ready: true, errorMs: 1, toServer: (at) => at + Date.now() - performance.now() },
  // The dev harness has no rotate prompt (ADR-0033): never blocked, no lock.
  orientation: { blocked: false, onChange: () => () => undefined, requestLandscape: () => Promise.resolve(false) },
  ensureVision,
  sfx,
  haptics,
  settings,
  saveSettings(patch: Partial<LocalSettings>): void {
    Object.assign(settings, patch);
    if (patch.muted !== undefined) sfx.setMuted(patch.muted);
    if (patch.haptics !== undefined) haptics.setEnabled(patch.haptics);
  },
  navigate(route: Route): void {
    routes.push(route);
    show(route);
  },
  toast(message: string, kind: 'info' | 'error' | 'success' = 'info'): void {
    toasts.push({ message, kind });
    const el = document.createElement('div');
    el.className = `toast toast--${kind}`;
    el.textContent = message;
    toastBox.append(el);
    setTimeout(() => el.remove(), 2500);
  },
};

function show(route: Route): void {
  screen?.unmount();
  screen = null;
  app.replaceChildren();
  setRoute(route.name);
  if (route.name === 'game') {
    screen = createGameScreen(ctx, route.mode);
  } else if (route.name === 'calibrate') {
    screen = createCalibrateScreen(ctx, route.returnTo);
  } else {
    // Stand-in for the app shell's other screens.
    const panel = document.createElement('div');
    panel.className = 'route';
    panel.dataset.testid = `route-${route.name}`;
    const title = document.createElement('h1');
    title.textContent = `Route: ${route.name}`;
    panel.append(title);
    const links: Array<[string, Route]> = [
      ['Practice', { name: 'game', mode: 'practice' }],
      ['Online game', { name: 'game', mode: 'online' }],
      ['Scan outfit', { name: 'calibrate', returnTo: route.name === 'lobby' ? 'lobby' : 'home' }],
    ];
    for (const [label, target] of links) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        sfx.unlock().catch(() => undefined);
        ctx.navigate(target);
      });
      panel.append(b);
    }
    app.append(panel);
    return;
  }
  void screen.mount(app);
}

// ===========================================================================================================
// Test helpers
// ===========================================================================================================

function requireServer(): FakeServer {
  if (!server) throw new Error('No room in this harness mode (use mode=online or screen=calibrate)');
  return server;
}

const helpers = {
  ctx,
  ids: { me: ME, bob: BOB, cara: CARA },
  routes,
  toasts,
  /** Messages the screen sent to the (fake) server. */
  sent: (): ClientMessage[] => conn.sent.slice(),
  /** Authoritative room state. */
  room: (): RoomSnapshot => requireServer().snapshot(),
  /** Another player shoots me (exact damage; ignores the weapon table). */
  hitMe(damage = 20, opts: { shooter?: string; zone?: HitZone; weapon?: WeaponId } = {}): ShotEvent | null {
    const zone = opts.zone ?? 'torso';
    return requireServer().shot(opts.shooter ?? BOB, opts.weapon ?? 'blaster', { targetId: ME, zone, anchor: { u: 0, v: 0.6 } }, null, true, damage);
  },
  /** Any player shoots (weapon damage table; target null = miss). */
  shoot(shooterId: string, targetId: string | null, zone: HitZone = 'torso', weapon: WeaponId = 'blaster'): ShotEvent | null {
    const claim = targetId ? { targetId, zone, anchor: { u: 0.1, v: zone === 'head' ? -0.9 : 0.5 } } : null;
    return requireServer().shot(shooterId, weapon, claim, null, true);
  },
  kill(targetId: string, by: string = BOB): ShotEvent | null {
    const s = requireServer();
    const t = s.player(targetId);
    return s.shot(by, 'rail', { targetId, zone: 'torso', anchor: { u: 0, v: 0.5 } }, null, true, t ? t.health : 999);
  },
  respawn(playerId: string): void {
    requireServer().respawn(playerId);
  },
  setPhase(phase: Phase): void {
    requireServer().setPhase(phase);
  },
  end(reason: EndReason = 'host_ended'): void {
    requireServer().end(reason);
  },
  setConnection(status: ConnectionStatus): void {
    conn.setStatus(status);
  },
  setRtt(ms: number): void {
    conn.rttMs = ms;
  },
  setSignature(playerId: string, signature: number[] | null, swatch: string | null = null): void {
    const s = requireServer();
    const p = s.player(playerId);
    if (!p) return;
    p.signature = signature;
    p.swatch = swatch;
    s.broadcastRoom();
  },
  /** Re-sends the welcome (simulates a reconnect / resume). */
  resync(): void {
    requireServer().welcome();
  },
  unmount(): void {
    screen?.unmount();
    screen = null;
    app.replaceChildren();
    setRoute('none');
  },
  mount(route: Route): void {
    ctx.navigate(route);
  },
  pipelineStats: (): { running: boolean; fps: number } | null => (pipeline ? { running: pipeline.running, fps: pipeline.stats.fps } : null),
  cameraActive: (): boolean => camera.active,
};

(window as unknown as { __game: typeof helpers }).__game = helpers;

const returnTo = param('returnTo', 'lobby') === 'home' ? 'home' : 'lobby';
show(screenParam === 'calibrate' ? { name: 'calibrate', returnTo } : { name: 'game', mode: modeParam });
