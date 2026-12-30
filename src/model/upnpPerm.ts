import type { UciConfig, UciSection } from '../api/types';
import { sectionsOfType, str, type UciOp } from '../api/uci';

// ---------------------------------------------------------------------------
// Who may open ports. miniupnpd checks its `perm_rule` sections in order (for
// UPnP, NAT-PMP and PCP alike); the stock config allows ports 1024 and up to
// everyone and denies the rest. "Chosen devices" replaces the first with one
// allow rule per device, by its fixed address, named netui_upnp_<n>, and the
// deny-all goes last again (netui writes no reorder: new sections land last).

export type UpnpMode = 'everyone' | 'chosen' | 'custom';

export interface UpnpPermissions {
  mode: UpnpMode;
  /** Any device may open ports: no rule keeps a device that is not named from it. */
  everyone: boolean;
  /** For `chosen`: the devices, by the address in their rule. */
  devices: { section: string; ip: string; name: string }[];
}

const NETUI_RULE = /^netui_upnp_\d+$/;
const ANY = '0.0.0.0/0';

const single = (r: UciSection) => /^\d+\.\d+\.\d+\.\d+(\/32)?$/.test(str(r.int_addr) ?? '');
const denies = (r: UciSection) => str(r.action) === 'deny';

/** miniupnpd takes the first rule that fits, and allows what none does. */
function openToEveryone(rules: UciSection[]): boolean {
  for (const r of rules) {
    if (denies(r)) {
      if ((str(r.int_addr) ?? ANY) === ANY && (str(r.ext_ports) ?? '0-65535') === '0-65535' && (str(r.int_ports) ?? '0-65535') === '0-65535') {
        return false;
      }
    } else if (!single(r)) return true;
  }
  return true;
}

export function upnpPermissions(cfg: UciConfig): UpnpPermissions {
  const rules = sectionsOfType(cfg, 'perm_rule');
  const everyone = openToEveryone(rules);
  const mine = rules.filter((r) => NETUI_RULE.test(r['.name']) && str(r.action) === 'allow');
  const catchAllDenyAt = rules.findIndex(
    (r) => denies(r) && (str(r.int_addr) ?? ANY) === ANY && (str(r.ext_ports) ?? '0-65535') === '0-65535' && (str(r.int_ports) ?? '0-65535') === '0-65535',
  );
  const mineBlocked = catchAllDenyAt >= 0 && mine.some((r) => rules.indexOf(r) > catchAllDenyAt);
  // (Only netui's: another rule that allows more makes it hand-written.)
  if (mine.length && !everyone && !mineBlocked && rules.every((r) => denies(r) || mine.includes(r))) {
    return { mode: 'chosen', everyone, devices: mine.map((r) => ({ section: r['.name'], ip: (str(r.int_addr) ?? '').replace(/\/32$/, ''), name: str(r.comment) ?? '' })) };
  }
  // Nothing but denials covering everyone: nobody may open ports ("chosen", with no device yet).
  if (!everyone && rules.length > 0 && rules.every((r) => str(r.action) === 'deny')) return { mode: 'chosen', everyone, devices: [] };
  const stock =
    rules.length === 0 ||
    rules.every((r) => (str(r.int_addr) ?? ANY) === ANY && ((str(r.action) === 'allow' && str(r.ext_ports) === '1024-65535') || (str(r.action) === 'deny' && str(r.ext_ports) === '0-65535')));
  return { mode: stock ? 'everyone' : 'custom', everyone, devices: [] };
}

const deny = { action: 'deny', ext_ports: '0-65535', int_addr: ANY, int_ports: '0-65535', comment: 'Default deny' };

/** Ops that let `devices` open ports 1024 and up (each by its fixed address), or everyone with none given. */
export function upnpPermissionOps(cfg: UciConfig, mode: 'everyone' | 'chosen', devices: { ip: string; name: string }[]): UciOp[] {
  const ops: UciOp[] = sectionsOfType(cfg, 'perm_rule').map((r) => ({ op: 'delete', config: 'upnpd', section: r['.name'] }));
  if (mode === 'everyone') {
    ops.push({ op: 'add', config: 'upnpd', type: 'perm_rule', values: { action: 'allow', ext_ports: '1024-65535', int_addr: ANY, int_ports: '1024-65535', comment: 'Allow high ports' } });
  } else {
    devices.forEach((d, i) =>
      ops.push({
        op: 'add',
        config: 'upnpd',
        type: 'perm_rule',
        name: `netui_upnp_${i + 1}`,
        values: { action: 'allow', ext_ports: '1024-65535', int_addr: `${d.ip}/32`, int_ports: '1024-65535', comment: d.name.slice(0, 64) || d.ip },
      }),
    );
  }
  ops.push({ op: 'add', config: 'upnpd', type: 'perm_rule', values: deny });
  return ops;
}
