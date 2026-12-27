// New devices wait for approval: on chosen networks a device netui has not
// seen approved gets an address, names and the time from the router, and no
// internet, no other networks and none of the router's other services until
// someone approves it. On its own network the router also keeps it from
// devices whose traffic passes through the router itself (WiFi to cable,
// one WiFi name or band to another); what the radio or a switch passes on
// by itself is out of its reach, and the UI says so.
//
// One `netui_approval` section in the firewall config (fw4 ignores the type):
// `list network` (where it applies) and `list mac` (who is approved, any
// network). netui's firewall script (/usr/share/netui/limits.sh) turns it
// into nftables rules on every firewall start and reload, so approving is a
// firewall change through apply/rollback like any other. Turning it on
// approves every device netui knows on those networks, so nothing that works
// today stops.

import type { UciConfig } from '../api/types';
import { bool, list, type UciOp } from '../api/uci';
import { normalizeMac } from '../lib/mac';
import { frameMac, type Client } from './clients';
import { networkLabel } from './network';
import { includeOps } from './speedLimit';

export const APPROVAL_TYPE = 'netui_approval';
export const APPROVAL_SECTION = 'netui_approval';

export interface Approval {
  /** Networks where new devices wait. */
  networks: string[];
  /** Approved MACs, lowercase. */
  macs: Set<string>;
}

export function normalizeApproval(fw: UciConfig | undefined): Approval {
  const s = fw?.[APPROVAL_SECTION];
  if (!s || s['.type'] !== APPROVAL_TYPE || !bool(s.enabled, true)) return { networks: [], macs: new Set() };
  return {
    networks: list(s.network),
    macs: new Set(list(s.mac).map((m) => normalizeMac(m) ?? m.toLowerCase())),
  };
}

/** The MAC the router sees for a device (a repeater's for the devices behind it). */
const seenAs = (c: Client) => (normalizeMac(frameMac(c)) ?? frameMac(c)).toLowerCase();

/** A device on an approval network that is not approved (and not blocked outright). */
export function isWaiting(c: Client, a: Approval): boolean {
  return !!c.network && a.networks.includes(c.network) && !a.macs.has(seenAs(c)) && !c.block?.enabled;
}

export function waitingDevices(clients: Client[], a: Approval): Client[] {
  return clients.filter((c) => isWaiting(c, a));
}

function sectionOps(fw: UciConfig, networks: string[], macs: string[]): UciOp[] {
  const s = fw[APPROVAL_SECTION];
  if (!networks.length) {
    // Nothing waits anywhere: the section goes, the approvals with it.
    return s ? [{ op: 'delete', config: 'firewall', section: APPROVAL_SECTION }] : [];
  }
  const values = { network: networks, mac: macs.map((m) => m.toUpperCase()) };
  const ops: UciOp[] =
    s?.['.type'] === APPROVAL_TYPE
      ? [{ op: 'set', config: 'firewall', section: APPROVAL_SECTION, values: { ...values, ...(bool(s.enabled, true) ? {} : { enabled: '1' }) } }]
      : [
          ...(s ? [{ op: 'delete' as const, config: 'firewall' as const, section: APPROVAL_SECTION }] : []),
          { op: 'add', config: 'firewall', type: APPROVAL_TYPE, name: APPROVAL_SECTION, values },
        ];
  return [...ops, ...includeOps(fw)];
}

const sorted = (macs: Iterable<string>) => [...new Set(macs)].sort();

/**
 * Turn waiting on or off for a network. On approves every device netui knows
 * there right now (`known`: clients, plus `alsoApprove`, e.g. adopted access
 * points), so nothing that works stops.
 */
export function approvalNetworkOps(fw: UciConfig, network: string, on: boolean, known: Client[], alsoApprove: string[] = []): UciOp[] {
  const a = normalizeApproval(fw);
  const networks = on ? [...new Set([...a.networks, network])] : a.networks.filter((n) => n !== network);
  const macs = new Set(a.macs);
  if (on) {
    for (const c of known) if (c.network === network || !c.network) macs.add(seenAs(c));
    for (const m of alsoApprove) macs.add((normalizeMac(m) ?? m).toLowerCase());
  }
  return sectionOps(fw, networks, sorted(macs));
}

export function approveOps(fw: UciConfig, devices: Client[]): UciOp[] {
  const a = normalizeApproval(fw);
  if (!a.networks.length) return [];
  return sectionOps(fw, a.networks, sorted([...a.macs, ...devices.map(seenAs)]));
}

/** Take an approval back: the device waits again next time it is on one of those networks. */
export function unapproveOps(fw: UciConfig, c: Client): UciOp[] {
  const a = normalizeApproval(fw);
  const mac = seenAs(c);
  if (!a.macs.has(mac)) return [];
  return sectionOps(fw, a.networks, sorted([...a.macs].filter((m) => m !== mac)));
}

/** What a waiting device can and cannot do, for its panel and the Access Map. */
export function waitingText(c: Client): string {
  const net = c.network ? networkLabel(c.network) : 'its network';
  return `New on ${net} and waiting for approval: it gets an address and can look up names, but has no internet, cannot reach your other networks and cannot open the router’s settings until you approve it.`;
}
