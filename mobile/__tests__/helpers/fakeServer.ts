// A global WebSocket whose server side the test plays by hand. Like React Native's on Android, it can still open after a
// close() while it was connecting.

import type { ClientMessage, PlayerState, RoomSnapshot, ServerMessage } from '../../src/logic';
import { DEFAULT_SETTINGS } from '../../src/logic';

export class FakeSocket {
  static all: FakeSocket[] = [];
  static get last(): FakeSocket {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
  readyState = 0;
  readonly sent: ClientMessage[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    const msg = JSON.parse(data) as ClientMessage;
    this.sent.push(msg);
    // Without answers to its pings the connection counts as dead after a while.
    if (msg.t === 'ping') void Promise.resolve().then(() => this.deliver({ t: 'pong', id: msg.id, clientTime: msg.clientTime, serverTime: Date.now() }));
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.closed = false;
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: 'connection lost' });
  }
  deliver(msg: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  /** Messages of the app itself, without the pings. */
  get requests(): ClientMessage[] {
    return this.sent.filter((m) => m.t !== 'ping');
  }
}

export function player(id: string, patch: Partial<PlayerState> = {}): PlayerState {
  return {
    id, name: id, color: '#8FD3CA', team: null, connected: true, ready: false, health: 100, alive: true, respawnAt: null, protectedUntil: null,
    kills: 0, deaths: 0, shots: 0, hits: 0, headshots: 0, signature: null, swatch: null, joinedAt: 0, protocol: 2, motion: 'none', bonusPoints: 0, bonusClaims: 0,
    shield: null, special: null, ...patch,
  };
}

export function room(patch: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    code: 'K7QX', hostId: 'me', phase: 'lobby', phaseEndsAt: null, settings: { ...DEFAULT_SETTINGS, place: 'public' }, players: [player('me')], teamScores: null,
    teamPoints: null, results: null, serverNow: Date.now(), ...patch,
  };
}
