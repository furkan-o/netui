// Sharing between networks, in plain terms: "Guests can cast to Living room
// TV". Each share is one fw4 rule from a network or device to a device or
// network, named netui_share_<verb>_<n> so netui can read it back as a
// sentence (fw4 warns about unknown options, not about section names).
//
// A share opens the way; devices still have to find each other. Casting,
// printing and shared folders are found by multicast DNS, which never leaves
// its own network. With the discovery relay add-on installed, netui keeps a
// `netui_discovery` section in the firewall config (fw4 ignores the type):
// the networks that take part in shares and the service types their verbs
// need. netui's firewall script (/usr/share/netui/limits.sh) turns it into the
// relay's config on every firewall start and reload, so it goes through
// apply/rollback with the shares. The relay passes announcements of those
// types between those networks only; the rules alone decide who may connect.

import type { UciConfig, UciValue } from '../api/types';
import { list, sectionsOfType, str, type UciOp } from '../api/uci';
import { inSubnet, parseCidr } from '../lib/ip';
import { clientSettings, clientSettingsOps, displayName, frameMac, type Client } from './clients';
import { networkLabel, type Subnet } from './network';
import { zoneList, zoneOfNetwork, type Zone } from './policy';
import { includeOps } from './speedLimit';

export type ShareVerb = 'cast' | 'print' | 'files' | 'all';

export interface VerbInfo {
  /** Completes "<who> can ... <what>". */
  phrase: string;
  /** For a list of what is allowed: "casting and streaming". */
  noun: string;
  /** On an arrow or a button: "Cast". */
  short: string;
  hint: string;
  proto?: string;
  ports?: string[];
  /** Multicast DNS service types the discovery relay passes for it. */
  services: string[];
}

// Service types as devices announce them (RFC 6763 names). Casting has no
// single standard: these are the protocols TVs, speakers and streaming sticks
// announce themselves with.
const CAST = ['_googlecast._tcp', '_airplay._tcp', '_raop._tcp', '_spotify-connect._tcp'];
const PRINT = ['_ipp._tcp', '_ipps._tcp', '_printer._tcp', '_pdl-datastream._tcp', '_uscan._tcp', '_uscans._tcp', '_scanner._tcp'];
const FILES = ['_smb._tcp', '_afpovertcp._tcp', '_adisk._tcp'];

export const VERBS: Record<ShareVerb, VerbInfo> = {
  cast: {
    phrase: 'cast and stream to',
    noun: 'casting and streaming',
    short: 'Cast',
    hint: 'Play video or music from a phone or computer on a TV or speaker. Casting needs many kinds of connection, so this opens all of them to that device, like “reach everything”. Apps that play from the internet work; showing photos or videos stored on the phone may not, because the TV then has to connect back.',
    services: CAST,
  },
  print: {
    phrase: 'print and scan on',
    noun: 'printing and scanning',
    short: 'Print',
    hint: 'Print and scan from an app or computer. Ink levels, and scanning started at the printer’s own buttons, may not work.',
    proto: 'tcp',
    ports: ['80', '443', '515', '631', '9100'],
    services: PRINT,
  },
  files: {
    phrase: 'open shared folders on',
    noun: 'shared folders',
    short: 'Folders',
    hint: 'Open shared folders on a computer or storage box. If it does not show up by itself, type its address in the file manager.',
    proto: 'tcp',
    ports: ['139', '445', '548'],
    services: FILES,
  },
  all: {
    phrase: 'reach everything on',
    noun: 'everything',
    short: 'Everything',
    hint: 'Every kind of connection.',
    proto: 'all',
    services: [...CAST, ...PRINT, ...FILES],
  },
};

export const VERB_ORDER: ShareVerb[] = ['cast', 'print', 'files', 'all'];

/** A side of a share. */
export type Party = { kind: 'network'; network: string } | { kind: 'device'; mac?: string; ip?: string };

export interface Share {
  section: string;
  name: string;
  verb: ShareVerb;
  enabled: boolean;
  src: Party;
  dest: Party;
  /** The rule's zones: where a party's network comes from while a device is away. */
  srcZone?: string;
  destZone?: string;
}

export interface ShareContext {
  fw: UciConfig;
  dhcp?: UciConfig;
  subnets: Subnet[];
  clients: Client[];
}

export const SHARE_SECTION = /^netui_share_(cast|print|files|all)_\d+$/;

/** The verb of a share's rule section, if it is one. */
export const shareVerbOf = (section: string) => SHARE_SECTION.exec(section)?.[1] as ShareVerb | undefined;

const cidr = (s: Subnet) => `${s.address}/${s.prefix}`;

