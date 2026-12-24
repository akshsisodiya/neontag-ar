import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SocketLike } from '../src/net/Connection';
import { MT_CLOSE_REFUSED, type MtClientMessage } from '../../shared/motionTest';
import { RelayLink } from './link';

const sockets: (SocketLike & { sent: MtClientMessage[]; open(): void; drop(code: number): void })[] = [];
const factory = (): SocketLike => {
  const s = {
    readyState: 0, sent: [] as MtClientMessage[], onopen: null, onclose: null, onmessage: null, onerror: null,
    send: (d: string) => void s.sent.push(JSON.parse(d) as MtClientMessage),
    close: () => (s.readyState = 3),
    open: () => {
      s.readyState = 1;
      s.onopen?.();
    },
    drop: (code: number) => {
      s.readyState = 3;
      s.onclose?.({ code, reason: '' });
    },
  } as SocketLike & { readyState: number; sent: MtClientMessage[]; open(): void; drop(code: number): void };
  sockets.push(s);
  return s;
};

describe('RelayLink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets.length = 0;
  });
  afterEach(() => vi.useRealTimers());
  const greetings = (i: number): string[] => sockets[i].sent.filter((m) => m.t !== 'ping').map((m) => m.t);

  it('says hello again after a lost connection', () => {
    const link = new RelayLink(() => ({ t: 'host' }), 'ws://x', { socketFactory: factory });
    link.connect();
    sockets[0].open();
    sockets[0].drop(1006);
    vi.advanceTimersByTime(3000);
    sockets[1].open();
    expect([greetings(0), greetings(1), link.status]).toEqual([['host'], ['host'], 'open']);
    link.close();
  });

  it('forgets the old clock after the page was in the background', () => {
    const link = new RelayLink(() => ({ t: 'host' }), 'ws://x', { socketFactory: factory });
    link.connect();
    sockets[0].open();
    const answer = (): void => {
      for (const m of sockets[0].sent.splice(0)) if (m.t === 'ping') sockets[0].onmessage?.({ data: JSON.stringify({ t: 'pong', id: m.id, clientTime: m.clientTime, serverTime: m.clientTime + 5000 }) });
    };
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(150);
      answer();
    }
    expect(link.clock.ready).toBe(true);
    link.wake();
    expect(link.clock.ready).toBe(false);
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(150);
      answer();
    }
    expect(link.clock.ready).toBe(true);
    link.close();
  });

  it('stops after a refusal, tells it once, and can be started again', () => {
    const seen: string[] = [];
    const link = new RelayLink(() => ({ t: 'host' }), 'ws://x', { socketFactory: factory });
    link.onStatus = (s) => seen.push(s);
    link.connect();
    sockets[0].open();
    sockets[0].onmessage?.({ data: JSON.stringify({ t: 'error', code: 'NOT_FOUND', message: 'No test.' }) });
    sockets[0].drop(MT_CLOSE_REFUSED);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    expect(link.reason).toBe('No test.');
    expect(link.testOver).toBe(true);
    expect(seen.filter((s) => s === 'closed')).toHaveLength(1);
    link.connect();
    expect(sockets).toHaveLength(2);
    expect(link.testOver).toBe(false);
    sockets[1].open();
    expect(link.status).toBe('open');
    expect(greetings(1)).toEqual(['host']);
    link.close();
  });
});
