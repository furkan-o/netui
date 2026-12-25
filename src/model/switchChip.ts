// The gateway's ports on an older switch chip (swconfig): see model/ports.ts.
// Its own chunk: only a router with such a chip loads it (useSwitch).

import type { BoardJson, BoardSwitch, BridgeHost, SwitchState, UciConfig, UciSection } from '../api/types';
import { diffSection, list, sectionsOfType, str, type UciOp } from '../api/uci';
import { wanNetworks } from './network';
import { VID_MAX, profileOf, roleIn, type Switch, type SwitchPlan, type SwitchPort, type Vlan } from './ports';

const naturalSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const int = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined);

// ---------------------------------------------------------------------------
// Reading
//
// One reading of the switch_vlan sections serves both the ports shown on
// every page and the editor below: which front ports each VLAN has, the
// device it reaches the router on, and the networks on that device.

interface Token {
  num: number;
  tagged: boolean;
  /** As stored: "3", "0t". */
  token: string;
}

interface ChipVlan {
  section: string;
  /** Its place in the chip's VLAN table (`vlan`). */
  index?: number;
  /** The VLAN ID: `vid`, or the place's number without one. */
  vid?: number;
  /** The front ports in it. */
  ports: Token[];
  /** The CPU ports in it. */
  cpu: Token[];
  /**
   * The names its device goes by on the router: <cpu>.<vid> and VLAN devices
   * declared for it; the CPU port's own device where that is untagged.
   */
  names: string[];
  /** Interfaces on that device, or on anything built on it. */
  networks: string[];
}

interface Reading {
  name: string;
  cpus: { num: number; device: string }[];
  /** CPU port number -> its device, and the devices. */
  cpuOf: Map<number, string>;
  cpuDevs: string[];
  ifaces: UciSection[];
  devices: UciSection[];
  bridges: UciSection[];
  /** VLAN devices declared on a CPU port (`type 8021q, ifname eth0, vid 10`), under any name. */
  declared: UciSection[];
  vlans: ChipVlan[];
  /**
   * Every section is one swconfig takes as written and this model reads in
   * full: numbers for `vlan` and `vid`, each used once, ports as one string
   * (swconfig skips a list), no port untagged in two VLANs (only the last
   * would count).
   */
  plain: boolean;
  /** The internet side's interfaces. */
  wans: Set<string>;
}

function readChip(network: UciConfig, firewall: UciConfig | undefined, name: string, cpus: Reading['cpus']): Reading {
  const ifaces = sectionsOfType(network, 'interface');
  const devices = sectionsOfType(network, 'device');
  const bridges = devices.filter((d) => str(d.type) === 'bridge');
  const cpuOf = new Map(cpus.map((c) => [c.num, c.device]));
  const cpuDevs = [...cpuOf.values()];
  // 802.1Q only: an 802.1ad device with the same number is another kind of tag, not the chip's VLAN.
  const declared = devices.filter((d) => str(d.type) === '8021q' && cpuDevs.includes(str(d.ifname) ?? '') && int(d.vid) && str(d.name));
  const namesOf = (cpuDev: string, vid: number, tagged: boolean) =>
    tagged
      ? [...new Set([`${cpuDev}.${vid}`, ...declared.filter((d) => str(d.ifname) === cpuDev && int(d.vid) === vid).map((d) => str(d.name)!)])]
      : [cpuDev];
  /**
   * `dev` is one of the VLAN's devices or sits on one: a VLAN stacked on it
   * (eth0.2.35), a device section over it (macvlan, another VLAN), a bridge
   * holding it. On an untagged CPU port, <cpu>.<n> is another chip VLAN.
   */
  const rides = (dev: string | undefined, names: string[], tagged: boolean, depth = 0): boolean => {
    if (!dev || depth > 4) return false;
    if (names.includes(dev)) return true;
    if (tagged && names.some((n) => dev.startsWith(`${n}.`))) return true;
    return devices.some((d) => {
      if (str(d.name) !== dev) return false;
      if (str(d.type) === 'bridge') return list(d.ports).some((p) => rides(p, names, tagged, depth + 1));
      return !declared.includes(d) && rides(str(d.ifname), names, tagged, depth + 1);
    });
  };

  let plain = true;
  const vlans: ChipVlan[] = [];
  for (const s of sectionsOfType(network, 'switch_vlan')) {
    if (str(s.device) !== name) {
      plain = false;
      continue;
    }
    const index = int(s.vlan);
    const vid = s.vid === undefined ? index : int(s.vid);
    const tokens = list(s.ports).map((token): Token => ({ num: parseInt(token, 10), tagged: token.endsWith('t'), token }));
    if (!index || !vid || vid > VID_MAX || (s.ports !== undefined && typeof s.ports !== 'string') || !tokens.every((t) => /^\d+t?$/.test(t.token)))
      plain = false;
    const cpu = tokens.filter((t) => cpuOf.has(t.num));
    const names = cpu[0] && vid ? namesOf(cpuOf.get(cpu[0].num)!, vid, cpu[0].tagged) : [];
    const tagged = !!cpu[0]?.tagged;
    vlans.push({
      section: s['.name'],
      ...(index !== undefined && { index }),
      ...(vid !== undefined && { vid }),
      ports: tokens.filter((t) => !cpuOf.has(t.num)),
      cpu,
      names,
      networks: ifaces.filter((i) => rides(str(i.device), names, tagged)).map((i) => i['.name']),
    });
  }
  const unique = (xs: unknown[]) => new Set(xs).size === xs.length;
  const members = (v: ChipVlan) => [...v.ports, ...v.cpu];
  if (!unique(vlans.map((v) => v.index)) || !unique(vlans.map((v) => v.vid))) plain = false;
  if (!vlans.every((v) => unique(members(v).map((p) => p.num)))) plain = false;
  if (!unique(vlans.flatMap((v) => members(v).filter((p) => !p.tagged).map((p) => p.num)))) plain = false;
  return { name, cpus, cpuOf, cpuDevs, ifaces, devices, bridges, declared, vlans, plain, wans: wanNetworks(firewall, network) };
}

