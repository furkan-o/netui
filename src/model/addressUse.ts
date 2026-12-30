// Rules that name a device by its address: firewall rules and port forwards
// (shares, traffic rules, the DMZ, the VPN service's chosen devices), the VPN
// service's routing rules, the per-device internet choice, local DNS names
// and who may open ports (UPnP). A device is
// only reliably at an address with a DHCP reservation, so:
//   addressUsers   every place that names an address,
//   followAddressOps  moves them all when the reservation's address changes,
//   addressHold    whether an address is fixed to a device, only leased, or nobody's.
// The firewall cannot match a destination by MAC (a packet routed between
// networks carries the router's MAC, not the device's), hence addresses.

import type { UciConfig, UciSection, UciValue } from '../api/types';
import { list, sectionsOfType, str, type UciOp } from '../api/uci';
import { inSubnet, isIPv4 } from '../lib/ip';
import { clientSettings, clientSettingsOps, displayName, type Client } from './clients';
import { DMZ_NAME } from './firewall';
import type { Subnet } from './network';
import { zoneOfNetwork } from './policy';
import { shareSentenceOf } from './sharing';
import { RULE_PREFIX, ruleOwner } from './trafficRules';

export interface AddressConfigs {
  firewall?: UciConfig;
  network?: UciConfig;
  mwan3?: UciConfig;
  dhcp?: UciConfig;
  upnpd?: UciConfig;
  /** Shares are described with today's device names when these are given. */
  clients?: Client[];
  subnets?: Subnet[];
}

type Pkg = 'firewall' | 'network' | 'mwan3' | 'dhcp' | 'upnpd';

export interface AddressUse {
  config: Pkg;
  section: string;
  /** "Port forward: Plex", "Share: laptop can print and scan on printer". */
  label: string;
}

/** Which options of which section types can name a device. */
const WHERE: { config: Pkg; types: string[]; keys: string[] }[] = [
  { config: 'firewall', types: ['rule', 'redirect'], keys: ['src_ip', 'dest_ip'] },
  { config: 'network', types: ['rule', 'rule6'], keys: ['src', 'dest'] },
  { config: 'mwan3', types: ['rule'], keys: ['src_ip'] },
  // Local DNS names: records, and dnsmasq's wildcard entries ("/home.lan/192.168.1.5").
  { config: 'dhcp', types: ['domain'], keys: ['ip'] },
  { config: 'dhcp', types: ['dnsmasq'], keys: ['address'] },
  { config: 'upnpd', types: ['perm_rule'], keys: ['int_addr'] },
];

/** The address itself, the address as a one-host prefix, or a DNS entry that ends in it (preserving optional leading "!"). */
const names = (v: string, ip: string) => {
  const s = v.replace(/^!/, '');
  return s === ip || s === `${ip}/32` || (s.startsWith('/') && s.endsWith(`/${ip}`));
};
const move = (v: string, from: string, to: string) => {
  const neg = v.startsWith('!') ? '!' : '';
  const s = neg ? v.slice(1) : v;
  if (!names(s, from)) return v;
  return neg + (s === `${from}/32` ? `${to}/32` : s.startsWith('/') ? `${s.slice(0, -from.length)}${to}` : to);
};

function label(config: Pkg, s: UciSection, cfg: AddressConfigs, ip: string): string {
  const name = str(s.name) ?? '';
  if (config === 'upnpd') return 'May open ports (UPnP)';
  if (config === 'dhcp') {
    const wild = list(s.address).find((v) => names(v, ip));
    return `DNS name: ${wild ? `*.${wild.split('/')[1]}` : name || 'Unnamed'}`;
  }
  if (config === 'mwan3') return 'Internet choice for one device';
  if (config === 'network') return s['.name'].startsWith('netui_vpnclient_') ? 'VPN service: chosen devices' : `Routing rule ${s['.name']}`;
  if (s['.type'] === 'redirect') return name === DMZ_NAME ? 'DMZ' : `Port forward: ${name || 'Unnamed'}`;
  if (/^netui_share_/.test(s['.name'])) {
    const now = cfg.firewall && cfg.clients && cfg.subnets ? shareSentenceOf(s['.name'], { fw: cfg.firewall, clients: cfg.clients, subnets: cfg.subnets }) : undefined;
    return `Share: ${now ?? name}`;
  }
  if (name.startsWith(RULE_PREFIX)) return `Traffic rule: ${name.slice(RULE_PREFIX.length)}`;
  const owner = ruleOwner(s);
  return owner && owner.label !== 'netui' ? owner.label : `Traffic rule: ${name || s['.name']}`;
}

