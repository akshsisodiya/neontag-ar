// Helpers for the match tests: a fake connection, room snapshots and people in front of the camera (no DOM needed).
// Only imported by *.test.ts files.

import { DEFAULT_SETTINGS } from '../../../shared/constants';
import type { ClientMessage, PlayerState, RoomSnapshot, ServerMessage } from '../../../shared/protocol';
import { makeDetected, makeFrame, syntheticDescriptor, uprightPose } from '../ar/test-helpers';
import { quatFromEuler, type Quat } from '../ar/devicePose';
import type { ConnectionApi, ConnectionStatus, CropRect, DetectedPose, DetectionFrame, MotionSensorApi, MotionState, RenderTarget, RoomStoreApi } from '../types';
import type { HudView } from './hudView';
import type { MatchPorts } from './matchPorts';

/** Server clock minus performance.now() in the match tests. */
export const SERVER_OFFSET = 1_000_000;

export class FakeConn implements ConnectionApi {
  status: ConnectionStatus = 'open';
  rttMs = 42;
  readonly lastCloseCode = null;
  readonly sent: ClientMessage[] = [];
  onSend: (msg: ClientMessage) => void = () => undefined;
  private readonly msgCbs = new Set<(m: ServerMessage) => void>();
  private readonly statusCbs = new Set<(s: ConnectionStatus) => void>();
  constructor(private readonly now: () => number) {}
  connect(): void {}
  close(): void {}
  send(msg: ClientMessage): boolean {
    if (this.status !== 'open') return false;
    this.sent.push(msg);
    this.onSend(msg);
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
    return this.now() + SERVER_OFFSET;
  }
  get listeners(): number {
    return this.msgCbs.size + this.statusCbs.size;
  }
  setStatus(s: ConnectionStatus): void {
    this.status = s;
    for (const cb of [...this.statusCbs]) cb(s);
  }
  receive(m: ServerMessage): void {
    for (const cb of [...this.msgCbs]) cb(m);
  }
}

export function testPlayer(id: string, extra: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id.toUpperCase(),
    color: '#00E5FF',
    team: null,
    connected: true,
    ready: true,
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
    protocol: 3,
    motion: 'ok',
    bonusPoints: 0,
    bonusClaims: 0,
    shield: null,
    special: null,
    ...extra,
  };
}

/** Outfits that are easy to tell apart. */
export const OUTFIT = { me: syntheticDescriptor(20, 20), anna: syntheticDescriptor(3, 5), bo: syntheticDescriptor(14, 16) };

/** p1 = me, p2 = Anna, p3 = Bo. */
export function testRoom(extra: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    code: 'ABCD',
    hostId: 'p1',
    phase: 'playing',
    phaseEndsAt: SERVER_OFFSET + 600_000,
    settings: { ...DEFAULT_SETTINGS },
    players: [
      testPlayer('p1', { name: 'Me', signature: OUTFIT.me }),
      testPlayer('p2', { name: 'Anna', color: '#FF4D8D', signature: OUTFIT.anna }),
      testPlayer('p3', { name: 'Bo', color: '#FFD24D', signature: OUTFIT.bo }),
    ],
    teamScores: null,
    results: null,
    teamPoints: null,
    serverNow: SERVER_OFFSET,
    ...extra,
  };
}

/** Somebody about 3 m away. `aim`: which part is at the centre of the picture's height. */
export function person(cx: number, outfit: number[] | null, aim: 'torso' | 'head' = 'torso'): DetectedPose {
  return makeDetected(uprightPose({ cx, shoulderY: aim === 'torso' ? 0.4 : 0.6, shoulderW: 0.11, torsoH: 0.22, thighH: 0.17 }), outfit);
}

export function picture(at: number, ...people: DetectedPose[]): DetectionFrame {
  return makeFrame(people, at);
}

/** A phone held level in landscape, turned `turn` degrees to the left. */
export class FakeSensor implements MotionSensorApi {
  state: MotionState = 'active';
  permission: MotionSensorApi['permission'] = 'not_needed';
  needsGesture = false;
  turn = 0;
  angle = 90;
  requests = 0;
  request(): Promise<MotionState> {
    this.requests++;
    return Promise.resolve(this.state);
  }
  start(): void {}
  stop(): void {}
  clearSamples(): void {}
  readPose(_at: number, out: Quat): boolean {
    quatFromEuler(this.turn, 0, -90, out);
    return true;
  }
  screenAngle(): number {
    return this.angle;
  }
}

/** Ports for MatchEngine that write down what the match does: `calls` = "fx.fire", "sfx.play hit", ...; and the last picture. */
export function fakePorts(now: () => number, conn: MatchPorts['conn'], store: RoomStoreApi) {
  const calls: string[] = [];
  const args = new Map<string, unknown[]>();
  const recorder = (prefix: string, own: object = {}): never =>
    new Proxy(own, {
      get: (o, key: string) =>
        key in o
          ? (Reflect.get(o, key) as unknown)
          : (...a: unknown[]) => {
              calls.push(prefix === 'sfx' || prefix === 'haptics' ? `${prefix}.${key} ${String(a[0])}` : `${prefix}.${key}`);
              args.set(`${prefix}.${key}`, a);
            },
    }) as never;
  const state = {
    calls,
    /** Arguments of the last call, e.g. of "fx.confirmHit". */
    args,
    motion: new FakeSensor(),
    camera: { facing: 'environment' as 'environment' | 'user', videoWidth: 1280, videoHeight: 720 },
    /** Names of the people and drones handed to the drawing in the last frame; null = somebody without a name. */
    drawn: [] as Array<string | null>,
    crosshair: '',
    hud: null as HudView | null,
    crops: [] as CropRect[],
    detecting: true,
    blocked: false,
    refused: false,
    zoom: 1,
  };
  const ports: MatchPorts = {
    store,
    conn,
    clock: { ready: true, errorMs: 5, toServer: (t) => t + SERVER_OFFSET },
    motion: state.motion,
    camera: state.camera,
    detector: { running: () => state.detecting, setCrop: (c) => void state.crops.push(c) },
    fx: recorder('fx', {
      render: (_now: number, targets: RenderTarget[], h: { crosshair: string }) => {
        state.drawn = targets.map((t) => t.label?.name ?? null);
        state.crosshair = h.crosshair;
      },
    }),
    hud: recorder('hud', { update: (v: HudView) => void (state.hud = v), tick: () => undefined, setMotion: () => undefined }),
    sfx: recorder('sfx'),
    haptics: recorder('haptics'),
    settings: { showSkeleton: false, leftHanded: false },
    now,
    inputBlocked: () => state.blocked,
    movementRefused: () => state.refused,
    releaseControls: () => void calls.push('releaseControls'),
    showCamera: (zoom) => void (state.zoom = zoom),
  };
  return { ports, state };
}