/**
 * `sw` (normalizeSwitch) with the chip's front ports in place of the network
 * devices it found (eth0, eth0.1, eth0.2), and the chip's CPU ports. Some
 * chips have two (TL-WR1043ND v2: eth1 for the LAN VLAN, eth0 for the WAN's):
 * each VLAN reaches the router on the CPU port that is in it. A layout
 * board.json does not describe (no CPU port) has no ports netui can show.
 * Where netui can also change the chip's VLANs, `chip.editor` is the switch
 * as the Ports and Networks pages edit it (ports.ts editView).
 */
export function chipSwitch(sw: Switch, network: UciConfig, firewall: UciConfig | undefined, board: BoardJson | undefined, live: SwitchState | undefined): Switch {
  const swSection = sectionsOfType(network, 'switch')[0];
  if (!swSection) return sw;
  const name = str(swSection.name) ?? '';
  const layout = board?.switch?.[name] as BoardSwitch | undefined;
  const cpus = (layout?.ports ?? []).filter((p) => p.device).map((p) => ({ num: p.num, device: p.device! }));
  if (!layout || !cpus.length) return { ...sw, ports: [], unsupported: 'swconfig' };
  const reading = readChip(network, firewall, name, cpus);
  const bridgePorts = sw.section ? list(network[sw.section]?.ports) : [];
  const shown: Switch = { ...sw, ports: frontPorts(reading, layout, live, bridgePorts, sw.vlans), unsupported: 'swconfig', chip: { name, cpus } };
  const editor = editable(shown, reading, network, firewall, live);
  return editor ? { ...shown, chip: { name, cpus, editor } } : shown;
}

/**
 * The front ports: board.json's ports with a role, named as on the case
 * (lan1..lan4, wan), each in the networks its switch VLAN's device (eth0.<vid>)
 * carries.
 */