export function addressUsers(ip: string, cfg: AddressConfigs): AddressUse[] {
  if (!ip) return [];
  const out: AddressUse[] = [];
  for (const w of WHERE) {
    const c = cfg[w.config];
    if (!c) continue;
    for (const t of w.types) {
      for (const s of sectionsOfType(c, t)) {
        if (!w.keys.some((k) => list(s[k]).some((v) => names(v, ip)))) continue;
        const l = label(w.config, s, cfg, ip);
        if (!out.some((u) => u.label === l)) out.push({ config: w.config, section: s['.name'], label: l });
      }
    }
  }
  return out;
}

/** The firewall zone of a local address. */
function zoneAt(ip: string, cfg: AddressConfigs): string | undefined {
  const network = cfg.subnets?.find((n) => inSubnet(ip, n.address, n.prefix))?.network;
  return network && cfg.firewall ? zoneOfNetwork(cfg.firewall, network)?.name : undefined;
}

/**
 * Ops that point every user of `from` at `to` instead, keeping each option's
 * form (list or string, with or without /32). An address on another network is
 * in another firewall zone: a rule that names the old zone names the new one,
 * or it would never match again.
 */
export function followAddressOps(from: string, to: string, cfg: AddressConfigs): UciOp[] {
  if (!from || !to || from === to) return [];
  const oldZone = zoneAt(from, cfg);
  const newZone = zoneAt(to, cfg);
  const ops: UciOp[] = [];
  for (const w of WHERE) {
    const c = cfg[w.config];
    if (!c) continue;
    for (const t of w.types) {
      for (const s of sectionsOfType(c, t)) {
        const values: Record<string, UciValue> = {};
        for (const k of w.keys) {
          const v = s[k];
          if (v === undefined || !list(v).some((x) => names(x, from))) continue;
          values[k] = Array.isArray(v)
            ? v.map((x) => move(x, from, to))
            : String(v)
                .split(/(\s+)/)
                .map((x) => (x.trim() ? move(x, from, to) : x))
                .join('');
          // (Only where the rule names nothing else on that side: another address may still be in the old zone.)
          const side = k === 'dest_ip' ? 'dest' : 'src';
          if (w.config === 'firewall' && oldZone && newZone && oldZone !== newZone && str(s[side]) === oldZone && list(v).length === 1) values[side] = newZone;
        }
        if (Object.keys(values).length) ops.push({ op: 'set', config: w.config, section: s['.name'], values });
      }
    }
  }
  return ops;
}

export type AddressHold =
  /** Reserved: DHCP always gives it to this device (client unknown if it was never seen). */
  | { state: 'fixed'; client?: Client; name?: string }
  /** Leased to this device for now: DHCP may give it to another one later. */
  | { state: 'loose'; client: Client }
  /** No device has it and none is promised it. */
  | { state: 'none' };

/** For a single local address; undefined for subnets, ranges and addresses outside the local networks. */
export function addressHold(value: string, ctx: { clients: Client[]; dhcp?: UciConfig; subnets: Subnet[] }): AddressHold | undefined {
  const ip = value.replace(/\/32$/, '');
  if (!isIPv4(ip) || !ctx.subnets.some((s) => inSubnet(ip, s.address, s.prefix))) return undefined;
  // The router's own address: it does not move.
  if (ctx.subnets.some((s) => s.gateway === ip)) return undefined;
  const host = ctx.dhcp && sectionsOfType(ctx.dhcp, 'host').find((h) => str(h.ip) === ip);
  if (host) return { state: 'fixed', client: ctx.clients.find((c) => c.reservation?.section === host['.name']), name: str(host.name) };
  const client = ctx.clients.find((c) => c.ip === ip);
  return client ? { state: 'loose', client } : { state: 'none' };
}

/** Reserve the address a device has now, so rules that name it keep finding it. */
export function keepAddressOps(c: Client, dhcp: UciConfig): UciOp[] {
  return c.ip ? clientSettingsOps({ ...clientSettings(c), fixedIp: true, ip: c.ip }, c, dhcp) : [];
}

export const holdName = (h: AddressHold) => (h.state === 'none' ? undefined : h.client ? displayName(h.client) : h.state === 'fixed' ? h.name : undefined);
