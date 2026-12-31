// Which address a client has, behind a hosting proxy too (ADR-0046).
//
// The result is only used to group clients for the limits in addressLimits.ts, and every doubt ends in "unknown", which is
// never limited: a wrong setting may switch the limits off, but must not make all players share one address.

import { BlockList, isIP } from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';

/**
 * Who may tell us the client's address (TRUST_PROXY).
 * - off: nobody, the socket's address counts.
 * - hops: the server is reachable only through its proxies; the client is the n-th address from the right of X-Forwarded-For.
 * - list: these proxies; the client is the right-most address of X-Forwarded-For that is not one of them.
 */
export type TrustProxy = { kind: 'off' } | { kind: 'hops'; hops: number } | { kind: 'list'; contains: (address: string) => boolean };

export const TRUST_NOBODY: TrustProxy = { kind: 'off' };
const MAX_HOPS = 10;

export interface ClientAddressConfig {
  trust: TrustProxy;
  /** Lower-case name of a header in which the trusted proxy puts the client's address, instead of X-Forwarded-For. */
  header: string | null;
}

/** `unknown`: no usable public address, so no limits per address. `key` groups clients: an IPv4 address or an IPv6 /64. */
export type ClientAddress = { key: string; source: 'socket' | 'forwarded' | 'header' } | { key: null; source: 'unknown' };

const UNKNOWN: ClientAddress = { key: null, source: 'unknown' };

type Subnet = readonly [string, number];

function blockList(subnets: readonly Subnet[]): (address: string) => boolean {
  const list = new BlockList();
  for (const [net, prefix] of subnets) list.addSubnet(net, prefix, isIP(net) === 6 ? 'ipv6' : 'ipv4');
  return (address) => list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/** Home networks, containers, loopback, carrier-internal: phones on one Wi-Fi, or a proxy, never somebody on the internet. */
const PRIVATE_SUBNETS: readonly Subnet[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
];
const isPrivate = blockList(PRIVATE_SUBNETS);

/**
 * Cloudflare's own addresses (cloudflare.com/ips). In X-Forwarded-For they mean that one more proxy was in front than
 * TRUST_PROXY says: thousands of players would share them.
 */
const isCloudflare = blockList([
  ['173.245.48.0', 20],
  ['103.21.244.0', 22],
  ['103.22.200.0', 22],
  ['103.31.4.0', 22],
  ['141.101.64.0', 18],
  ['108.162.192.0', 18],
  ['190.93.240.0', 20],
  ['188.114.96.0', 20],
  ['197.234.240.0', 22],
  ['198.41.128.0', 17],
  ['162.158.0.0', 15],
  ['104.16.0.0', 13],
  ['104.24.0.0', 14],
  ['172.64.0.0', 13],
  ['131.0.72.0', 22],
  ['2400:cb00::', 32],
  ['2606:4700::', 32],
  ['2803:f800::', 32],
  ['2405:b500::', 32],
  ['2405:8100::', 32],
  ['2a06:98c0::', 29],
  ['2c0f:f248::', 32],
]);

/** The eight groups of a valid IPv6 address. */
function ipv6Groups(address: string): number[] {
  // The URL parser writes every spelling the same way, a trailing IPv4 part included.
  const [head = '', tail] = new URL(`http://[${address}]/`).hostname.slice(1, -1).split('::');
  const groups = (s: string): number[] => (s === '' ? [] : s.split(':').map((g) => parseInt(g, 16)));
  const left = groups(head);
  if (tail === undefined) return left;
  const right = groups(tail);
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/**
 * One address as a proxy or a socket writes it (`1.2.3.4`, `1.2.3.4:5678`, `[2001:db8::1]:443`, `::ffff:1.2.3.4`, `fe80::1%eth0`)
 * in a single spelling; null when it is not an address.
 */
export function parseAddress(raw: string | undefined): string | null {
  let s = raw?.trim() ?? '';
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed) s = bracketed[1]!;
  else if (/^[\d.]+:\d+$/.test(s)) s = s.slice(0, s.indexOf(':'));
  s = s.replace(/%.*$/, '');
  const version = isIP(s);
  if (version === 4) return s;
  if (version !== 6) return null;
  const g = ipv6Groups(s);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join('.');
  return g.map((x) => x.toString(16)).join(':');
}

/** One customer usually has a whole /64 of IPv6, so that is what counts as one address. */
function groupKey(address: string): string {
  return isIP(address) === 4 ? address : `${address.split(':').slice(0, 4).join(':')}::/64`;
}

/** TRUST_PROXY: empty / 0 / off, a number of hops, or proxy addresses and CIDRs ("private" = every private network). */
export function parseTrustProxy(raw: string | undefined): TrustProxy | { error: string } {
  const text = raw?.trim() ?? '';
  if (/^(|0|off|false|no)$/i.test(text)) return TRUST_NOBODY;
  if (/^\d+$/.test(text)) {
    const hops = Number(text);
    return hops <= MAX_HOPS ? { kind: 'hops', hops } : { error: `Invalid TRUST_PROXY: at most ${MAX_HOPS} hops` };
  }
  const subnets: Subnet[] = [];
  for (const part of text.split(',').map((p) => p.trim())) {
    if (part.toLowerCase() === 'private') {
      subnets.push(...PRIVATE_SUBNETS);
      continue;
    }
    const [net = '', bits, ...rest] = part.split('/');
    const address = parseAddress(net);
    const max = address === null ? 0 : isIP(address) === 4 ? 32 : 128;
    const prefix = bits === undefined ? max : /^\d+$/.test(bits) ? Number(bits) : 0;
    if (address === null || rest.length > 0 || prefix < 1 || prefix > max) {
      return { error: `Invalid TRUST_PROXY: "${part}" is not a number of hops, an address, a CIDR or "private"` };
    }
    subnets.push([address, prefix]);
  }
  return { kind: 'list', contains: blockList(subnets) };
}

function forwardedClient(trust: TrustProxy, header: string | string[] | undefined): string | null {
  // Every proxy adds the address it saw at the right end; what stands further left may be the client's own invention.
  const chain = String(header ?? '').split(',');
  if (trust.kind === 'hops') return parseAddress(chain[chain.length - trust.hops]);
  if (trust.kind === 'list') {
    for (let i = chain.length - 1; i >= 0; i--) {
      const address = parseAddress(chain[i]);
      if (address === null || !trust.contains(address)) return address;
    }
  }
  return null;
}

export function resolveClientAddress(peer: string | undefined, headers: IncomingHttpHeaders, cfg: ClientAddressConfig): ClientAddress {
  const direct = parseAddress(peer);
  const { trust } = cfg;
  const trusted = trust.kind === 'hops' || (trust.kind === 'list' && direct !== null && trust.contains(direct));
  if (!trusted) return direct === null || isPrivate(direct) ? UNKNOWN : { key: groupKey(direct), source: 'socket' };
  if (cfg.header !== null) {
    // Sent twice, Node joins the values: not an address, so unknown.
    const address = parseAddress(String(headers[cfg.header] ?? ''));
    return address === null || isPrivate(address) ? UNKNOWN : { key: groupKey(address), source: 'header' };
  }
  const address = forwardedClient(trust, headers['x-forwarded-for']);
  return address === null || isPrivate(address) || isCloudflare(address) ? UNKNOWN : { key: groupKey(address), source: 'forwarded' };
}