function frontPorts(r: Reading, layout: BoardSwitch, live: SwitchState | undefined, bridgePorts: string[], vlans: Vlan[]): SwitchPort[] {
  const state = live?.name === r.name ? live : undefined;
  const role = layout.ports.filter((p) => p.role);
  const label = (p: (typeof role)[number]) => (p.role === 'lan' && p.index ? `lan${p.index}` : p.role!);
  // Some boards do not say which socket is which (no `index`): four ports
  // called "lan". Each needs a name of its own, so those go by their number
  // on the chip.
  const shared = (p: (typeof role)[number]) => role.filter((x) => label(x) === label(p)).length > 1;
  return role
    .map((p): SwitchPort => {
      const mine = r.vlans.filter((v) => v.ports.some((x) => x.num === p.num));
      const native = mine.find((v) => v.ports.some((x) => x.num === p.num && !x.tagged));
      const lanDev = mine.flatMap((v) => v.names).find((d) => bridgePorts.includes(d));
      const wan = mine.flatMap((v) => v.networks.filter((n) => r.wans.has(n)));
      const kind = lanDev ? 'lan' : wan.length ? 'wan' : 'unused';
      // Its part in the bridge, looked up under the name the bridge has its native VLAN's device by.
      const member = (native && (native.names.find((n) => bridgePorts.includes(n)) ?? native.names[0])) ?? lanDev;
      const { profile, irregular } = lanDev && member ? profileOf(member, vlans) : { profile: { tagged: [] }, irregular: false };
      const link = state?.ports?.find((x) => x.num === p.num);
      // Alone in its VLAN and in no other: that VLAN device's counters are its own.
      const alone = mine.length === 1 && native && native.ports.length === 1 && native.cpu[0]?.tagged;
      return {
        name: shared(p) ? `${label(p)}-p${p.num}` : label(p),
        num: p.num,
        carrier: !!link?.up,
        ...(link?.speed ? { speed: link.speed } : {}),
        ...(link?.duplex ? { duplex: link.duplex } : {}),
        role: kind,
        ...(kind === 'wan' ? { wanLabel: wan.includes('wanb') ? 'WAN2' : 'WAN' } : {}),
        profile,
        irregular,
        ...(alone && native.names[0] ? { counters: native.names[0] } : {}),
      };
    })
    .sort((a, b) => naturalSort(a.name, b.name));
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
// Only a chip listed here and only a layout understood in full is edited;
// anything else stays read-only, as it was before. What the drivers do
// (openwrt/openwrt, generic ar8216.c and ar8327.c, ramips esw_rt3050.c):
//   AR8327, AR8337  a port can be untagged in one VLAN and tagged in others
//   AR8216 family, AR724x/AR933x built-in, rt305x  it cannot: tagging a
//                   second VLAN on a LAN port takes it off the untagged LAN
// The rest (mt7530, RTL836x, b53) looks able to, but is untested: add a chip
// after trying it on one.
const EDITABLE_CHIPS = ['Atheros AR8327', 'Atheros AR8337'];

/** A chip VLAN from a reading that is `plain`: its numbers are there. */
type PlainVlan = ChipVlan & { index: number; vid: number };

/**
 * The chip as an editor (ports.ts `chip.editor`): `sw` with the chip's VLANs,
 * the front ports' part in them and the means to change them. Undefined where
 * netui does not edit: an unknown chip, or a layout with anything in it this
 * model does not cover.
 */
function editable(sw: Switch, r: Reading, network: UciConfig, firewall: UciConfig | undefined, live: SwitchState | undefined): Switch | undefined {
  const { name, ifaces, devices, bridges, declared, cpuOf, cpuDevs } = r;
  if (!firewall || live?.name !== name || !EDITABLE_CHIPS.includes(live.model ?? '')) return undefined;
  const switches = sectionsOfType(network, 'switch');
  if (switches.length !== 1 || str(switches[0]!.enable_vlan) !== '1' || str(switches[0]!.reset) !== '1') return undefined;
  // Per-port settings (a PVID set by hand), or a VLAN-filtering bridge above the chip.
  if (sectionsOfType(network, 'switch_port').length || sectionsOfType(network, 'bridge-vlan').length) return undefined;
  const tableSize = live.vlans ?? Infinity;
  if (!r.plain) return undefined;
  const all = r.vlans as PlainVlan[];
  // A section past the end of the chip's VLAN table is one the chip never got.
  if (all.some((v) => v.index >= tableSize)) return undefined;
  // Ports are told apart by name from here on.
  if (new Set(sw.ports.map((p) => p.name)).size !== sw.ports.length) return undefined;

  // The internet side: the WAN's VLANs, and any other the WAN port is in
  // (an ISP's TV or phone VLAN).
  const isWan = (v: PlainVlan) => v.networks.some((n) => r.wans.has(n));
  const uplinks = new Set(all.filter(isWan).flatMap((v) => v.ports.map((p) => p.num)));
  const outside = all.filter((v) => isWan(v) || v.ports.some((p) => uplinks.has(p.num)));
  const mine = all.filter((v) => !outside.includes(v));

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
  const bridgesOn = (v: PlainVlan) => bridges.filter((b) => list(b.ports).some((p) => v.names.includes(p)));
  const mineNames = mine.flatMap((v) => v.names);
  const references = [
    ...ifaces.map((i) => str(i.device)),
    ...devices.flatMap((d) => [str(d.name), str(d.ifname), ...(str(d.type) === 'bridge' ? list(d.ports) : [])]),
  ].filter((ref): ref is string => !!ref);
  if (references.some((ref) => mineNames.some((n) => ref.startsWith(`${n}.`)))) return undefined;
  if (devices.some((d) => str(d.type) !== 'bridge' && mineNames.includes(str(d.ifname) ?? ''))) return undefined;

  // VLAN IDs a new network must not take: any of the chip's outside `mine`,
  // table indexes (a section without `vid` uses its index as its ID), and
  // VLAN devices someone made on a CPU port.
  const reserved = new Set<number>(outside.flatMap((v) => [v.vid, v.index]));
  const reserve = (vid: number | undefined) => {
    if (vid !== undefined && !mine.some((v) => v.vid === vid)) reserved.add(vid);
  };
  for (const ref of references) {
    // <cpu>.<vid>, also under a stacked device (eth0.2.35 is on VLAN 2).
    const cpu = cpuDevs.find((c) => ref.startsWith(`${c}.`));
    if (cpu) reserve(int(ref.slice(cpu.length + 1).split('.')[0]));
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
  if (mine.some((v) => v.ports.some((p) => !nameOf.has(p.num)))) return undefined;

  /** The first free place in the chip's VLAN table, if it has one. */
  const freeIndex = (taken: Set<number>) => {
    for (let i = 1; i < tableSize && i <= VID_MAX; i++) if (!taken.has(i)) return i;
    return undefined;
  };

  const ops = (plan: SwitchPlan): UciOp[] => {
    // The LAN keeps its ID: its devices are the ones the factory config names.
    if (plan.vlans.some((v) => v.section === lan.section && v.vid !== lan.vid)) return [];
    const out: UciOp[] = [];
    /** The section's ports with every free port in the part `plan` gives it. */
    const portsFor = (vid: number, had: Token[], cpu: string[]): string => {
      const keep = had.filter((p) => !free.has(p.num));
      const front = [...free].flatMap(([num, port]) => {
        const role = roleIn(plan.profiles[port], vid);
        return role ? [{ num, token: `${num}${role === 'tagged' ? 't' : ''}` }] : [];
      });
      // A string, never a list: swconfig skips list options.
      return [...[...keep, ...front].sort((a, b) => a.num - b.num).map((p) => p.token), ...cpu].join(' ');
    };
    const same = (a: string, had: Token[]) => a.split(' ').filter(Boolean).sort().join() === had.map((p) => p.token).sort().join();

    const indexes = new Set(all.map((v) => v.index));
    for (const v of plan.vlans) {
      const old = v.section ? mine.find((x) => x.section === v.section) : undefined;
      if (!old) {
        const index = freeIndex(indexes);
        // No room in the table: nothing is written (`full`; createNetworkOps checks it first).
        if (index === undefined) return [];
        indexes.add(index);
        const values = { device: name, vlan: String(index), vid: String(v.vid), ports: portsFor(v.vid, [], [`${lanCpu.num}t`]) };
        out.push({ op: 'add', config: 'network', type: 'switch_vlan', values });
        continue;
      }
      const next = portsFor(v.vid, old.ports, old.cpu.map((p) => p.token));
      const values = {
        ...(v.vid !== old.vid && { vid: String(v.vid) }),
        ...(!same(next, [...old.ports, ...old.cpu]) && { ports: next }),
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
  const sectionsOf = (v: PlainVlan) => devices.filter((d) => str(d.type) !== 'bridge' && v.names.includes(str(d.name) ?? ''));
  /**
   * Everything naming a VLAN's device follows it to its new ID: <cpu>.<vid>
   * becomes <cpu>.<new>, and a declared device gets the new `vid` (under its
   * own name it keeps that name, and whatever uses it stays as it is).
   */
  const moveDevice = (v: PlainVlan, vid: number): UciOp[] => {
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
  const dropDevice = (v: PlainVlan): UciOp[] => [
    ...bridgesOn(v).flatMap((b): UciOp[] => {
      const rest = list(b.ports).filter((p) => !v.names.includes(p));
      return rest.length
        ? diffSection('network', b['.name'], b, { ports: rest })
        : [{ op: 'delete', config: 'network', section: b['.name'] }];
    }),
    ...sectionsOf(v).map((d): UciOp => ({ op: 'delete', config: 'network', section: d['.name'] })),
  ];

  const bridgeName = (net: string) => `br-${net}`;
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
        bridgeName,
        bridge: (net, vid) => ({
          device: bridgeName(net),
          ops: [{ op: 'add', config: 'network', type: 'device', values: { name: bridgeName(net), type: 'bridge', ports: [`${cpuDev}.${vid}`] } }],
        }),
      },
    },
  };
}
