// What the firewall refused: "Camera tried to reach Laptop 41 times (file
// sharing)". Counting is off until turned on: a `netui_watch` section in the
// firewall config (fw4 ignores the type) makes netui's firewall script
// (/usr/share/netui/limits.sh) count new TCP/UDP connections fw4 rejects from
// the router's local networks, in two nft sets keyed by source, destination,
// protocol and port, each kept a week after its last attempt. netui.traffic
// blocked returns the sets as nft prints them; they are parsed here.

import type { UciConfig } from '../api/types';
import { bool, type UciOp } from '../api/uci';
import { inSubnet, isIPv4 } from '../lib/ip';
import { serviceOfPort } from './access';
import { clientAddresses, displayName, type Client } from './clients';
import { networkLabel, type Subnet } from './network';
import { includeOps } from './speedLimit';

export const WATCH_TYPE = 'netui_watch';
export const WATCH_SECTION = 'netui_watch';

/** netui.traffic blocked */
export interface BlockedReply {
  on: boolean;
  partial: boolean;
  v4: string;
  v6: string;
}

export interface Attempt {
  src: string;
  dst: string;
  proto: 'tcp' | 'udp';
  port: number;
  count: number;
  /** Seconds since the last one. */
  agoS: number;
}

/** "6d23h59m59s995ms" -> seconds. */
export function parseDuration(s: string): number {
  let total = 0;
  for (const m of s.matchAll(/(\d+)(ms|d|h|m|s)/g)) {
    const n = Number(m[1]);
    total += m[2] === 'd' ? n * 86400 : m[2] === 'h' ? n * 3600 : m[2] === 'm' ? n * 60 : m[2] === 's' ? n : n / 1000;
  }
  return total;
}

/** One set as `nft list set` prints it. */
export function parseBlockedSet(text: string): Attempt[] {
  const timeout = parseDuration(/^\s*timeout (\S+)/m.exec(text)?.[1] ?? '7d');
  // (A list cut short by the size limit has no closing brace: what was read still counts.)
  const body = /elements = \{([\s\S]*?)(?:\}|$)/.exec(text)?.[1];
  if (!body) return [];
  const out: Attempt[] = [];
  for (const raw of body.split(',')) {
    const m = /^\s*(\S+) \. (\S+) \. (tcp|udp) \. (\d+)(?: counter packets (\d+) bytes \d+)?(?: expires (\S+))?/.exec(raw);
    if (!m) continue;
    const expires = m[6] ? parseDuration(m[6]) : timeout;
    out.push({ src: m[1]!, dst: m[2]!, proto: m[3] as 'tcp' | 'udp', port: Number(m[4]), count: Number(m[5] ?? 1), agoS: Math.max(0, Math.round(timeout - expires)) });
  }
  return out;
}

/** Entries each list holds (the firewall script's set size): past this, new attempts are not recorded. */
export const BLOCKED_CAPACITY = 1024;

/** Whether a list is full. The two (IPv4, IPv6) fill up separately. */
export const blockedFull = (r: BlockedReply): boolean => [r.v4, r.v6].some((t) => parseBlockedSet(t).length >= BLOCKED_CAPACITY - 8);

export function parseBlocked(r: BlockedReply): Attempt[] {
  return [...parseBlockedSet(r.v4), ...parseBlockedSet(r.v6)];
}

// ---------------------------------------------------------------------------
// Who and what

export type End =
  | { kind: 'device'; client: Client; label: string; network?: string }
  | { kind: 'router'; label: string }
  | { kind: 'address'; label: string; network?: string };

function endOf(ip: string, clients: Client[], subnets: Subnet[]): End {
  const lc = ip.toLowerCase();
  if (subnets.some((s) => s.gateway === ip)) return { kind: 'router', label: 'This router' };
  const client = clients.find((c) => clientAddresses(c).some((a) => a.toLowerCase() === lc));
  if (client) return { kind: 'device', client, label: displayName(client), network: client.network };
  const net = isIPv4(ip) ? subnets.find((s) => inSubnet(ip, s.address, s.prefix))?.network : undefined;
  return { kind: 'address', label: ip, network: net };
}

const endKey = (e: End) => (e.kind === 'device' ? `d:${e.client.mac}` : e.kind === 'router' ? 'router' : `a:${e.label}`);

export interface AttemptGroup {
  key: string;
  from: End;
  to: End;
  count: number;
  /** "File sharing", "Port 8080 (TCP)", most tried first. */
  services: string[];
  agoS: number;
}

function service(a: Attempt): string {
  return serviceOfPort(a.port) ?? `Port ${a.port} (${a.proto.toUpperCase()})`;
}

/** Attempts by who tried what, most attempts first. */
export function groupAttempts(attempts: Attempt[], clients: Client[], subnets: Subnet[]): AttemptGroup[] {
  const groups = new Map<string, AttemptGroup & { by: Map<string, number> }>();
  for (const a of attempts) {
    const from = endOf(a.src, clients, subnets);
    const to = endOf(a.dst, clients, subnets);
    const key = `${endKey(from)}>${endKey(to)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, from, to, count: 0, services: [], agoS: Infinity, by: new Map() }));
    g.count += a.count;
    g.agoS = Math.min(g.agoS, a.agoS);
    const s = service(a);
    g.by.set(s, (g.by.get(s) ?? 0) + a.count);
  }
  return [...groups.values()]
    .map(({ by, ...g }) => ({ ...g, services: [...by].sort((x, y) => y[1] - x[1]).map(([s]) => s) }))
    .sort((a, b) => b.count - a.count || a.agoS - b.agoS);
}

/** "Camera (IoT)" */
export function endLabel(e: End): string {
  const net = e.kind !== 'router' ? e.network : undefined;
  return net ? `${e.label} (${networkLabel(net)})` : e.label;
}

export function agoLabel(s: number): string {
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// ---------------------------------------------------------------------------
// On and off

export const watchOn = (fw: UciConfig): boolean => fw[WATCH_SECTION]?.['.type'] === WATCH_TYPE && bool(fw[WATCH_SECTION]?.enabled, true);

/** Ops that turn counting on or off; on also puts the firewall script's include in place. */
export function watchOps(fw: UciConfig, on: boolean): UciOp[] {
  const s = fw[WATCH_SECTION];
  if (!on) return s ? [{ op: 'delete', config: 'firewall', section: WATCH_SECTION }] : [];
  const ops: UciOp[] =
    s?.['.type'] === WATCH_TYPE
      ? bool(s.enabled, true)
        ? []
        : [{ op: 'set', config: 'firewall', section: WATCH_SECTION, values: { enabled: '1' } }]
      : [...(s ? [{ op: 'delete' as const, config: 'firewall' as const, section: WATCH_SECTION }] : []), { op: 'add', config: 'firewall', type: WATCH_TYPE, name: WATCH_SECTION, values: { enabled: '1' } }];
  return [...ops, ...includeOps(fw)];
}
