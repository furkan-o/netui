// Editing the VLANs of an older switch chip (swconfig). Layouts are the ones
// recorded on the TL-WR1043ND v2 (two CPU ports) and the TL-WDR4300 (one);
// test/ar8327.ts says what the chip does with what netui writes.
import { describe, expect, it } from 'vitest';
import wrBoard from '../../test/fixtures/ubus/tl-wr1043nd-v2/luci-rpc.getBoardJSON.json';
import wrNetwork from '../../test/fixtures/ubus/tl-wr1043nd-v2/uci.get.network.json';
import wrSwitch from '../../test/fixtures/ubus/tl-wr1043nd-v2/netui.traffic.switch.json';
import wdrBoard from '../../test/fixtures/ubus/ap/tl-wdr4300/board.json';
import wdrNetwork from '../../test/fixtures/ubus/ap/tl-wdr4300/uci.get.network.json';
import wdrSwitch from '../../test/fixtures/ubus/ap/tl-wdr4300/netui.traffic.switch.json';
import { ar8327 } from '../../test/ar8327';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { BoardJson, BoardSwitch, SwitchState, UciConfig, UciSection } from '../api/types';
import type { UciOp } from '../api/uci';
import { gatewayVlans, hasVlans } from './apPorts';
import { wan2Ports } from './multiwanEdit';
import { vlanLabel } from '../components/vlanStyle';
import { currentPlan, editView, normalizeSwitch, renumberable, switchOps, vlanOf, type PortProfile, type Switch } from './ports';
import { chipSwitch } from './switchChip';
import { createNetworkOps, deleteNetworkOps, newNetworkDraft, renumberOps, validateNewNetwork, type NewNetworkDraft } from './vlans';

const firewall = () =>
  ({
    z1: { '.type': 'zone', '.name': 'z1', '.anonymous': true, '.index': 1, name: 'lan', network: ['lan'] },
    z2: { '.type': 'zone', '.name': 'z2', '.anonymous': true, '.index': 2, name: 'wan', network: ['wan', 'wan6'], masq: '1' },
  }) as unknown as UciConfig;

const section = (type: string, name: string, index: number, values: Record<string, string | string[]>): UciSection => ({
  '.type': type,
  '.name': name,
  '.anonymous': false,
  '.index': index,
  ...values,
});

