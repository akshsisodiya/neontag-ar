// The real game server (server/RoomManager.ts) inside the page, with a WebSocket that ends in it, and the other players of a room.

import { RoomManager, type ClientSession } from '../../server/RoomManager';
import { PROTOCOL_VERSION, SERVER_TICK_MS } from '../../shared/constants';
import type { ClientMessage, ServerMessage } from '../../shared/protocol';
import type { HitZone, PlayerState, RoomSnapshot, WeaponId } from '../src/logic';

const LATENCY_MS = 16;
let seed = 4711;
const manager = new RoomManager({ random: () => (seed = (seed * 16807) % 2147483647) / 2147483647 });
setInterval(() => manager.tick(), SERVER_TICK_MS);

export const net = {
  /** False: no connection gets through any more. */
  up: true,
  sockets: new Set<PreviewSocket>(),
  drop(): void {
    net.up = false;
    for (const s of [...net.sockets]) s.end();
  },
};

class PreviewSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  private session: ClientSession | null = null;

  constructor(readonly url: string) {
    if (net.up) setTimeout(() => this.open(), LATENCY_MS);
  }
  private open(): void {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    net.sockets.add(this);
    this.session = manager.connect({
      send: (data) => void setTimeout(() => this.readyState === 1 && this.onmessage?.({ data }), LATENCY_MS),
      close: () => this.end(),
    });
    this.onopen?.();
  }
  send(data: string): void {
    const { session } = this;
    if (session) setTimeout(() => manager.message(session, data), LATENCY_MS);
  }
  close(): void {
    this.end();
  }
  end(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    net.sockets.delete(this);
    if (this.session) manager.disconnect(this.session);
    this.onclose?.({ code: 1006, reason: '' });
  }
}
Object.assign(window, { WebSocket: PreviewSocket });

/** Somebody else in the room. What they do reaches the server at once. */
export class Bot {
  id = '';
  room: RoomSnapshot | null = null;
  private seq = 0;
  private readonly session: ClientSession;

  constructor(readonly name: string, code: string | null) {
    this.session = manager.connect({ send: (data) => this.hear(JSON.parse(data) as ServerMessage), close: () => undefined });
    this.send(code === null ? { t: 'create', v: PROTOCOL_VERSION, name } : { t: 'join', v: PROTOCOL_VERSION, code, name });
  }
  private hear(msg: ServerMessage): void {
    if (msg.t === 'welcome') this.id = msg.playerId;
    if (msg.t === 'welcome' || msg.t === 'room') this.room = msg.room;
    if (msg.t === 'error') throw new Error(`${this.name}: ${msg.message}`);
  }
  send(msg: ClientMessage): void {
    manager.message(this.session, JSON.stringify(msg));
  }
  shoot(target: string, weapon: WeaponId = 'rifle', zone: HitZone = 'torso'): void {
    this.send({ t: 'shot', seq: ++this.seq, weapon, hit: { targetId: target, zone, anchor: { u: 0, v: 0.5 } } });
  }
  offline(): void {
    manager.disconnect(this.session);
  }
}

export const snapshot = (code: string): RoomSnapshot | null => manager.getRoom(code)?.snapshot(Date.now()) ?? null;
export const everybody = (code: string): PlayerState[] => snapshot(code)?.players ?? [];
