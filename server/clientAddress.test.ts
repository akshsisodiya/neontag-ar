import { describe, expect, it } from 'vitest';
import { parseAddress, parseTrustProxy, resolveClientAddress, type ClientAddressConfig, type TrustProxy } from './clientAddress';

const trust = (v: string): TrustProxy => {
  const t = parseTrustProxy(v);
  if ('error' in t) throw new Error(t.error);
  return t;
};
const cfg = (v: string, header: string | null = null): ClientAddressConfig => ({ trust: trust(v), header });
const xff = (v: string) => ({ 'x-forwarded-for': v });
const unknown = { key: null, source: 'unknown' };

describe('parseAddress', () => {
  it('writes every spelling of an address the same way', () => {
    expect(parseAddress(' 198.51.100.7 ')).toBe('198.51.100.7');
    expect(parseAddress('198.51.100.7:51234')).toBe('198.51.100.7');
    expect(parseAddress('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(parseAddress('::FFFF:c633:6407')).toBe('198.51.100.7');
    expect(parseAddress('[2001:DB8::1]:443')).toBe('2001:db8:0:0:0:0:0:1');
    expect(parseAddress('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8:0:0:0:0:0:1');
    expect(parseAddress('fe80::1%eth0')).toBe('fe80:0:0:0:0:0:0:1');
    expect(parseAddress('::')).toBe('0:0:0:0:0:0:0:0');
  });

  it('refuses everything else', () => {
    for (const bad of [undefined, '', 'unknown', '_hidden', '1.2.3', '1.2.3.4, 5.6.7.8', '1.2.3.4.5', '[1::2', 'localhost']) expect(parseAddress(bad)).toBeNull();
  });
});

describe('parseTrustProxy', () => {
  it('is off by default', () => {
    for (const v of [undefined, '', ' ', '0', 'off', 'false']) expect(parseTrustProxy(v)).toEqual({ kind: 'off' });
  });

  it('takes a number of hops or proxies, and explains mistakes', () => {
    expect(parseTrustProxy('2')).toEqual({ kind: 'hops', hops: 2 });
    expect(parseTrustProxy('private, 198.51.100.0/24, 2001:db8::/32')).toMatchObject({ kind: 'list' });
    for (const bad of ['99', '-1', 'true', '10.0.0.0/33', '10.0.0.0/x', '10.0.0.0/8/8', '10.0.0.0/0', 'proxy.example', '10.0.0.1,']) {
      expect(parseTrustProxy(bad)).toHaveProperty('error');
    }
  });
});

describe('resolveClientAddress', () => {
  it('off: the socket counts and headers are ignored', () => {
    const headers = { ...xff('192.0.2.9'), 'cf-connecting-ip': '192.0.2.9' };
    expect(resolveClientAddress('::ffff:198.51.100.7', headers, cfg(''))).toEqual({ key: '198.51.100.7', source: 'socket' });
  });

  it('a private or missing socket address is unknown: a home network, or a proxy nobody told us about', () => {
    for (const peer of [undefined, '127.0.0.1', '::1', '10.20.1.4', '192.168.0.12', '172.18.0.3', '100.64.9.9', 'fd00::5', 'fe80::1%eth0', '::ffff:10.0.0.1']) {
      expect(resolveClientAddress(peer, xff('192.0.2.9'), cfg(''))).toEqual(unknown);
    }
  });

  it('a listed proxy is believed, anybody else is not', () => {
    const c = cfg('private');
    expect(resolveClientAddress('198.51.100.7', xff('192.0.2.9'), c)).toEqual({ key: '198.51.100.7', source: 'socket' });
    expect(resolveClientAddress('10.0.0.1', xff('192.0.2.9'), c)).toEqual({ key: '192.0.2.9', source: 'forwarded' });
  });

  it('a list takes the right-most address that is not a proxy, whatever the client wrote to the left', () => {
    const c = cfg('private, 198.51.100.0/24');
    expect(resolveClientAddress('10.0.0.1', xff('1.1.1.1, 192.0.2.9, 198.51.100.4, 10.0.0.9'), c).key).toBe('192.0.2.9');
    expect(resolveClientAddress('10.0.0.1', xff('192.0.2.9, garbage, 10.0.0.9'), c)).toEqual(unknown);
    expect(resolveClientAddress('10.0.0.1', xff('10.0.0.8, 10.0.0.9'), c)).toEqual(unknown);
  });

  it('hops count from the right; a chain that is too short is unknown', () => {
    const chain = xff('1.1.1.1, 192.0.2.9, 198.51.100.4');
    expect(resolveClientAddress('10.0.0.1', chain, cfg('1')).key).toBe('198.51.100.4');
    expect(resolveClientAddress('10.0.0.1', chain, cfg('2')).key).toBe('192.0.2.9');
    expect(resolveClientAddress('10.0.0.1', chain, cfg('4'))).toEqual(unknown);
    expect(resolveClientAddress('10.0.0.1', {}, cfg('1'))).toEqual(unknown);
  });

  it('too few hops end at a proxy: unknown, so players never share one', () => {
    expect(resolveClientAddress('10.0.0.1', xff('192.0.2.9, 10.3.3.3'), cfg('1'))).toEqual(unknown);
    expect(resolveClientAddress('10.0.0.1', xff('192.0.2.9, 172.68.1.2'), cfg('1'))).toEqual(unknown); // Cloudflare
    expect(resolveClientAddress('10.0.0.1', xff('192.0.2.9, 2606:4700::1'), cfg('1'))).toEqual(unknown);
  });

  it('a header of the platform replaces X-Forwarded-For and has no fallback', () => {
    const c = cfg('1', 'cf-connecting-ip');
    const get = (ip: string) => resolveClientAddress('10.0.0.1', { ...xff('1.1.1.1'), 'cf-connecting-ip': ip }, c);
    expect(get('192.0.2.9')).toEqual({ key: '192.0.2.9', source: 'header' });
    expect(get('192.0.2.9, 192.0.2.10')).toEqual(unknown); // sent twice
    expect(get('10.0.0.5')).toEqual(unknown);
    expect(resolveClientAddress('10.0.0.1', xff('1.1.1.1'), c)).toEqual(unknown);
    // Not from the proxy: not believed.
    expect(resolveClientAddress('198.51.100.7', { 'cf-connecting-ip': '192.0.2.9' }, cfg('private', 'cf-connecting-ip')).key).toBe('198.51.100.7');
  });

  it('groups IPv6 by /64', () => {
    const key = (ip: string) => resolveClientAddress(ip, {}, cfg('')).key;
    expect(key('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(key('2001:db8:1:2:ffff::9')).toBe(key('2001:db8:1:2::1'));
    expect(key('2001:db8:1:3::1')).not.toBe(key('2001:db8:1:2::1'));
  });
});