interface Rig {
  network: UciConfig;
  board: BoardJson;
  live: SwitchState;
  cpu: string;
}
// The TL-WR1043ND v2 was recorded before the plugin named the chip; it has the
// same one as the TL-WDR4300, whose recording says so.
const chipInfo = { model: (wdrSwitch as SwitchState).model, vlans: (wdrSwitch as SwitchState).vlans };
const RIGS: Record<string, () => Rig> = {
  'TL-WR1043ND v2': () => ({
    network: structuredClone(wrNetwork.values) as unknown as UciConfig,
    board: wrBoard as unknown as BoardJson,
    live: { ...(wrSwitch as unknown as SwitchState), ...chipInfo },
    cpu: 'eth1',
  }),
  'TL-WDR4300': () => {
    // The recording is from an access point (its WAN bridged in); as shipped:
    const network = structuredClone(wdrNetwork.values) as unknown as UciConfig;
    network.cfg030f15!.ports = ['eth0.1'];
    network.lan = section('interface', 'lan', 3, { device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' });
    network.wan = section('interface', 'wan', 20, { device: 'eth0.2', proto: 'dhcp' });
    network.wan6 = section('interface', 'wan6', 21, { device: 'eth0.2', proto: 'dhcpv6' });
    return { network, board: wdrBoard as unknown as BoardJson, live: wdrSwitch as unknown as SwitchState, cpu: 'eth0' };
  },
};
const wr = RIGS['TL-WR1043ND v2']!;
const wdr = RIGS['TL-WDR4300']!;
/** The Ports and Networks pages can change its VLANs. */
const canEdit = (sw: Switch) => !sw.unsupported;

/** The switch as every page but Ports and Networks has it: the LAN bridge's view. */
const shown = (r: Rig, fw = firewall()): Switch => chipSwitch(normalizeSwitch(r.network, fw, undefined, r.board), r.network, fw, r.board, r.live);
/** As the Ports and Networks pages edit it: the chip's own VLANs, where netui can. */
const read = (r: Rig, fw = firewall()): Switch => editView(shown(r, fw));

/** The configs after `ops`, as rpcd would stage them. */
const stage = (r: Rig, fw: UciConfig, dhcp: UciConfig, ops: UciOp[]) => stageOn(new FakeRouter({ network: r.network, firewall: fw, dhcp }), ops);

const draft = (over: Partial<NewNetworkDraft> = {}): NewNetworkDraft => ({
  name: 'iot',
  vid: '10',
  address: '192.168.10.1',
  prefix: 24,
  dhcpEnabled: true,
  rangeStart: '192.168.10.100',
  rangeEnd: '192.168.10.249',
  leasetime: '12h',
  isolation: 'isolated',
  allPorts: true,
  ...over,
});

/** `r` with a network added through netui. */
function withNetwork(r: Rig, over: Partial<NewNetworkDraft> = {}) {
  const cfg = stage(r, firewall(), {}, createNetworkOps(draft(over), { sw: read(r), network: r.network, firewall: firewall() }));
  return { rig: { ...r, network: cfg.network! }, firewall: cfg.firewall!, dhcp: cfg.dhcp! };
}
const vlanSection = (n: UciConfig, vid: string) => Object.values(n).find((s) => s['.type'] === 'switch_vlan' && (s.vid ?? s.vlan) === vid);

describe.each(Object.entries(RIGS))('editing the VLANs of a switch chip: %s', (_, make) => {
  it('reads the shipped layout as one network on the LAN ports', () => {
    const sw = read(make());
    expect(canEdit(sw)).toBe(true);
    expect(sw.unsupported).toBeUndefined();
    // Everything else still sees a switch chip, read-only, as before.
    expect(shown(make())).toMatchObject({ unsupported: 'swconfig', vlanFiltering: false, bridge: 'br-lan' });
    expect(shown(make()).chip!.edit).toBeUndefined();
    expect(sw.vlans.map((v) => [v.vid, v.networks])).toEqual([[1, ['lan']]]);
    expect(sw.vlanFiltering).toBe(false);
    expect(sw.ports.map((p) => [p.name, p.role, p.profile.native])).toEqual([
      ['lan1', 'lan', 1],
      ['lan2', 'lan', 1],
      ['lan3', 'lan', 1],
      ['lan4', 'lan', 1],
      ['wan', 'wan', undefined],
    ]);
    expect(sw.chip!.edit).toMatchObject({ reserved: [2], fixed: 1, full: false });
  });

  it('writes nothing for the layout as it is', () => {
    const r = make();
    const sw = read(r);
    expect(switchOps(sw, currentPlan(sw), r.network)).toEqual([]);
  });

  it('adds a network without touching the LAN or the internet connection', () => {
    const r = make();
    const { rig, dhcp } = withNetwork(r);
    const n = rig.network;
    // Every section that was there is as it was, but for the LAN's DHCP and zones.
    for (const [name, s] of Object.entries(r.network)) expect(n[name], name).toMatchObject(s);
    expect(vlanSection(n, '10')).toMatchObject({ device: 'switch0', vlan: '3', vid: '10', ports: expect.stringMatching(/ 0t$/) });
    expect(Object.values(n).find((s) => s.name === 'br-iot')).toMatchObject({ '.type': 'device', type: 'bridge', ports: [`${r.cpu}.10`] });
    expect(n.iot).toMatchObject({ device: 'br-iot', proto: 'static', ipaddr: ['192.168.10.1/24'] });
    expect(dhcp.iot).toMatchObject({ interface: 'iot' });

    const before = ar8327(r.network);
    const after = ar8327(n);
    const sw = read(rig);
    expect(canEdit(sw)).toBe(true);
    expect(vlanOf(sw, 'iot')?.vid).toBe(10);
    for (const p of sw.ports) {
      // The LAN stays untagged where it was, with VLAN 10 tagged beside it.
      expect(after[p.num!]!.native, p.name).toBe(before[p.num!]!.native);
      expect(after[p.num!]!.tagged, p.name).toEqual(p.role === 'wan' ? before[p.num!]!.tagged : [10]);
    }
  });

  it('gives a port to the new network, and back', () => {
    const { rig } = withNetwork(make());
    const sw = read(rig);
    const plan = currentPlan(sw);
    plan.profiles.lan3 = { native: 10, tagged: [] };
    const moved = { ...rig, network: stage(rig, firewall(), {}, switchOps(sw, plan, rig.network)).network! };
    const after = read(moved);
    const lan3 = after.ports.find((p) => p.name === 'lan3')!;
    expect(lan3.profile).toEqual({ native: 10, tagged: [] });
    expect(ar8327(moved.network)[lan3.num!]).toEqual({ native: 10, tagged: [] });

    const back = currentPlan(after);
    back.profiles.lan3 = { native: 1, tagged: [10] };
    const restored = stage(moved, firewall(), {}, switchOps(after, back, moved.network)).network!;
    expect(ar8327(restored)).toEqual(ar8327(rig.network));
  });

  it('takes a port out of every network', () => {
    const r = make();
    const sw = read(r);
    const plan = currentPlan(sw);
    plan.profiles.lan4 = { tagged: [] };
    const n = stage(r, firewall(), {}, switchOps(sw, plan, r.network)).network!;
    const lan4 = sw.ports.find((p) => p.name === 'lan4')!;
    expect(ar8327(n)[lan4.num!]).toEqual({ tagged: [] });
    expect(read({ ...r, network: n }).ports.find((p) => p.name === 'lan4')).toMatchObject({ role: 'unused' });
  });

  it('renumbers a network with everything that names its device', () => {
    const { rig } = withNetwork(make());
    const n = stage(rig, firewall(), {}, renumberOps(read(rig), 10, 30, rig.network)).network!;
    const sw = read({ ...rig, network: n });
    expect(vlanOf(sw, 'iot')?.vid).toBe(30);
    expect(Object.values(n).find((s) => s.name === 'br-iot')!.ports).toEqual([`${rig.cpu}.30`]);
    expect(JSON.stringify(n)).not.toContain(`${rig.cpu}.10`);
    expect(ar8327(n)[sw.ports.find((p) => p.name === 'lan1')!.num!]).toEqual({ native: 1, tagged: [30] });
  });

  it('deleting the network leaves the config as it was before it', () => {
    const r = make();
    const { rig, firewall: fw, dhcp } = withNetwork(r);
    const cfg = stage(rig, fw, dhcp, deleteNetworkOps('iot', { sw: read(rig), network: rig.network, dhcp, firewall: fw }));
    expect(cfg.network).toEqual(r.network);
    expect(cfg.firewall).toEqual(firewall());
    expect(cfg.dhcp).toEqual({});
  });

  it('does what the plan says after any sequence of edits', () => {
    // A small generator with a fixed seed: the same sequences every run.
    let seed = 20261224;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const start = make();
    const wanSection = structuredClone(vlanSection(start.network, '2'));
    for (let run = 0; run < 40; run++) {
      let rig = make();
      let fw = firewall();
      let dhcp: UciConfig = {};
      for (let step = 0; step < 12; step++) {
        const sw = read(rig, fw);
        expect(canEdit(sw)).toBe(true);
        const nets = sw.vlans.flatMap((v) => v.networks).filter((x) => x !== 'lan');
        const vids = sw.vlans.map((v) => v.vid);
        let ops: UciOp[];
        let want: Record<string, PortProfile> | undefined;
        const kind = random(5);
        if (kind === 0 && nets.length < 5) {
          const name = `n${run}x${step}`;
          const d = { ...newNetworkDraft(sw, []), name, allPorts: random(2) === 1, isolation: random(2) ? ('isolated' as const) : ('trusted' as const) };
          expect(validateNewNetwork(d, { sw, network: rig.network, dhcp, firewall: fw, others: [] })).toEqual({});
          ops = createNetworkOps(d, { sw, network: rig.network, firewall: fw });
        } else if (kind === 1 && nets.length) {
          ops = deleteNetworkOps(nets[random(nets.length)]!, { sw, network: rig.network, dhcp, firewall: fw });
        } else if (kind === 2 && nets.length) {
          const from = vlanOf(sw, nets[random(nets.length)]!)!.vid;
          const to = 100 + random(3000);
          if (vids.includes(to)) continue;
          ops = renumberOps(sw, from, to, rig.network);
        } else {
          const plan = currentPlan(sw);
          const port = ['lan1', 'lan2', 'lan3', 'lan4'][random(4)]!;
          const native = random(6) === 0 ? undefined : vids[random(vids.length)]!;
          const tagged = vids.filter((v) => v !== native && random(2) === 1);
          plan.profiles[port] = native === undefined ? { tagged } : { native, tagged };
          want = plan.profiles;
          ops = switchOps(sw, plan, rig.network);
        }
        const cfg = stage(rig, fw, dhcp, ops);
        rig = { ...rig, network: cfg.network! };
        fw = cfg.firewall!;
        dhcp = cfg.dhcp!;

        const after = read(rig, fw);
        const chip = ar8327(rig.network);
        for (const p of after.ports) {
          if (p.role === 'wan') continue;
          // What the page shows is what the chip does ...
          expect(chip[p.num!]).toEqual(p.profile);
          // ... and what was asked for.
          if (want) expect(p.profile).toEqual(want[p.name]);
        }
        // Every VLAN reaches the router, tagged; the internet side and the LAN's own devices never change.
        const cpu = after.chip!.cpus.find((c) => c.device === rig.cpu)!.num;
        for (const v of after.vlans) expect(chip[cpu]!.tagged).toContain(v.vid);
        expect(vlanSection(rig.network, '2')).toEqual(wanSection);
        for (const s of ['wan', 'wan6', 'lan', 'cfg030f15']) expect(rig.network[s]).toEqual(start.network[s]);
        for (const s of Object.values(rig.network)) if (s['.type'] === 'switch_vlan') expect(typeof s.ports).toBe('string');
      }
    }
  });
});

describe('a switch chip netui does not edit', () => {
  /** The layout after `change`, which must be read-only and show what it did before editing existed. */
  const readOnly = (change: (r: Rig) => void) => {
    const r = wr();
    change(r);
    const sw = read(r);
    expect(canEdit(sw)).toBe(false);
    expect(sw.unsupported).toBeDefined();
    expect(sw.ports.map((p) => p.name)).toEqual(['lan1', 'lan2', 'lan3', 'lan4', 'wan']);
    // No page can change its ports, whatever it asks for.
    const plan = currentPlan(sw);
    plan.profiles.lan1 = { tagged: [] };
    plan.profiles.lan2 = { native: 1, tagged: [] };
    expect(switchOps(sw, plan, r.network)).toEqual([]);
    return sw;
  };
  const byVid = (r: Rig, vid: string) => vlanSection(r.network, vid)!;

  it.each(['Atheros AR8216', 'Atheros AR8236', 'Atheros AR724X/AR933X built-in', 'rt305x-esw', 'mt7620', 'RTL8367', null, undefined])(
    'an unknown or limited chip: %s',
    (model) => {
      readOnly((r) => {
        r.live = { ...r.live, model };
      });
    },
  );

  it.each<[string, (r: Rig) => void]>([
    ['VLANs switched off', (r) => (r.network.cfg073777!.enable_vlan = '0')],
    ['a chip that is not reset', (r) => delete r.network.cfg073777!.reset],
    ['a second switch', (r) => (r.network.sw1 = section('switch', 'sw1', 30, { name: 'switch1', enable_vlan: '1', reset: '1' }))],
    ['settings for one port', (r) => (r.network.sp = section('switch_port', 'sp', 30, { device: 'switch0', port: '3', pvid: '5' }))],
    ['ports as a list, which swconfig ignores', (r) => (byVid(r, '1').ports = ['1', '2', '3', '4', '0t'])],
    ['a port untagged in two VLANs', (r) => (r.network.x = section('switch_vlan', 'x', 30, { device: 'switch0', vlan: '3', ports: '4 0t' }))],
    ['two VLANs with one ID', (r) => (r.network.x = section('switch_vlan', 'x', 30, { device: 'switch0', vlan: '3', vid: '1', ports: '0t' }))],
    ['a VLAN without a number', (r) => (r.network.x = section('switch_vlan', 'x', 30, { device: 'switch0', ports: '0t' }))],
    ['the LAN untagged on the CPU port', (r) => {
      byVid(r, '1').ports = '1 2 3 4 0';
      r.network.cfg030f15!.ports = ['eth1'];
    }],
    ['a VLAN-filtering bridge above the chip', (r) => (r.network.bv = section('bridge-vlan', 'bv', 30, { device: 'br-lan', vlan: '1', ports: ['eth1:t'] }))],
    ['two of its VLANs in one bridge', (r) => {
      r.network.x = section('switch_vlan', 'x', 30, { device: 'switch0', vlan: '3', ports: '4t 0t' });
      r.network.cfg030f15!.ports = ['eth1.1', 'eth1.3'];
    }],
    ['the LAN and the internet on one port', (r) => (byVid(r, '1').ports = '1 2 3 4 5t 0t')],
  ])('%s', (_, change) => {
    readOnly(change);
  });

  it('still shows the internet port as that, whatever the connection is built on', () => {
    const r = wr();
    r.live = { ...r.live, model: 'Atheros AR8216' };
    r.network.wan!.device = r.network.wan6!.device = 'eth0.2.35';
    const sw = read(r);
    expect(canEdit(sw)).toBe(false);
    expect(sw.ports.find((p) => p.name === 'wan')).toMatchObject({ role: 'wan', wanLabel: 'WAN' });
  });

  it('reads a LAN bridge that holds its VLAN device under a declared name', () => {
    const r = wr();
    r.live = { ...r.live, model: 'Atheros AR8216' };
    r.network.d = section('device', 'd', 40, { name: 'vlan1', type: '8021q', ifname: 'eth1', vid: '1' });
    r.network.cfg030f15!.ports = ['vlan1'];
    expect(read(r).ports.find((p) => p.name === 'lan1')).toMatchObject({ role: 'lan', profile: { native: 1, tagged: [] } });
  });

  it('before the chip or the firewall has been read', () => {
    const r = wr();
    expect(canEdit(chipSwitch(normalizeSwitch(r.network, firewall(), undefined, r.board), r.network, firewall(), r.board, undefined))).toBe(false);
    expect(canEdit(chipSwitch(normalizeSwitch(r.network, undefined, undefined, r.board), r.network, undefined, r.board, r.live))).toBe(false);
  });
});

describe('the internet connection on something built on its VLAN', () => {
  // The WAN's VLAN is 2 on both routers, on the CPU port device `wanCpu`.
  it.each<[string, (r: Rig, wanCpu: string) => void]>([
    ['a VLAN stacked on it, as some providers need', (r, c) => (r.network.wan!.device = r.network.wan6!.device = `${c}.2.35`)],
    ['a device over it with another address', (r, c) => {
      r.network.m = section('device', 'm', 40, { name: 'wanmac', type: 'macvlan', ifname: `${c}.2` });
      r.network.wan!.device = r.network.wan6!.device = 'wanmac';
    }],
    ['a VLAN device declared under its own name', (r, c) => {
      r.network.m = section('device', 'm', 40, { name: 'uplink', type: '8021q', ifname: c, vid: '2' });
      r.network.wan!.device = r.network.wan6!.device = 'uplink';
    }],
    ['a provider VLAN over a declared device', (r, c) => {
      r.network.m = section('device', 'm', 40, { name: 'uplink', type: '8021q', ifname: c, vid: '2' });
      r.network.t = section('device', 't', 41, { name: 'isp', type: '8021q', ifname: 'uplink', vid: '35' });
      r.network.wan!.device = r.network.wan6!.device = 'isp';
    }],
  ])('%s: still the internet side', (_, change) => {
    for (const [make, wanCpu] of [[wr, 'eth0'], [wdr, 'eth0']] as const) {
      const r = make();
      change(r, wanCpu);
      const sw = read(r);
      expect(canEdit(sw)).toBe(true);
      const wan = sw.ports.find((p) => p.name === 'wan')!;
      expect(wan).toMatchObject({ role: 'wan', profile: { tagged: [] } });
      expect(sw.vlans.map((v) => v.vid)).toEqual([1]);
      expect(sw.chip!.edit!.reserved).toContain(2);
      const { rig } = withNetwork(r);
      // The new network never reaches the internet port.
      expect(ar8327(rig.network)[wan.num!]).toEqual(ar8327(r.network)[wan.num!]);
      expect(vlanSection(rig.network, '10')!.ports).not.toMatch(new RegExp(`(^| )${wan.num}t?( |$)`));
    }
  });
});

describe('a board that does not number its LAN ports', () => {
  // As some boards' board.json has it: four ports with the role "lan" and no index.
  const unnumbered = () => {
    const r = wdr();
    r.board = structuredClone(r.board);
    for (const p of (r.board.switch!.switch0 as BoardSwitch).ports) delete p.index;
    return r;
  };

  it('gives each port a name of its own, by its number on the chip', () => {
    const sw = read(unnumbered());
    expect(sw.ports.map((p) => [p.name, p.num])).toEqual([
      ['lan-p2', 2],
      ['lan-p3', 3],
      ['lan-p4', 4],
      ['lan-p5', 5],
      ['wan', 1],
    ]);
    expect(canEdit(sw)).toBe(true);
  });

  it('changes the one port asked for, and nothing when nothing is asked', () => {
    const r = unnumbered();
    // Port 5 on a network of its own, made in LuCI.
    vlanSection(r.network, '1')!.ports = '2 3 4 0t';
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', vid: '10', ports: '5 0t' });
    const sw = read(r);
    expect(switchOps(sw, currentPlan(sw), r.network)).toEqual([]);
    const plan = currentPlan(sw);
    plan.profiles['lan-p3'] = { native: 10, tagged: [] };
    const chip = ar8327(stage(r, firewall(), {}, switchOps(sw, plan, r.network)).network!);
    expect([2, 3, 4, 5].map((n) => chip[n]!.native)).toEqual([1, 10, 1, 10]);
  });

  it('tells ports apart that a board gives one number, too', () => {
    const r = wdr();
    r.board = structuredClone(r.board);
    for (const p of (r.board.switch!.switch0 as BoardSwitch).ports) if (p.role === 'lan') p.index = 1;
    const sw = read(r);
    expect(sw.ports.map((p) => p.name)).toEqual(['lan1-p2', 'lan1-p3', 'lan1-p4', 'lan1-p5', 'wan']);
    expect(canEdit(sw)).toBe(true);
  });
});

describe('layouts made in LuCI', () => {
  it('edits around a VLAN shared with the internet port (TV from the provider)', () => {
    const r = wr();
    // VLAN 1 without lan4 (port 1); VLAN 7 between the WAN port and lan4, past the router.
    vlanSection(r.network, '1')!.ports = '2 3 4 0t';
    r.network.tv = section('switch_vlan', 'tv', 30, { device: 'switch0', vlan: '3', vid: '7', ports: '5t 1' });
    const sw = read(r);
    expect(canEdit(sw)).toBe(true);
    expect(sw.vlans.map((v) => v.vid)).toEqual([1]);
    expect(sw.chip!.edit!.reserved).toEqual([2, 7, 3]);
    expect(sw.ports.find((p) => p.name === 'lan4')!.locked).toMatch(/internet port/);

    const { rig } = withNetwork(r);
    expect(rig.network.tv).toEqual(r.network.tv);
    // Tagged on the three LAN ports, never on the TV port or the WAN.
    expect(vlanSection(rig.network, '10')!.ports).toBe('2t 3t 4t 0t');
  });

  it('leaves the LAN part of a port it cannot change alone', () => {
    const r = wr();
    vlanSection(r.network, '1')!.ports = '1t 2 3 4 0t';
    r.network.tv = section('switch_vlan', 'tv', 30, { device: 'switch0', vlan: '3', vid: '7', ports: '5t 1' });
    const sw = read(r);
    expect(sw.ports.find((p) => p.name === 'lan4')!.locked).toBeDefined();
    const plan = currentPlan(sw);
    plan.profiles.lan1 = { tagged: [] };
    // Even when asked to: lan4 (port 1) keeps its tag.
    plan.profiles.lan4 = { tagged: [] };
    expect(switchOps(sw, plan, r.network)).toEqual([
      { op: 'set', config: 'network', section: vlanSection(r.network, '1')!['.name'], values: { ports: '1t 2 3 0t' } },
    ]);
  });

  it('knows a network directly on its VLAN device, and moves that with its ID', () => {
    const r = wr();
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', ports: '1t 0t' });
    r.network.cams = section('interface', 'cams', 31, { device: 'eth1.3', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' });
    const sw = read(r);
    expect(vlanOf(sw, 'cams')?.vid).toBe(3);
    const n = stage(r, firewall(), {}, renumberOps(sw, 3, 40, r.network)).network!;
    expect(n.cams!.device).toBe('eth1.40');
    expect(n.sv).toMatchObject({ vlan: '3', vid: '40', ports: '1t 0t' });
  });

  it('a VLAN device declared as a section follows a new ID with its `vid`', () => {
    const r = wr();
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', vid: '10', ports: '1t 0t' });
    r.network.d10 = section('device', 'd10', 31, { name: 'eth1.10', type: '8021q', ifname: 'eth1', vid: '10' });
    r.network.cams = section('interface', 'cams', 32, { device: 'eth1.10', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' });
    const sw = read(r);
    expect(vlanOf(sw, 'cams')?.vid).toBe(10);
    const n = stage(r, firewall(), {}, renumberOps(sw, 10, 30, r.network)).network!;
    expect(n.sv).toMatchObject({ vid: '30' });
    expect(n.d10).toMatchObject({ name: 'eth1.30', vid: '30', ifname: 'eth1' });
    expect(n.cams!.device).toBe('eth1.30');
    expect(vlanOf(read({ ...r, network: n }), 'cams')?.vid).toBe(30);
  });

  it('one declared under a name of its own keeps the name, and goes with its network', () => {
    const r = wr();
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', vid: '10', ports: '1t 0t' });
    r.network.d10 = section('device', 'd10', 31, { name: 'camnet', type: '8021q', ifname: 'eth1', vid: '10' });
    r.network.cams = section('interface', 'cams', 32, { device: 'camnet', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' });
    const sw = read(r);
    expect(vlanOf(sw, 'cams')?.vid).toBe(10);
    const n = stage(r, firewall(), {}, renumberOps(sw, 10, 30, r.network)).network!;
    expect(n.d10).toMatchObject({ name: 'camnet', vid: '30', ifname: 'eth1' });
    expect(n.cams!.device).toBe('camnet');
    expect(vlanOf(read({ ...r, network: n }), 'cams')?.vid).toBe(30);

    const gone = stage(r, firewall(), {}, deleteNetworkOps('cams', { sw, network: r.network, dhcp: {}, firewall: firewall() })).network!;
    expect(gone.sv ?? gone.d10 ?? gone.cams).toBeUndefined();
    // Its ID cannot be given to another network while the device is there.
    delete r.network.sv;
    delete r.network.cams;
    expect(validateNewNetwork(draft({ vid: '10' }), { sw: read(r), network: r.network, dhcp: {}, firewall: firewall(), others: [] }).vid).toMatch(/in use/);
  });

  it('leaves an 802.1ad device with the same number alone: another kind of tag', () => {
    const r = wr();
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', vid: '10', ports: '1t 0t' });
    r.network.cams = section('interface', 'cams', 31, { device: 'eth1.10', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' });
    r.network.ad = section('device', 'ad', 32, { name: 'svc', type: '8021ad', ifname: 'eth1', vid: '10' });
    r.network.carrier = section('interface', 'carrier', 33, { device: 'svc', proto: 'none' });
    const sw = read(r);
    expect(vlanOf(sw, 'cams')?.networks).toEqual(['cams']);
    const moved = stage(r, firewall(), {}, renumberOps(sw, 10, 30, r.network)).network!;
    expect(moved.ad).toEqual(r.network.ad);
    const gone = stage(r, firewall(), {}, deleteNetworkOps('cams', { sw, network: r.network, dhcp: {}, firewall: firewall() })).network!;
    expect(gone.ad).toEqual(r.network.ad);
    expect(gone.carrier).toEqual(r.network.carrier);
  });

  it.each<[string, (r: Rig) => void]>([
    ['a VLAN stacked on one of its networks', (r) => (r.network.x = section('interface', 'x', 40, { device: 'eth1.10.7', proto: 'none' }))],
    ['a device over one of its networks', (r) => (r.network.x = section('device', 'x', 40, { name: 'mv0', type: 'macvlan', ifname: 'eth1.10' }))],
    ['a VLAN stacked on the LAN', (r) => (r.network.x = section('interface', 'x', 40, { device: 'eth1.1.7', proto: 'none' }))],
  ])('is read-only with %s: it would have to follow a new ID', (_, change) => {
    const r = wr();
    r.network.sv = section('switch_vlan', 'sv', 30, { device: 'switch0', vlan: '3', vid: '10', ports: '1t 0t' });
    change(r);
    expect(canEdit(read(r))).toBe(false);
  });

  it('the LAN keeps its VLAN ID, whichever network on it is edited', () => {
    const { rig } = withNetwork(wr());
    rig.network.mgmt = section('interface', 'mgmt', 40, { device: 'br-lan', proto: 'static', ipaddr: '10.9.9.1', netmask: '255.255.255.0' });
    const sw = read(rig);
    expect(vlanOf(sw, 'mgmt')?.vid).toBe(1);
    expect(renumberable(sw, 'mgmt')).toBeUndefined();
    expect(renumberable(sw, 'lan')).toBeUndefined();
    expect(renumberable(sw, 'iot')?.vid).toBe(10);
    // Not even when asked to.
    expect(renumberOps(sw, 1, 30, rig.network)).toEqual([]);
  });

  it('stops at the end of the chip’s VLAN table', () => {
    const r = wr();
    r.live = { ...r.live, vlans: 4 };
    expect(read(r).chip!.edit!.full).toBe(false);
    const { rig } = withNetwork(r);
    // Places 1 to 3 are taken (0 is not used): no fourth VLAN.
    expect(vlanSection(rig.network, '10')!.vlan).toBe('3');
    const sw = read(rig);
    expect(sw.chip!.edit!.full).toBe(true);
    const ctx = { sw, network: rig.network, dhcp: {}, firewall: firewall(), others: [] };
    expect(validateNewNetwork(draft({ name: 'cams', vid: '20', address: '192.168.20.1', rangeStart: '192.168.20.100', rangeEnd: '192.168.20.200' }), ctx).vid).toMatch(/no room/);
    expect(switchOps(sw, { ...currentPlan(sw), vlans: [...currentPlan(sw).vlans, { vid: 20, networks: [] }] }, rig.network)).toEqual([]);
    // And no network without its VLAN: nothing at all is written.
    expect(createNetworkOps(draft({ name: 'cams', vid: '20' }), { sw, network: rig.network, firewall: firewall() })).toEqual([]);
    // A section the table has no place for never reached the chip: not a layout netui knows.
    rig.live = { ...rig.live, vlans: 3 };
    expect(canEdit(read(rig))).toBe(false);
  });

  it('refuses names and IDs that are taken outside its networks', () => {
    const r = wr();
    r.network.d = section('device', 'd', 30, { name: 'br-iot', type: 'bridge' });
    r.network.modem = section('interface', 'modem', 31, { device: 'eth1.50', proto: 'static', ipaddr: '192.168.100.2', netmask: '255.255.255.0' });
    const ctx = { sw: read(r), network: r.network, dhcp: {}, firewall: firewall(), others: [] };
    expect(validateNewNetwork(draft(), ctx).name).toMatch(/br-iot is already used/);
    expect(validateNewNetwork(draft({ name: 'cams', vid: '2' }), ctx).vid).toMatch(/in use/);
    expect(validateNewNetwork(draft({ name: 'cams', vid: '50' }), ctx).vid).toMatch(/in use/);
    expect(validateNewNetwork(draft({ name: 'cams', vid: '51' }), ctx).vid).toBeUndefined();
  });
});

describe('the rest of netui on a switch chip', () => {
  it('access points get the LAN only, as before', () => {
    const { rig } = withNetwork(wr());
    // What access point code and sync are given: the LAN bridge.
    const gw = gatewayVlans(shown(rig));
    expect(gw).toEqual({ lan: 1, vlans: [{ vid: 1, networks: ['lan'] }] });
    expect(hasVlans(gw)).toBe(false);
    // The same answer sync gets from the config alone.
    expect(gatewayVlans(normalizeSwitch(rig.network, undefined, undefined, undefined))).toEqual(gw);
  });

  it('access point views name networks by the LAN bridge, whatever the chip calls its VLANs', () => {
    // The LAN as VLAN 5 on the chip, and another network with ID 1.
    const r = wr();
    Object.assign(vlanSection(r.network, '1')!, { vid: '5' });
    r.network.cfg030f15!.ports = ['eth1.5'];
    const { rig } = withNetwork(r, { vid: '1' });
    expect(read(rig).vlans.map((v) => [v.vid, v.networks])).toEqual([[1, ['iot']], [5, ['lan']]]);
    expect(vlanLabel(read(rig), 1)).toBe('IoT (1)');
    // An access point's LAN ports are on its VLAN 1: the LAN, not the chip's VLAN 1.
    expect(gatewayVlans(shown(rig))).toEqual({ lan: 1, vlans: [{ vid: 1, networks: ['lan'] }] });
    expect(vlanLabel(shown(rig), 1)).toBe('LAN');
  });

  it('a mesh is not told to carry a VLAN its bridge does not have', () => {
    const r = wr();
    const wireless = { netui_mesh: section('wifi-iface', 'netui_mesh', 1, { mode: 'mesh', network: 'lan' }) } as UciConfig;
    const ops = createNetworkOps(draft(), { sw: read(r), network: r.network, firewall: firewall(), wireless });
    expect(ops.some((o) => o.config === 'wireless')).toBe(false);
    const { rig } = withNetwork(r);
    expect(renumberOps(read(rig), 10, 30, rig.network, wireless).some((o) => o.config === 'wireless')).toBe(false);
  });

  it('offers no front port as a second internet port: they are no devices', () => {
    expect(wan2Ports(shown(wr()))).toEqual([]);
    // And whatever is asked of the bridge's view, no front port is written into a bridge.
    const sw = shown(wr());
    const plan = currentPlan(sw);
    plan.profiles.lan1 = { native: 1, tagged: [] };
    expect(switchOps(sw, plan, wr().network)).toEqual([]);
  });

  it('a chip netui does not edit still has its LAN bridge kept in order', () => {
    // Made by hand: the CPU port tagged into a VLAN-filtering br-lan, as on main.
    const r = wdr();
    r.network.cfg030f15!.ports = ['eth0'];
    r.network.lan!.device = 'br-lan.1';
    r.network.bv1 = section('bridge-vlan', 'bv1', 40, { device: 'br-lan', vlan: '1', ports: ['eth0:t'] });
    r.network.bv10 = section('bridge-vlan', 'bv10', 41, { device: 'br-lan', vlan: '10', ports: ['eth0:t'] });
    r.network.iot = section('interface', 'iot', 42, { device: 'br-lan.10', proto: 'static', ipaddr: '192.168.10.1', netmask: '255.255.255.0' });
    const sw = read(r);
    expect(sw.unsupported).toBe('swconfig');
    const wireless = { netui_mesh: section('wifi-iface', 'netui_mesh', 1, { mode: 'mesh', network: 'lan', network_vlan: ['10:t'] }) } as UciConfig;
    const ops = deleteNetworkOps('iot', { sw, network: r.network, dhcp: {}, firewall: firewall(), wireless });
    // Its bridge VLAN goes with the network, the mesh stops carrying it, and no front port is named.
    expect(ops).toContainEqual({ op: 'delete', config: 'network', section: 'bv10' });
    expect(ops).toContainEqual({ op: 'unset', config: 'wireless', section: 'netui_mesh', options: ['network_vlan'] });
    expect(JSON.stringify(ops)).not.toMatch(/lan[1-4]/);
  });
});