/** The subnet a CIDR string names exactly, if any. */
function subnetByCidr(v: string, subnets: Subnet[]): Subnet | undefined {
  const c = parseCidr(v);
  return c ? subnets.find((s) => s.address === c.address && s.prefix === c.prefix) : undefined;
}

function partyOf(addr: string | undefined, mac: string | undefined, zone: Zone | undefined, subnets: Subnet[]): Party {
  if (mac) return { kind: 'device', mac: mac.toLowerCase() };
  if (addr) {
    const net = subnetByCidr(addr, subnets);
    if (net) return { kind: 'network', network: net.network };
    return { kind: 'device', ip: addr.split('/')[0] };
  }
  return { kind: 'network', network: zone?.networks[0] ?? '' };
}

/** netui's shares, in config order. */
export function sharesOf(fw: UciConfig, subnets: Subnet[]): Share[] {
  const zones = zoneList(fw);
  const zone = (n: string | undefined) => zones.find((z) => z.name === n);
  return sectionsOfType(fw, 'rule').flatMap((s) => {
    const verb = shareVerbOf(s['.name']);
    if (!verb) return [];
    return [
      {
        section: s['.name'],
        name: str(s.name) ?? s['.name'],
        verb,
        enabled: str(s.enabled) !== '0',
        src: partyOf(list(s.src_ip)[0], list(s.src_mac)[0], zone(str(s.src)), subnets),
        dest: partyOf(list(s.dest_ip)[0], undefined, zone(str(s.dest)), subnets),
        srcZone: str(s.src),
        destZone: str(s.dest),
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Resolving a party to what the firewall sees

interface Endpoint {
  label: string;
  /** Network id, when known. */
  network?: string;
  zone?: Zone;
  client?: Client;
  mac?: string;
  ip?: string;
  /** For a network: its subnet. */
  subnet?: Subnet;
}

function clientFor(p: Party, clients: Client[]): Client | undefined {
  if (p.kind !== 'device') return undefined;
  // A share names the MAC the router hears: behind a repeater, the repeater's WiFi address.
  if (p.mac) return clients.find((c) => c.mac === p.mac) ?? clients.find((c) => frameMac(c) === p.mac);
  return clients.find((c) => c.reservation?.ip === p.ip) ?? clients.find((c) => c.ip === p.ip);
}

function resolve(p: Party, ctx: ShareContext): Endpoint {
  if (p.kind === 'network') {
    const subnet = ctx.subnets.find((s) => s.network === p.network);
    return { label: networkLabel(p.network), network: p.network, zone: zoneOfNetwork(ctx.fw, p.network), subnet };
  }
  const client = clientFor(p, ctx.clients);
  const ip = client?.reservation?.ip ?? client?.ip ?? p.ip;
  const network = client?.network ?? (ip ? ctx.subnets.find((s) => inSubnet(ip, s.address, s.prefix))?.network : undefined);
  return {
    label: client ? displayName(client) : (p.mac ?? p.ip ?? 'Unknown device'),
    network,
    zone: network ? zoneOfNetwork(ctx.fw, network) : undefined,
    client,
    mac: client?.mac ?? p.mac,
    ip,
  };
}

export function partyLabel(p: Party, ctx: ShareContext): string {
  return resolve(p, ctx).label;
}

/** The network a party is on, when netui can tell. */
export function partyNetwork(p: Party, ctx: ShareContext): string | undefined {
  return resolve(p, ctx).network;
}

// ---------------------------------------------------------------------------
// Discovery relay

export const DISCOVERY_TYPE = 'netui_discovery';
export const DISCOVERY_SECTION = 'netui_discovery';
/** Rules that let a zone's devices reach the relay (multicast DNS to the router). */
const MDNS_RULE = /^netui_mdns_\w+$/;

export interface Discovery {
  networks: string[];
  services: string[];
}

/** What the relay should pass for these shares: networks in two or more, each verb's service types. */
export function discoveryFor(shares: Share[], ctx: ShareContext): Discovery {
  const networks = new Set<string>();
  const services = new Set<string>();
  for (const s of shares) {
    if (!s.enabled) continue;
    // A device that is away right now: its zone's network, when the zone has one.
    const only = (zone: string | undefined) => {
      const nets = zoneList(ctx.fw).find((z) => z.name === zone)?.networks ?? [];
      return nets.length === 1 ? nets[0] : undefined;
    };
    const a = partyNetwork(s.src, ctx) ?? only(s.srcZone);
    const b = partyNetwork(s.dest, ctx) ?? only(s.destZone);
    if (!a || !b || a === b) continue;
    networks.add(a);
    networks.add(b);
    VERBS[s.verb].services.forEach((t) => services.add(t));
  }
  return networks.size >= 2 ? { networks: [...networks].sort(), services: [...services].sort() } : { networks: [], services: [] };
}

/** The relay as configured now. */
export function discoveryOf(fw: UciConfig): Discovery {
  const s = fw[DISCOVERY_SECTION];
  return s?.['.type'] === DISCOVERY_TYPE ? { networks: list(s.network), services: list(s.service) } : { networks: [], services: [] };
}

const isAcceptInput = (fw: UciConfig, z: Zone) => {
  const p = (str(fw[z.section]?.input) ?? str(sectionsOfType(fw, 'defaults')[0]?.input) ?? 'REJECT').toUpperCase();
  return p !== '' && 'ACCEPT'.startsWith(p);
};

/**
 * Ops that make the relay section and its multicast DNS rules match `want`:
 * one rule per zone whose input policy would refuse the relay's packets.
 * With nothing to relay, both go. The firewall script's include goes in with
 * the first relay and stays, like the speed limits'.
 */
export function discoveryOps(fw: UciConfig, want: Discovery): UciOp[] {
  const ops: UciOp[] = [];
  const on = want.networks.length >= 2 && want.services.length > 0;
  const have = discoveryOf(fw);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  if (!on) {
    if (fw[DISCOVERY_SECTION]) ops.push({ op: 'delete', config: 'firewall', section: DISCOVERY_SECTION });
  } else if (fw[DISCOVERY_SECTION]?.['.type'] !== DISCOVERY_TYPE) {
    if (fw[DISCOVERY_SECTION]) ops.push({ op: 'delete', config: 'firewall', section: DISCOVERY_SECTION });
    ops.push({ op: 'add', config: 'firewall', type: DISCOVERY_TYPE, name: DISCOVERY_SECTION, values: { network: want.networks, service: want.services } });
  } else if (!same(have.networks, want.networks) || !same(have.services, want.services)) {
    ops.push({ op: 'set', config: 'firewall', section: DISCOVERY_SECTION, values: { network: want.networks, service: want.services } });
  }

  const zones = on
    ? [...new Set(want.networks.map((n) => zoneOfNetwork(fw, n)).filter((z): z is Zone => !!z && !z.internet && !isAcceptInput(fw, z)))]
    : [];
  const wanted = new Map(zones.map((z) => [`netui_mdns_${z.name.replace(/\W/g, '_')}`, z]));
  for (const r of sectionsOfType(fw, 'rule')) {
    if (MDNS_RULE.test(r['.name']) && !wanted.has(r['.name'])) ops.push({ op: 'delete', config: 'firewall', section: r['.name'] });
  }
  for (const [name, z] of wanted) {
    if (fw[name]) continue;
    const values: Record<string, UciValue> = { name: `Discovery relay from ${networkLabel(z.networks[0] ?? z.name)}`, src: z.name, proto: 'udp', dest_port: '5353', target: 'ACCEPT' };
    ops.push({ op: 'add', config: 'firewall', type: 'rule', name, values });
  }
  if (on) ops.push(...includeOps(fw));
  return ops;
}

// ---------------------------------------------------------------------------
// Adding and removing

export interface ShareDraft {
  verb: ShareVerb;
  src: Party;
  dest: Party;
}

export type SharePlan =
  | { ok: true; ops: UciOp[]; sentence: string; notes: string[] }
  | { ok: false; error: string };

function nextSection(fw: UciConfig, verb: ShareVerb): string {
  for (let n = 1; ; n++) if (!fw[`netui_share_${verb}_${n}`]) return `netui_share_${verb}_${n}`;
}

/** Whether a zone holds networks besides this one, so a rule needs its subnet. */
const shared = (z: Zone, network: string) => z.networks.some((n) => n !== network);

/** "<who> can <verb> <what>" with the devices' names as they are now (a share's stored name is from when it was made). */
export function sentence(d: ShareDraft, ctx: ShareContext): string {
  return `${partyLabel(d.src, ctx)} can ${VERBS[d.verb].phrase} ${partyLabel(d.dest, ctx)}`;
}

/** The sentence for a share section, by its section name; undefined for anything else. */
export function shareSentenceOf(section: string, ctx: ShareContext): string | undefined {
  const s = sharesOf(ctx.fw, ctx.subnets).find((x) => x.section === section);
  // A side netui cannot name (a zone without networks): the stored name says more.
  return s && partyLabel(s.src, ctx) && partyLabel(s.dest, ctx) ? sentence(s, ctx) : undefined;
}

/**
 * A device gets a new name: shares that name it say so in their stored name
 * too (what LuCI and Change History show), in the same change.
 */
export function renameShareOps(c: Client, name: string, ctx: ShareContext): UciOp[] {
  if (!name || name === displayName(c)) return [];
  const renamed = { ...ctx, clients: ctx.clients.map((x) => (x.mac === c.mac ? { ...x, name } : x)) };
  return sharesOf(ctx.fw, ctx.subnets).flatMap((s) => {
    const names = [s.src, s.dest].some((p) => clientFor(p, ctx.clients)?.mac === c.mac);
    const now = sentence(s, renamed);
    return names && now !== s.name ? [{ op: 'set' as const, config: 'firewall', section: s.section, values: { name: now } }] : [];
  });
}

/**
 * Plan a share. `relay`: the discovery relay is installed, so the plan keeps
 * its config in step; without it, a note says devices may not find each other.
 */
export function planShare(d: ShareDraft, ctx: ShareContext, relay = false): SharePlan {
  const src = resolve(d.src, ctx);
  const dest = resolve(d.dest, ctx);
  const info = VERBS[d.verb];
  const notes: string[] = [];
  const ops: UciOp[] = [];

  if (d.src.kind === 'device' && !src.network) return { ok: false, error: `${src.label} is not connected right now.` };
  if (d.dest.kind === 'device' && !dest.ip) return { ok: false, error: `${dest.label} has no address yet.` };
  if (!src.zone) return { ok: false, error: `${src.label} is not in any firewall zone.` };
  if (!dest.zone) return { ok: false, error: `${dest.label} is not in any firewall zone.` };
  if (src.zone.internet || dest.zone.internet) return { ok: false, error: 'Sharing is between local networks only.' };
  if (src.network === dest.network) {
    return {
      ok: false,
      error: `Both are on ${networkLabel(src.network!)}. Devices on the same network reach each other directly.`,
    };
  }

  const name = sentence(d, ctx);
  const values: Record<string, UciValue> = { name, src: src.zone.name, dest: dest.zone.name, target: 'ACCEPT' };
  if (d.src.kind === 'device') {
    values.src_mac = [(src.client ? frameMac(src.client) : src.mac!).toUpperCase()];
    if (src.client?.randomMac) {
      notes.push(`${src.label} uses a private WiFi address (a random hardware address) that can change. If the share stops working, share with its whole network instead.`);
    }
  } else if (shared(src.zone, src.network!) && src.subnet) {
    values.src_ip = [cidr(src.subnet)];
  }
  if (d.dest.kind === 'device') {
    values.dest_ip = [dest.ip!];
    const c = dest.client;
    if (c && !c.reservation?.ip && ctx.dhcp) {
      ops.push(...clientSettingsOps({ ...clientSettings(c), fixedIp: true, ip: dest.ip! }, c, ctx.dhcp));
      notes.push(`${dest.label} keeps the address ${dest.ip} from now on, so the rule keeps pointing at it.`);
    }
  } else if (shared(dest.zone, dest.network!) && dest.subnet) {
    values.dest_ip = [cidr(dest.subnet)];
  }
  if (info.proto) values.proto = info.proto;
  if (info.ports) values.dest_port = info.ports;

  const section = nextSection(ctx.fw, d.verb);
  ops.unshift({ op: 'add', config: 'firewall', type: 'rule', name: section, values });
  if (relay) {
    const after: Share = { section, name, verb: d.verb, enabled: true, src: d.src, dest: d.dest, srcZone: src.zone.name, destZone: dest.zone.name };
    ops.push(...discoveryOps(ctx.fw, discoveryFor([...sharesOf(ctx.fw, ctx.subnets), after], ctx)));
    notes.push(`The discovery relay passes the names of such devices between the networks you share with, so apps on ${src.network ? networkLabel(src.network) : 'the other network'} find ${dest.label}.`);
  } else if (d.verb !== 'all') {
    notes.push(`Apps on ${src.network ? networkLabel(src.network) : 'the other network'} can connect to ${dest.label} but may not find it by themselves: install the discovery relay (offered here once you share) so they do.`);
  }
  return { ok: true, ops, sentence: name, notes };
}

export function removeShareOps(s: Share, ctx: ShareContext, relay = false): UciOp[] {
  const ops: UciOp[] = [{ op: 'delete', config: 'firewall', section: s.section }];
  // Without the relay installed, a relay section left from before is only tidied up.
  if (relay || ctx.fw[DISCOVERY_SECTION]) {
    ops.push(...discoveryOps(ctx.fw, discoveryFor(sharesOf(ctx.fw, ctx.subnets).filter((x) => x.section !== s.section), ctx)));
  }
  return ops;
}

/** Ops that bring the relay in step with the shares as they are (after installing it, say). */
export function syncDiscoveryOps(ctx: ShareContext): UciOp[] {
  return discoveryOps(ctx.fw, discoveryFor(sharesOf(ctx.fw, ctx.subnets), ctx));
}
