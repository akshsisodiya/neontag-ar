import { describe, expect, it } from 'vitest';
import { AddressLimits, DEFAULT_ADDRESS_LIMITS } from './addressLimits';

const A = '198.51.100.7';
const B = '198.51.100.8';
const conn = (inRoom = false) => ({ inRoom });

describe('AddressLimits', () => {
  it('closes the oldest socket outside a room for a new one, never one in a room', () => {
    const l = new AddressLimits({ maxWaiting: 2 });
    const [a, b, c, d, e] = [conn(true), conn(), conn(), conn(), conn()];
    for (const x of [a, b, c]) expect(l.connect(A, x, 0)).toBeNull();
    expect(l.connect(A, d, 0)).toBe(b);
    expect(l.connect(B, conn(), 0)).toBeNull();
    c.inRoom = true; // joined meanwhile
    expect(l.connect(A, e, 0)).toBeNull();
    l.disconnect(A, d);
    expect(l.connect(A, conn(), 0)).toBeNull();
    expect(l.connect(A, conn(), 0)).toBe(e);
  });

  it('caps the players in rooms per address and frees their places', () => {
    const l = new AddressLimits({ maxInRoom: 2 });
    const [a, b] = [conn(true), conn(true)];
    l.connect(A, a, 0);
    l.connect(A, conn(), 0);
    expect(l.roomsFull(A)).toBe(false);
    l.connect(A, b, 0);
    expect(l.roomsFull(A)).toBe(true);
    expect(l.roomsFull(B)).toBe(false);
    b.inRoom = false;
    expect(l.roomsFull(A)).toBe(false);
  });

  it('caps the movement test sockets per address and frees them again', () => {
    const l = new AddressLimits({ maxTestSockets: 1 });
    const release = l.connectTest(A, 0);
    expect(l.connectTest(A, 0)).toBeNull();
    expect(l.connectTest(B, 0)).not.toBeNull();
    release!();
    expect(l.connectTest(A, 0)).not.toBeNull();
  });

  it('never limits an unknown address', () => {
    const l = new AddressLimits({ maxInRoom: 0, maxWaiting: 0, maxTestSockets: 0, createBurst: 1, joinFailureBurst: 1 });
    for (let i = 0; i < 20; i++) {
      expect(l.connect(null, conn(), 0)).toBeNull();
      expect(l.roomsFull(null)).toBe(false);
      expect(l.connectTest(null, 0)).not.toBeNull();
      expect(l.takeCreate(null, 0)).toBe(true);
      l.joinFailed(null, 0);
      expect(l.joinBlocked(null, 0)).toBe(false);
    }
    expect(l.size).toBe(0);
  });

  it('forgets idle addresses, but not a limit in use', () => {
    const l = new AddressLimits({ createBurst: 2, createPerSec: 0.02 });
    const c = conn();
    l.connect(A, c, 0);
    l.takeCreate(B, 0);
    l.sweep(20_000);
    expect(l.size).toBe(2);
    l.disconnect(A, c);
    l.sweep(40_000);
    expect(l.size).toBe(1); // B's token is not back yet
    l.sweep(60_000);
    expect(l.size).toBe(0);
  });

  it('remembers a bounded number of addresses; the ones beyond it are not limited', () => {
    const l = new AddressLimits({ maxAddresses: 3, maxWaiting: 1 });
    for (let i = 0; i < 100; i++) expect(l.connect(`198.51.100.${i}`, conn(), 0)).toBeNull();
    expect(l.size).toBe(3);
    expect(l.connect('198.51.100.99', conn(), 0)).toBeNull();
    expect(l.connect('198.51.100.0', conn(), 0)).not.toBeNull();
  });

  it('tags are stable while the server runs and different after a restart', () => {
    const l = new AddressLimits();
    expect(l.tag(A)).toMatch(/^[0-9a-f]{8}$/);
    expect(l.tag(A)).toBe(l.tag(A));
    expect(l.tag(A)).not.toBe(l.tag(B));
    expect(new AddressLimits().tag(A)).not.toBe(l.tag(A));
  });

  it('the defaults leave room for many groups behind one address', () => {
    expect(DEFAULT_ADDRESS_LIMITS.maxInRoom).toBeGreaterThanOrEqual(8 * 40);
    expect(DEFAULT_ADDRESS_LIMITS.createBurst).toBeGreaterThanOrEqual(20);
  });
});
