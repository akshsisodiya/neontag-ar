// LAN address discovery, for the startup banner (phone URLs) and the self-signed certificate SANs.

import { hostname, networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

export interface LanAddress {
  address: string;
  family: 4 | 6;
  iface: string;
}

type InterfaceMap = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Virtual / tunnel interfaces that phones on the Wi-Fi cannot reach (listed last). */
const VIRTUAL_IFACE_RE = /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|kube|tun|tap|utun|zt|wg|tailscale|lxc|lxd)/i;

function ipv4Rank(ip: string): number {
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  const m = /^172\.(\d+)\./.exec(ip);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return 2;
  return 3; // public / CGNAT (100.64/10) / other
}

/**
 * Non-internal addresses a phone on the same network might use: IPv4 first (Wi-Fi-style private
 * ranges first, virtual interfaces last), then global / unique-local IPv6. Link-local addresses
 * (169.254/16, fe80::/10) are skipped: they cannot go into certificates or typed URLs.
 */
export function getLanAddresses(interfaces: InterfaceMap = networkInterfaces()): LanAddress[] {
  const out: (LanAddress & { rank: number })[] = [];
  const seen = new Set<string>();
  for (const [iface, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal) continue;
      // Node < 18.4 reported the family as a number.
      const fam = String(info.family);
      const family: 4 | 6 | null = fam === 'IPv4' || fam === '4' ? 4 : fam === 'IPv6' || fam === '6' ? 6 : null;
      if (family === null || seen.has(info.address)) continue;
      if (family === 4 && info.address.startsWith('169.254.')) continue;
      if (family === 6 && /^fe[89ab]/i.test(info.address)) continue;
      seen.add(info.address);
      const virtualPenalty = VIRTUAL_IFACE_RE.test(iface) ? 10 : 0;
      const rank = (family === 4 ? ipv4Rank(info.address) : 20) + virtualPenalty;
      out.push({ address: info.address, family, iface, rank });
    }
  }
  out.sort((a, b) => a.rank - b.rank);
  return out.map(({ rank: _rank, ...a }) => a);
}

/** Host part of a URL for an address (IPv6 in brackets). */
export function urlHost(address: string): string {
  return address.includes(':') ? `[${address}]` : address;
}

/**
 * Addresses for the self-signed certificate's SANs: exactly the IPv4 ones phones are given (lanUrls). IPv6
 * global / unique-local addresses are left out on purpose: temporary privacy addresses rotate (typically
 * daily), and any SAN change regenerates the certificate, making every phone accept the warning again.
 */
export function certificateIps(addresses: readonly LanAddress[]): string[] {
  return addresses.filter((a) => a.family === 4).map((a) => a.address);
}

/** URLs phones can open, IPv4 only (nobody types IPv6 addresses). */
export function lanUrls(protocol: 'http' | 'https', port: number, addresses: readonly LanAddress[]): string[] {
  return addresses.filter((a) => a.family === 4).map((a) => `${protocol}://${a.address}:${port}`);
}

/** DNS names for the certificate: localhost, the machine name and its mDNS (.local) name. */
export function localHostnames(name: string = hostname()): string[] {
  const names = ['localhost'];
  const label = name.trim().toLowerCase();
  // Only plain DNS names are valid SAN entries.
  if (/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(label) && label !== 'localhost') {
    names.push(label);
    if (!label.endsWith('.local') && !label.includes('.')) names.push(`${label}.local`);
  }
  return names;
}
