// What the internet can reach, in one list: the router's own services, each
// device a port forward, the DMZ or a rule opens, and whole networks a rule
// opens (over IPv6, say). Built from the Access Map's paths (access.ts), so
// it says exactly what the map says.

import { dev, INTERNET, localNetworks, net, pathBetween, THE_ROUTER, type AccessContext, type Level, type Path, type Place } from './access';
import { displayName } from './clients';
import { networkLabel } from './network';

export interface ExposureItem {
  place: Place;
  title: string;
  /** "Router", "Device on LAN", "Every device on Guests". */
  what: string;
  path: Path;
}

const open = (l: Level) => l === 'all' || l === 'some';

export function internetExposure(ctx: AccessContext): ExposureItem[] {
  const items: ExposureItem[] = [];
  const router = pathBetween(INTERNET, THE_ROUTER, ctx);
  if (open(router.level)) items.push({ place: THE_ROUTER, title: 'This router', what: 'The router itself', path: router });

  // Whole networks first: a rule that opens one reaches every device on it,
  // the ones netui does not know yet too, so it is one row, not one per device
  // (OpenWrt's own firewall opens IPsec to the LAN this way). Port forwards
  // are the devices' own and left out here.
  const byRule = new Map<string, Path>();
  for (const n of localNetworks(ctx)) {
    const p = pathBetween(INTERNET, net(n), ctx);
    const rules = p.forwards.length && !p.ruleOnly ? p.routed : p;
    if (!rules || !open(rules.level)) continue;
    byRule.set(n, rules);
    items.push({ place: net(n), title: networkLabel(n), what: `Every device on ${networkLabel(n)}`, path: rules });
  }
  for (const c of ctx.clients) {
    if (!(c.reservation?.ip ?? c.ip)) continue;
    const p = pathBetween(INTERNET, dev(c.mac), ctx);
    if (!open(p.level)) continue;
    // Open only as its whole network is.
    const network = c.network ? byRule.get(c.network) : undefined;
    if (network && !p.forwards.length && p.label === network.label) continue;
    items.push({ place: dev(c.mac), title: displayName(c), what: c.network ? `Device on ${networkLabel(c.network)}` : 'Device', path: p });
  }
  const weight = (i: ExposureItem) => (i.path.risky.length ? 0 : i.path.level === 'all' ? 1 : 2);
  return items.sort((a, b) => weight(a) - weight(b) || a.title.localeCompare(b.title));
}

/** Why it is open, in one line: the first reason that is part of the answer. */
export const exposureReason = (p: Path): string | undefined => (p.why.find((w) => !w.aside) ?? p.why[0])?.text;
