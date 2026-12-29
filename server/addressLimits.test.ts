import { describe, expect, it } from 'vitest';
import { AddressLimits, DEFAULT_ADDRESS_LIMITS } from './addressLimits';

const A = '198.51.100.7';
const B = '198.51.100.8';

describe('AddressLimits', () => {
  it('caps open connections per address and frees them again', () => {
    const l = new AddressLimits({ maxConnections: 2 });
    const release = l.connect(A, 0);
    expect(l.connect(A, 0)).not.toBeNull();
    expect(l.connect(A, 0)).toBeNull();
    expect(l.connect(B, 0)).not.toBeNull();
    release!();
    expect(l.connect(A, 0)).not.toBeNull();
    expect(l.connect(A, 0)).toBeNull();
  });

  it('never limits an unknown address', () => {
    const l = new AddressLimits({ maxConnections: 1, createBurst: 1, joinFailureBurst: 1 });
    for (let i = 0; i < 20; i++) {
      expect(l.connect(null, 0)).not.toBeNull();
      expect(l.takeCreate(null, 0)).toBe(true);
      l.joinFailed(null, 0);
      expect(l.joinBlocked(null, 0)).toBe(false);
    }
    expect(l.size).toBe(0);
  });

  it('forgets idle addresses, but not a limit in use', () => {
    const l = new AddressLimits({ createBurst: 2, createPerSec: 0.02 });
    const release = l.connect(A, 0);
    l.takeCreate(B, 0);
    l.sweep(20_000);
    expect(l.size).toBe(2);
    release!();
    l.sweep(40_000);
    expect(l.size).toBe(1); // B's token is not back yet
    l.sweep(60_000);
    expect(l.size).toBe(0);
  });

  it('remembers a bounded number of addresses; the ones beyond it are not limited', () => {
    const l = new AddressLimits({ maxAddresses: 3, maxConnections: 1 });
    for (let i = 0; i < 100; i++) expect(l.connect(`198.51.100.${i}`, 0)).not.toBeNull();
    expect(l.size).toBe(3);
    expect(l.connect('198.51.100.99', 0)).not.toBeNull();
    expect(l.connect('198.51.100.0', 0)).toBeNull();
  });

  it('tags are stable while the server runs and different after a restart', () => {
    const l = new AddressLimits();
    expect(l.tag(A)).toMatch(/^[0-9a-f]{8}$/);
    expect(l.tag(A)).toBe(l.tag(A));
    expect(l.tag(A)).not.toBe(l.tag(B));
    expect(new AddressLimits().tag(A)).not.toBe(l.tag(A));
  });

  it('the defaults leave room for many groups behind one address', () => {
    expect(DEFAULT_ADDRESS_LIMITS.maxConnections).toBeGreaterThanOrEqual(8 * 40);
    expect(DEFAULT_ADDRESS_LIMITS.createBurst).toBeGreaterThanOrEqual(20);
  });
});
