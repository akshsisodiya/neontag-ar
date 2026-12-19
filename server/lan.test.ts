import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { certificateIps, getLanAddresses, lanUrls, localHostnames, urlHost } from './lan';

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({
  address,
  netmask: '255.255.255.0',
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  internal,
  cidr: `${address}/24`,
});
const v6 = (address: string, internal = false): NetworkInterfaceInfo => ({
  address,
  netmask: 'ffff:ffff:ffff:ffff::',
  family: 'IPv6',
  mac: '00:00:00:00:00:00',
  internal,
  cidr: `${address}/64`,
  scopeid: 0,
});

describe('getLanAddresses', () => {
  it('lists reachable addresses, Wi-Fi style private IPv4 first, virtual interfaces and IPv6 last', () => {
    const list = getLanAddresses({
      lo: [v4('127.0.0.1', true), v6('::1', true)],
      docker0: [v4('172.17.0.1')],
      eth0: [v4('10.1.2.3'), v6('fe80::1'), v6('2001:db8::5')],
      wlan0: [v4('192.168.1.23'), v4('169.254.10.10')],
      tailscale0: [v4('100.101.102.103')],
      dup: [v4('192.168.1.23')],
    });
    expect(list.map((a) => a.address)).toEqual(['192.168.1.23', '10.1.2.3', '172.17.0.1', '100.101.102.103', '2001:db8::5']);
    expect(list[0]).toEqual({ address: '192.168.1.23', family: 4, iface: 'wlan0' });
    expect(list.at(-1)?.family).toBe(6);
  });

  it('accepts the numeric family of older Node versions', () => {
    const legacy = { ...v4('192.168.0.9'), family: 4 } as unknown as NetworkInterfaceInfo;
    expect(getLanAddresses({ en0: [legacy] })).toEqual([{ address: '192.168.0.9', family: 4, iface: 'en0' }]);
  });

  it('returns an empty list without interfaces', () => {
    expect(getLanAddresses({})).toEqual([]);
    expect(getLanAddresses({ lo: [v4('127.0.0.1', true)] })).toEqual([]);
  });

  it('works on the real machine', () => {
    for (const a of getLanAddresses()) expect([4, 6]).toContain(a.family);
  });
});

describe('URL helpers', () => {
  it('builds IPv4 URLs only and brackets IPv6 hosts', () => {
    const addrs = [
      { address: '192.168.1.2', family: 4 as const, iface: 'wlan0' },
      { address: '2001:db8::1', family: 6 as const, iface: 'wlan0' },
    ];
    expect(lanUrls('https', 8443, addrs)).toEqual(['https://192.168.1.2:8443']);
    expect(urlHost('2001:db8::1')).toBe('[2001:db8::1]');
    expect(urlHost('10.0.0.1')).toBe('10.0.0.1');
  });

  it('localHostnames: localhost + valid machine names (+ .local)', () => {
    expect(localHostnames('MyLaptop')).toEqual(['localhost', 'mylaptop', 'mylaptop.local']);
    expect(localHostnames('box.lan')).toEqual(['localhost', 'box.lan']);
    expect(localHostnames('studio.local')).toEqual(['localhost', 'studio.local']);
    expect(localHostnames('bad_name!')).toEqual(['localhost']);
    expect(localHostnames('localhost')).toEqual(['localhost']);
  });

  it('puts only the advertised IPv4 addresses into the certificate (rotating IPv6 must not re-issue it)', () => {
    const lan = [
      { address: '192.168.1.5', family: 4 as const, iface: 'en0', rank: 0 },
      { address: '2001:db8::aaaa', family: 6 as const, iface: 'en0', rank: 20 },
      { address: 'fd00::1', family: 6 as const, iface: 'en0', rank: 20 },
    ];
    expect(certificateIps(lan)).toEqual(['192.168.1.5']);
    expect(lanUrls('https', 8787, lan)).toEqual(['https://192.168.1.5:8787']);
  });
});
