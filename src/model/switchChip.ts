// The gateway's ports on an older switch chip (swconfig): see model/ports.ts.
// Its own chunk: only a router with such a chip loads it (useSwitch).

import type { BoardJson, BoardSwitch, BridgeHost, SwitchState, UciConfig, UciSection } from '../api/types';
import { diffSection, list, sectionsOfType, str, type UciOp } from '../api/uci';
import { wanNetworks } from './network';
import { profileOf, roleIn, type Switch, type SwitchPlan, type SwitchPort, type Vlan } from './ports';

const naturalSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * `sw` (normalizeSwitch) with the chip's front ports in place of the network
 * devices it found (eth0, eth0.1, eth0.2), and the chip's CPU port.
 */
export function chipSwitch(sw: Switch, network: UciConfig, firewall: UciConfig | undefined, board: BoardJson | undefined, live: SwitchState | undefined): Switch {
  const swSection = sectionsOfType(network, 'switch')[0];
  if (!swSection) return sw;
  const wanDevs = new Map<string, string[]>();
  for (const i of sectionsOfType(network, 'interface').filter((x) => wanNetworks(firewall, network).has(x['.name']))) {
    const dev = str(i.device) ?? '';
    wanDevs.set(dev, [...(wanDevs.get(dev) ?? []), i['.name']]);
  }
  const bridgePorts = sw.section ? list(network[sw.section]?.ports) : [];
  const chip = switchChipPorts(network, swSection, board, live, bridgePorts, sw.vlans, wanDevs);
  const shown: Switch = { ...sw, ports: chip.ports, unsupported: 'swconfig', ...(chip.chip && { chip: chip.chip }) };
  return editable(shown, network, firewall, live) ?? shown;
}

/**
 * The front ports of an older switch chip (`config switch`): board.json's
 * ports with a role, named as on the case (lan1..lan4, wan), each in the
 * networks its switch VLAN's device (eth0.<vid>) carries. Some chips have two
 * CPU ports (TL-WR1043ND v2: eth1 for the LAN VLAN, eth0 for the WAN's): each
 * VLAN reaches the router on the CPU port that is in it. A layout board.json
 * does not describe (no CPU port) has no ports netui can show.
 */
function switchChipPorts(
  network: UciConfig,
  swSection: UciSection,
  board: BoardJson | undefined,
  live: SwitchState | undefined,
  bridgePorts: string[],
  vlans: Vlan[],
  wanDevs: Map<string, string[]>,
): { ports: SwitchPort[]; chip?: Switch['chip'] } {
  const name = str(swSection.name) ?? '';
  const layout = board?.switch?.[name] as BoardSwitch | undefined;
  const cpus = (layout?.ports ?? []).filter((p) => p.device).map((p) => ({ num: p.num, device: p.device! }));
  if (!layout || !cpus.length) return { ports: [] };
  const cpuOf = new Map(cpus.map((c) => [c.num, c.device]));
  // Each switch VLAN's front ports, and the device it reaches the router on:
  // <cpu>.<vid> where its CPU port is tagged, that port's device where not.
  const svlans = sectionsOfType(network, 'switch_vlan')
    .filter((s) => str(s.device) === name)
    .map((s) => {
      const vid = str(s.vid) ?? str(s.vlan) ?? '';
      const tokens = list(s.ports).map((t) => ({ num: parseInt(t, 10), tagged: t.endsWith('t') }));
      const cpu = tokens.find((t) => cpuOf.has(t.num));
      const device = cpu ? cpuOf.get(cpu.num)! : undefined;
      return {
        dev: device && (cpu!.tagged ? `${device}.${vid}` : device),
        untaggedCpu: !!cpu && !cpu.tagged,
        ports: tokens.filter((x) => !cpuOf.has(x.num)),
      };
    });
  const state = live?.name === name ? live : undefined;
  const ports = layout.ports
    .filter((p) => p.role)
    .map((p): SwitchPort => {
      const mine = svlans.filter((v) => v.ports.some((x) => x.num === p.num));
      const native = mine.find((v) => v.ports.some((x) => x.num === p.num && !x.tagged));
      const lanDev = mine.map((v) => v.dev).find((d): d is string => !!d && bridgePorts.includes(d));
      const wan = mine.flatMap((v) => (v.dev && wanDevs.get(v.dev)) || []);
      const role = lanDev ? 'lan' : wan.length ? 'wan' : 'unused';
      const { profile, irregular } = lanDev ? profileOf(native?.dev ?? lanDev, vlans) : { profile: { tagged: [] }, irregular: false };
      const link = state?.ports?.find((x) => x.num === p.num);
      // Alone in its VLAN and in no other: that VLAN device's counters are its own.
      const counters = mine.length === 1 && native?.dev && native.ports.length === 1 && !native.untaggedCpu ? native.dev : undefined;
      return {
        name: p.role === 'lan' && p.index ? `lan${p.index}` : p.role!,
        num: p.num,
        carrier: !!link?.up,
        ...(link?.speed ? { speed: link.speed } : {}),
        ...(link?.duplex ? { duplex: link.duplex } : {}),
        role,
        ...(role === 'wan' ? { wanLabel: wan.includes('wanb') ? 'WAN2' : 'WAN' } : {}),
        profile,
        irregular,
        ...(counters ? { counters } : {}),
      };
    })
    .sort((a, b) => naturalSort(a.name, b.name));
  return { ports, chip: { name, cpus } };
}

/**
 * Where an older switch chip learned each device: MAC -> front port name,
 * from its address table (ar8xxx chips; others list none). The bridge sees
 * every device behind the chip on the CPU port's VLAN device (eth0.1).
 */
export function switchHostPorts(sw: Switch | undefined, live: SwitchState | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!sw?.chip || live?.name !== sw.chip.name) return out;
  const byNum = new Map(sw.ports.filter((p) => p.num !== undefined).map((p) => [p.num!, p.name]));
  for (const h of live.hosts ?? []) {
    const port = sw.chip.cpus.some((c) => c.num === h.port) ? undefined : byNum.get(h.port);
    if (port && !out.has(h.mac)) out.set(h.mac, port);
  }
  return out;
}

/**
 * The bridge table with each device behind an older switch chip moved from
 * the CPU port's VLAN device (eth0.1) to the front port the chip learned it
 * on, so it hangs under that port like on any other router. A chip with an
 * address table (it always lists the router itself) forgets a device the
 * moment its port loses its link, while the bridge keeps it for minutes: one
 * the chip no longer has is gone, as on a port without a link elsewhere.
 */
export function onSwitchPorts(hosts: BridgeHost[] | undefined, sw: Switch | undefined, live: SwitchState | undefined): BridgeHost[] | undefined {
  if (!hosts || !sw?.chip || live?.name !== sw.chip.name) return hosts;
  const onPort = switchHostPorts(sw, live);
  const hasTable = (live.hosts?.length ?? 0) > 0;
  if (!hasTable) return hosts;
  const onCpu = (port: string) => sw.chip!.cpus.some((c) => port === c.device || port.startsWith(`${c.device}.`));
  const out: BridgeHost[] = [];
  for (const h of hosts) {
    if (!onCpu(h.port)) out.push(h);
    else {
      const port = onPort.get(h.mac.toLowerCase());
      if (port) out.push({ ...h, port });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Editing
//
// The LAN and the WAN keep the devices they have (eth0.1 in br-lan, eth0.2).
// Every other network is a VLAN of its own on the chip, reaching the router
// tagged on the LAN's CPU port, in a bridge of its own (br-iot on eth0.10) so
// WiFi can join it: what LuCI users make by hand, and nothing the LAN or the
// internet connection depends on is rewritten to add one.
//
// Only a chip listed here and only a layout understood in full is edited
// (the result has no `unsupported`); anything else stays read-only, as it was
// before. What the drivers do
// (openwrt/openwrt, generic ar8216.c and ar8327.c, ramips esw_rt3050.c):
//   AR8327, AR8337  a port can be untagged in one VLAN and tagged in others
//   AR8216 family, AR724x/AR933x built-in, rt305x  it cannot: tagging a
//                   second VLAN on a LAN port takes it off the untagged LAN
// The rest (mt7530, RTL836x, b53) looks able to, but is untested: add a chip
// after trying it on one.
const EDITABLE_CHIPS = ['Atheros AR8327', 'Atheros AR8337'];

interface ChipVlan {
  section: string;
  /** Index in the chip's VLAN table. */
  index: number;
  vid: number;
  ports: { num: number; tagged: boolean; token: string }[];
}

const int = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);

/**
 * The switch_vlan sections of `chip`, or undefined if one is not plain:
 * swconfig ignores ports stored as a list, and with one port untagged in two
 * VLANs only the last one counts.
 */
function readVlans(network: UciConfig, chip: string): ChipVlan[] | undefined {
  const out: ChipVlan[] = [];
  for (const s of sectionsOfType(network, 'switch_vlan')) {
    const index = int(s.vlan);
    const vid = s.vid === undefined ? index : int(s.vid);
    if (str(s.device) !== chip || !index || !vid || vid > 4094) return undefined;
    if (s.ports !== undefined && typeof s.ports !== 'string') return undefined;
    const tokens = (s.ports ?? '').split(/\s+/).filter(Boolean);
    if (!tokens.every((t) => /^\d+t?$/.test(t))) return undefined;
    out.push({ section: s['.name'], index, vid, ports: tokens.map((token) => ({ num: parseInt(token, 10), tagged: token.endsWith('t'), token })) });
  }
  const unique = (xs: number[]) => new Set(xs).size === xs.length;
  if (!unique(out.map((v) => v.index)) || !unique(out.map((v) => v.vid))) return undefined;
  if (!out.every((v) => unique(v.ports.map((p) => p.num)))) return undefined;
  if (!unique(out.flatMap((v) => v.ports.filter((p) => !p.tagged).map((p) => p.num)))) return undefined;
  return out;
}

/** A VLAN device declared as a section (`type 8021q`), which may have any name. */
const isTagDevice = (d: UciSection) => ['8021q', '8021ad'].includes(str(d.type) ?? '');

/**
 * `sw` with every VLAN of the chip and the means to change them, or undefined
 * where netui does not edit: an unknown chip, or a layout with anything in it
 * this model does not cover.
 */
function editable(
  sw: Switch,
  network: UciConfig,
  firewall: UciConfig | undefined,
  live: SwitchState | undefined,
): Switch | undefined {
  const switches = sectionsOfType(network, 'switch');
  const name = sw.chip?.name;
  if (!name || !firewall || live?.name !== name || !EDITABLE_CHIPS.includes(live.model ?? '')) return undefined;
  if (switches.length !== 1 || str(switches[0]!.enable_vlan) !== '1' || str(switches[0]!.reset) !== '1') return undefined;
  // Per-port settings (a PVID set by hand), or a VLAN-filtering bridge above the chip.
  if (sectionsOfType(network, 'switch_port').length || sectionsOfType(network, 'bridge-vlan').length) return undefined;
  const tableSize = live.vlans ?? Infinity;
  const all = readVlans(network, name);
  // A section past the end of the chip's VLAN table is one the chip never got.
  if (!all || all.some((v) => v.index >= tableSize)) return undefined;

  const ifaces = sectionsOfType(network, 'interface');
  const devices = sectionsOfType(network, 'device');
  const bridges = devices.filter((d) => str(d.type) === 'bridge');
  const cpuOf = new Map(sw.chip!.cpus.map((c) => [c.num, c.device]));
  const cpuDevs = [...cpuOf.values()];
  // VLAN devices declared on a CPU port under a name of their own
  // (`name vlan10, type 8021q, ifname eth0, vid 10`).
  const declared = devices.filter((d) => isTagDevice(d) && cpuDevs.includes(str(d.ifname) ?? '') && int(d.vid) && str(d.name));
  /** The names a VLAN's device goes by: <cpu>.<vid> and declared ones; the CPU port's own where it is untagged. */
  const namesOf = (cpuDev: string, vid: number, tagged: boolean) =>
    tagged
      ? [...new Set([`${cpuDev}.${vid}`, ...declared.filter((d) => str(d.ifname) === cpuDev && int(d.vid) === vid).map((d) => str(d.name)!)])]
      : [cpuDev];

  interface Riding {
    names: string[];
    tagged: boolean;
  }
  /**
   * `dev` is one of the VLAN's devices or sits on one: a VLAN stacked on it
   * (eth0.2.35), a device section over it (macvlan, another VLAN), a bridge
   * holding it. On an untagged CPU port, <cpu>.<n> is another chip VLAN.
   */
  const rides = (dev: string | undefined, v: Riding, depth = 0): boolean => {
    if (!dev || depth > 4) return false;
    if (v.names.includes(dev)) return true;
    if (v.tagged && v.names.some((n) => dev.startsWith(`${n}.`))) return true;
    return devices.some((d) => {
      if (str(d.name) !== dev) return false;
      if (str(d.type) === 'bridge') return list(d.ports).some((p) => rides(p, v, depth + 1));
      return !declared.includes(d) && rides(str(d.ifname), v, depth + 1);
    });
  };

  const wans = wanNetworks(firewall, network);
  const vlans = all.map((v) => {
    const cpu = v.ports.filter((p) => cpuOf.has(p.num));
    const names = cpu.length === 1 ? namesOf(cpuOf.get(cpu[0]!.num)!, v.vid, cpu[0]!.tagged) : [];
    const riding = { names, tagged: !!cpu[0]?.tagged };
    return { ...v, cpu, names, networks: ifaces.filter((i) => rides(str(i.device), riding)).map((i) => i['.name']) };
  });
  type ReadVlan = (typeof vlans)[number];
  // The internet side: the WAN's VLANs, and any other the WAN port is in
  // (an ISP's TV or phone VLAN).
  const isWan = (v: ReadVlan) => v.networks.some((n) => wans.has(n));
  const uplinks = new Set(vlans.filter(isWan).flatMap((v) => v.ports.map((p) => p.num).filter((n) => !cpuOf.has(n))));
  const outside = vlans.filter((v) => isWan(v) || v.ports.some((p) => uplinks.has(p.num)));
  const mine = vlans.filter((v) => !outside.includes(v));

  const lan = mine.find((v) => v.networks.includes('lan'));
  const lanCpu = lan?.cpu[0];
  if (!lan || !lanCpu?.tagged || str(network.lan?.device) !== sw.bridge) return undefined;
  // Each VLAN reaches the router tagged on the LAN's CPU port, or not at all.
  if (!mine.every((v) => v.cpu.length === 0 || (v.cpu.length === 1 && v.cpu[0]!.tagged && v.cpu[0]!.num === lanCpu.num))) return undefined;
  const cpuDev = cpuOf.get(lanCpu.num)!;
  const onChip = (dev: string) => cpuDevs.some((c) => dev === c || dev.startsWith(`${c}.`)) || declared.some((d) => str(d.name) === dev);
  // A bridge holds one of the chip's VLANs at most, and never a bare CPU port.
  for (const b of bridges) {
    const its = list(b.ports).filter(onChip);
    if (its.length > 1 || its.some((p) => p === cpuDev)) return undefined;
  }
  // The bridge itself used as a trunk (br-lan.10 without VLAN filtering).
  if (ifaces.some((i) => bridges.some((b) => str(i.device)?.startsWith(`${str(b.name)}.`)))) return undefined;
  // The VLANs netui changes are used plainly: an interface on the VLAN's
  // device, or on a bridge holding it. Anything built on top of one (a stacked
  // VLAN, a macvlan) would have to follow a new ID or a removal: not edited.
  const bridgesOn = (v: ReadVlan) => bridges.filter((b) => list(b.ports).some((p) => v.names.includes(p)));
  const mineNames = mine.flatMap((v) => v.names);
  const references = [
    ...ifaces.map((i) => str(i.device)),
    ...devices.flatMap((d) => [str(d.name), str(d.ifname), ...(str(d.type) === 'bridge' ? list(d.ports) : [])]),
  ].filter((r): r is string => !!r);
  if (references.some((r) => mineNames.some((n) => r.startsWith(`${n}.`)))) return undefined;
  if (devices.some((d) => str(d.type) !== 'bridge' && mineNames.includes(str(d.ifname) ?? ''))) return undefined;

  // VLAN IDs a new network must not take: any of the chip's outside `mine`,
  // table indexes (a section without `vid` uses its index as its ID), and
  // VLAN devices someone made on a CPU port.
  const reserved = new Set<number>(outside.flatMap((v) => [v.vid, v.index]));
  const reserve = (vid: number | undefined) => {
    if (vid !== undefined && !mine.some((v) => v.vid === vid)) reserved.add(vid);
  };
  for (const r of references) {
    // <cpu>.<vid>, also under a stacked device (eth0.2.35 is on VLAN 2).
    const cpu = cpuDevs.find((c) => r.startsWith(`${c}.`));
    if (cpu) reserve(int(r.slice(cpu.length + 1).split('.')[0]));
  }
  for (const d of declared) reserve(int(d.vid));

  const locked = new Set(outside.flatMap((v) => v.ports.map((p) => p.num)));
  const ports = sw.ports.map((p): SwitchPort => {
    if (uplinks.has(p.num!)) return { ...p, role: 'wan', wanLabel: p.wanLabel ?? 'WAN', profile: { tagged: [] }, irregular: false };
    const at = mine.flatMap((v) => v.ports.filter((x) => x.num === p.num).map((x) => ({ vid: v.vid, tagged: x.tagged })));
    const native = at.find((x) => !x.tagged)?.vid;
    const tagged = at.filter((x) => x.tagged).map((x) => x.vid).sort((a, b) => a - b);
    const { wanLabel: _, ...rest } = p;
    return {
      ...rest,
      role: at.length ? 'lan' : 'unused',
      profile: native === undefined ? { tagged } : { native, tagged },
      irregular: false,
      ...(locked.has(p.num!) && { locked: 'This port shares a VLAN with the internet port. Change it in LuCI.' }),
    };
  });
  const nameOf = new Map(ports.map((p) => [p.num!, p.name]));
  const free = new Map(ports.filter((p) => p.role !== 'wan' && !p.locked).map((p) => [p.num!, p.name]));
  // A port outside board.json's list: no name to show it by, so not ours to move.
  if (mine.some((v) => v.ports.some((p) => !cpuOf.has(p.num) && !nameOf.has(p.num)))) return undefined;

  /** The first free place in the chip's VLAN table, if it has one. */
  const freeIndex = (taken: Set<number>) => {
    for (let i = 1; i < tableSize && i <= 4094; i++) if (!taken.has(i)) return i;
    return undefined;
  };

  const ops = (plan: SwitchPlan): UciOp[] => {
    // The LAN keeps its ID: its devices are the ones the factory config names.
    if (plan.vlans.some((v) => v.section === lan.section && v.vid !== lan.vid)) return [];
    const out: UciOp[] = [];
    /** The section's ports with every free port in the part `plan` gives it. */
    const portsFor = (vid: number, had: ChipVlan['ports'], cpu: string[]): string => {
      const keep = had.filter((p) => !cpuOf.has(p.num) && !free.has(p.num));
      const front = [...free].flatMap(([num, port]) => {
        const role = roleIn(plan.profiles[port], vid);
        return role ? [{ num, token: `${num}${role === 'tagged' ? 't' : ''}` }] : [];
      });
      // A string, never a list: swconfig skips list options.
      return [...[...keep, ...front].sort((a, b) => a.num - b.num).map((p) => p.token), ...cpu].join(' ');
    };
    const same = (a: string, had: ChipVlan['ports']) => a.split(' ').filter(Boolean).sort().join() === had.map((p) => p.token).sort().join();

    const indexes = new Set(all.map((v) => v.index));
    for (const v of plan.vlans) {
      const old = v.section ? mine.find((x) => x.section === v.section) : undefined;
      if (!old) {
        const index = freeIndex(indexes);
        // No room in the table: nothing is written (validateNewNetwork says so first).
        if (index === undefined) return [];
        indexes.add(index);
        const values = { device: name, vlan: String(index), vid: String(v.vid), ports: portsFor(v.vid, [], [`${lanCpu.num}t`]) };
        out.push({ op: 'add', config: 'network', type: 'switch_vlan', values });
        continue;
      }
      const next = portsFor(v.vid, old.ports, old.cpu.map((p) => p.token));
      const values = {
        ...(v.vid !== old.vid && { vid: String(v.vid) }),
        ...(!same(next, old.ports) && { ports: next }),
      };
      out.push(...diffSection('network', old.section, network[old.section], values));
      if (v.vid !== old.vid) out.push(...moveDevice(old, v.vid));
    }
    for (const v of mine) {
      if (plan.vlans.some((x) => x.section === v.section)) continue;
      out.push({ op: 'delete', config: 'network', section: v.section });
      out.push(...dropDevice(v));
    }
    return out;
  };

  /** A device section that is the VLAN's device: named <cpu>.<vid>, or declared for it. */
  const sectionsOf = (v: ReadVlan) => devices.filter((d) => str(d.type) !== 'bridge' && v.names.includes(str(d.name) ?? ''));
  /**
   * Everything naming a VLAN's device follows it to its new ID: <cpu>.<vid>
   * becomes <cpu>.<new>, and a declared device gets the new `vid` (under its
   * own name it keeps that name, and whatever uses it stays as it is).
   */
  const moveDevice = (v: ReadVlan, vid: number): UciOp[] => {
    const from = `${cpuDev}.${v.vid}`;
    const to = `${cpuDev}.${vid}`;
    return [
      ...bridgesOn(v).flatMap((b) => diffSection('network', b['.name'], b, { ports: list(b.ports).map((p) => (p === from ? to : p)) })),
      ...sectionsOf(v).flatMap((d) =>
        diffSection('network', d['.name'], d, {
          ...(str(d.name) === from && { name: to }),
          ...(declared.includes(d) && { vid: String(vid) }),
        }),
      ),
      ...ifaces.filter((i) => str(i.device) === from).flatMap((i) => diffSection('network', i['.name'], i, { device: to })),
    ];
  };
  /** A removed VLAN's device: out of its bridge, and the bridge too if that was all it had. */
  const dropDevice = (v: ReadVlan): UciOp[] => [
    ...bridgesOn(v).flatMap((b): UciOp[] => {
      const rest = list(b.ports).filter((p) => !v.names.includes(p));
      return rest.length
        ? diffSection('network', b['.name'], b, { ports: rest })
        : [{ op: 'delete', config: 'network', section: b['.name'] }];
    }),
    ...sectionsOf(v).map((d): UciOp => ({ op: 'delete', config: 'network', section: d['.name'] })),
  ];

  const { unsupported: _, ...known } = sw;
  return {
    ...known,
    vlanFiltering: mine.length > 1,
    vlans: mine
      .map((v): Vlan => ({ vid: v.vid, section: v.section, members: [], networks: v.networks }))
      .sort((a, b) => a.vid - b.vid),
    ports,
    chip: {
      ...sw.chip!,
      edit: {
        reserved: [...reserved],
        fixed: lan.vid,
        full: freeIndex(new Set(all.map((v) => v.index))) === undefined,
        ops,
        bridge: (net, vid) => ({
          device: `br-${net}`,
          ops: [{ op: 'add', config: 'network', type: 'device', values: { name: `br-${net}`, type: 'bridge', ports: [`${cpuDev}.${vid}`] } }],
        }),
      },
    },
  };
}
