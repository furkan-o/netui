import { describe, expect, it } from 'vitest';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { UciOp } from '../api/uci';
import type { UciConfig } from '../api/types';
import type { Client } from './clients';
import { localSubnets } from './network';
import { normalizeSwitch, vlanOf } from './ports';
import { normalizeApproval } from './approval';
import { watchOn } from './blocked';
import { discoveryOf, sharesOf } from './sharing';
import { defaultAssign, existingGroup, groupSsid, isCamera, newPassword, planHome, suggestGroup, type HomePlanInput } from './homePlan';
import { normalizeWifi } from './wifi';
import { isolationChecks, type AccessContext } from './access';

// The DL-WRX36 "plain" recording: one LAN on br-lan (lan1..4), two radios.
const f = wrxFixtures('plain');
const client = (mac: string, name: string, extra: Partial<Client> = {}): Client => ({ mac, name, network: 'lan', ip: '192.168.1.50', randomMac: false, ...extra }) as Client;
const tv = client('aa:00:00:00:00:01', 'living-room-tv', { wireless: { ssid: 'OpenWrt' } as never });
const cam = client('aa:00:00:00:00:02', 'doorbell-camera', { wireless: { ssid: 'OpenWrt' } as never });
const nas = client('aa:00:00:00:00:03', 'nas', { wired: { port: 'lan2', mesh: false, age: 1, alone: true } });
const plug = client('aa:00:00:00:00:04', 'smart-plug', { wired: { port: 'lan3', mesh: false, age: 1 } });
const laptop = client('aa:00:00:00:00:05', 'laptop', { wireless: { ssid: 'OpenWrt' } as never });

function input(over: Partial<HomePlanInput> = {}): HomePlanInput {
  const network = f.uci.network();
  const firewall = f.uci.firewall();
  return {
    create: ['smart', 'cameras', 'guests'],
    existing: {},
    assign: { [tv.mac]: 'smart', [cam.mac]: 'cameras', [nas.mac]: 'family', [plug.mac]: 'smart', [laptop.mac]: 'family' },
    ssidBase: 'Home',
    keys: { smart: 'smart-pass-1', cameras: 'camera-pass', guests: 'guest-pass' },
    approval: true,
    counting: true,
    relay: true,
    movePorts: true,
    sw: normalizeSwitch(network, firewall, f.deviceStatus(), f.board()),
    network,
    firewall,
    wireless: f.uci.wireless(),
    dhcp: f.uci.dhcp(),
    subnets: localSubnets(network, firewall, f.ifaceDump()),
    clients: [tv, cam, nas, plug, laptop],
    radios: ['radio0', 'radio1'],
    aps: [],
    ...over,
  };
}

function applied(ops: UciOp[]) {
  const r = new FakeRouter({ network: f.uci.network(), firewall: f.uci.firewall(), wireless: f.uci.wireless(), dhcp: f.uci.dhcp() });
  const out: Record<string, UciConfig> = { ...stageOn(r, ops), wireless: r.current('wireless')! };
  return out;
}

describe('suggestions', () => {
  it('puts gadgets in the smart home, cameras with cameras, the rest with the family', () => {
    expect(suggestGroup(tv)).toBe('smart');
    expect(suggestGroup(plug)).toBe('smart');
    expect(suggestGroup(cam)).toBe('cameras');
    expect(suggestGroup(laptop)).toBe('family');
    expect(suggestGroup(client('aa:00:00:00:00:09', 'openwrt-ap'))).toBeUndefined();
  });

  it('knows a network people already made for a group by its name', () => {
    const network = f.uci.network();
    network.iot = { '.name': 'iot', '.type': 'interface', '.anonymous': false, '.index': 50, proto: 'static' } as never;
    expect(existingGroup('smart', network, {})).toBe('iot');
    expect(existingGroup('guests', network, {})).toBeUndefined();
    expect(existingGroup('guests', network, { iot: 'guests' })).toBe('iot');
  });

  it('leaves devices on networks people made where they are', () => {
    expect(defaultAssign({ ...laptop, network: 'lab' } as Client, {})).toBe('stay');
    expect(defaultAssign({ ...tv, network: 'iot' } as Client, { smart: 'iot' })).toBe('smart');
    expect(defaultAssign(tv, {})).toBe('smart');
    // A camera goes with the gadgets, also when there is a Cameras group: most need the internet,
    // and only its owner knows. The page says so on its row.
    expect(defaultAssign(cam, {}, ['family', 'smart'])).toBe('smart');
    expect(defaultAssign(cam, {}, ['family', 'smart', 'cameras'])).toBe('smart');
    expect(defaultAssign({ ...cam, network: 'iot' } as Client, { smart: 'iot' }, ['family', 'smart', 'cameras'])).toBe('smart');
    expect(isCamera(cam)).toBe(true);
    expect(isCamera(tv)).toBe(false);
    const p = planHome(input({ assign: { [laptop.mac]: 'stay' }, clients: [{ ...laptop, network: 'lab' } as Client] }));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves).toEqual([]);
  });

  it('makes passwords that are easy to type', () => {
    expect(newPassword()).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  });
});

describe('the plan', () => {
  it('creates the networks, their WiFi, shares, the relay, approval and counting in one change', () => {
    const p = planHome(input());
    if (!p.ok) throw new Error(p.error);
    const c = applied(p.ops);
    // Three VLAN networks with DHCP and zones of their own; cameras without the internet.
    for (const n of ['smarthome', 'cameras', 'guests']) {
      expect(c.network![n]).toMatchObject({ '.type': 'interface', proto: 'static' });
      expect(c.dhcp![n]).toMatchObject({ interface: n });
    }
    const fwd = Object.values(c.firewall!).filter((s) => s['.type'] === 'forwarding');
    expect(fwd).toContainEqual(expect.objectContaining({ src: 'smarthome', dest: 'wan' }));
    expect(fwd).toContainEqual(expect.objectContaining({ src: 'guests', dest: 'wan' }));
    expect(fwd).not.toContainEqual(expect.objectContaining({ src: 'cameras' }));
    // The LAN reaches the smart home and the cameras, as shares.
    expect(sharesOf(c.firewall!, []).map((s) => s.name)).toEqual(['LAN can reach everything on Smart Home', 'LAN can reach everything on Cameras']);
    expect(discoveryOf(c.firewall!).networks).toEqual(['cameras', 'lan', 'smarthome']);
    expect(c.firewall!.netui_mdns_smarthome).toBeDefined();
    // WiFi on both radios, guests kept apart from each other.
    const wifi = normalizeWifi(c.wireless!);
    expect(wifi.wlans.find((w) => w.ssid === 'Home Guests')).toMatchObject({ isolate: true, network: ['guests'] });
    expect(wifi.wlans.find((w) => w.ssid === 'Home Smart Home')?.members).toHaveLength(2);
    // New devices on the LAN wait; everything known is approved; counting is on.
    expect(normalizeApproval(c.firewall!).networks).toEqual(['lan']);
    expect(normalizeApproval(c.firewall!).macs.has(tv.mac)).toBe(true);
    expect(watchOn(c.firewall!)).toBe(true);
    expect(p.purposes).toEqual({ lan: 'trusted', smarthome: 'smart', cameras: 'local', guests: 'guests' });
  });

  it('moves a wired device alone on its port with the port, and lists the rest', () => {
    const p = planHome(input());
    if (!p.ok) throw new Error(p.error);
    const smart = p.moves.find((m) => m.network === 'smarthome')!;
    expect(smart.wifi.map((c) => c.name)).toEqual(['living-room-tv']);
    // The plug shares its port with something else (not alone): moved by hand.
    expect(smart.manual.map((c) => c.name)).toEqual(['smart-plug']);
    const c = applied(p.ops);
    const sw = normalizeSwitch(c.network!, c.firewall!, f.deviceStatus(), f.board());
    // The NAS stays on the LAN: no move.
    expect(p.moves.find((m) => m.network === 'lan')).toBeUndefined();
    expect(vlanOf(sw, 'smarthome')).toBeDefined();
  });

  it('moves a lone wired camera port to the cameras network', () => {
    const wiredCam = { ...cam, wireless: undefined, wired: { port: 'lan4', mesh: false, age: 1, alone: true } } as Client;
    const p = planHome(input({ clients: [wiredCam], assign: { [wiredCam.mac]: 'cameras' } }));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves[0]).toMatchObject({ network: 'cameras', ports: [{ port: 'lan4' }] });
    const c = applied(p.ops);
    const sw = normalizeSwitch(c.network!, c.firewall!, f.deviceStatus(), f.board());
    const camVid = vlanOf(sw, 'cameras')!.vid;
    expect(sw.ports.find((x) => x.name === 'lan4')!.profile.native).toBe(camVid);
    expect(sw.ports.find((x) => x.name === 'lan1')!.profile.native).toBe(vlanOf(sw, 'lan')!.vid);
  });

  it('refuses short passwords and names that are taken', () => {
    expect(planHome(input({ keys: { smart: 'short', cameras: 'camera-pass', guests: 'guest-pass' } }))).toMatchObject({ ok: false, error: expect.stringMatching(/Smart Home WiFi password/) });
    const network = f.uci.network();
    network.guests = { '.name': 'guests', '.type': 'interface', '.anonymous': false, '.index': 50, proto: 'static' } as never;
    expect(planHome(input({ network }))).toMatchObject({ ok: false, error: expect.stringMatching(/guests is already there/) });
  });

  it('keeps new networks clear of the internet side and of each other', () => {
    // The router's own internet address is in 192.168.20.x, where the first new network would go.
    const attached = [...input().subnets, { network: 'wan', address: '192.168.20.0', prefix: 24, gateway: '192.168.20.7' }];
    const p = planHome(input({ attached }));
    if (!p.ok) throw new Error(p.error);
    const used = p.networks.map((n) => n.address);
    expect(used).not.toContain('192.168.20.1');
    expect(new Set(used).size).toBe(used.length);
    // A whole 192.168.0.0/16 upstream leaves no room in that range: say so instead of overlapping.
    const wide = planHome(input({ attached: [...input().subnets, { network: 'wan', address: '192.168.0.0', prefix: 16, gateway: '192.168.0.7' }] }));
    expect(wide).toMatchObject({ ok: false, error: expect.stringMatching(/Overlaps the wan network/) });
  });

  it('runs the checks of the Add Network form: a zone or DHCP pool of that name counts as taken', () => {
    const firewall = f.uci.firewall();
    firewall.zg = { '.name': 'zg', '.type': 'zone', '.anonymous': true, '.index': 80, name: 'guests', network: ['guest_wifi'] } as never;
    expect(planHome(input({ firewall }))).toMatchObject({ ok: false, error: expect.stringMatching(/Guests: "guests" is already used/) });
  });

  it('writes WiFi this router can start: no BSS transition with the basic WiFi package', () => {
    const basic = planHome(input({ basicWifi: true }));
    const full = planHome(input());
    if (!basic.ok || !full.ok) throw new Error('plan');
    const ifaces = (c: Record<string, UciConfig>) => Object.values(c.wireless!).filter((s) => s['.type'] === 'wifi-iface' && s.ssid === 'Home Guests');
    expect(ifaces(applied(basic.ops)).every((s) => s.bss_transition === undefined)).toBe(true);
    expect(ifaces(applied(full.ops)).some((s) => s.bss_transition === '1')).toBe(true);
  });

  it('keeps WiFi names within 32 bytes, whole characters, and different from each other', () => {
    expect(groupSsid('Familie Müller-Lüdenscheidt', 'Smart Home')).toBe('Familie Müller-Lüde Smart Home');
    expect(new TextEncoder().encode(groupSsid('Familie Müller-Lüdenscheidt', 'Smart Home')).length).toBeLessThanOrEqual(32);
    expect(groupSsid('A'.repeat(32), 'Guests')).toBe(`${'A'.repeat(25)} Guests`);
    // A name that is already a WiFi here is refused.
    expect(planHome(input({ ssids: ['Home Guests'] }))).toMatchObject({ ok: false, error: expect.stringMatching(/A WiFi called "Home Guests" is already there/) });
  });

  it('never moves a port to a network that is no VLAN of this switch', () => {
    const network = f.uci.network();
    network.iot = { '.name': 'iot', '.type': 'interface', '.anonymous': false, '.index': 50, proto: 'static', device: 'wlan-only' } as never;
    const wiredTv = { ...tv, wireless: undefined, wired: { port: 'lan4', mesh: false, age: 1, alone: true } } as Client;
    const p = planHome(input({ network, create: [], existing: { smart: 'iot' }, clients: [wiredTv], assign: { [wiredTv.mac]: 'smart' } }));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves[0]).toMatchObject({ network: 'iot', ports: [], manual: [expect.objectContaining({ mac: wiredTv.mac })] });
  });

  it('approves what it moves to the main network', () => {
    const onIot = { ...laptop, network: 'iot', mac: 'aa:00:00:00:00:77' } as Client;
    const p = planHome(input({ clients: [onIot], assign: { [onIot.mac]: 'family' } }));
    if (!p.ok) throw new Error(p.error);
    expect(normalizeApproval(applied(p.ops).firewall!).macs.has(onIot.mac)).toBe(true);
  });

  it('gives the main network a way to a group network that was already there, once', () => {
    // The "vlan" recording: an IoT network in a zone of its own, which the LAN cannot reach.
    const v = wrxFixtures('vlan');
    const network = v.uci.network();
    const firewall = v.uci.firewall();
    const base = {
      network,
      firewall,
      dhcp: v.uci.dhcp(),
      wireless: v.uci.wireless(),
      sw: normalizeSwitch(network, firewall, v.deviceStatus(), v.board()),
      subnets: localSubnets(network, firewall, v.ifaceDump()),
      create: [] as never[],
      existing: { smart: 'iot' },
      clients: [tv],
      assign: { [tv.mac]: 'smart' as const },
      approval: false,
      counting: false,
      relay: false,
    };
    const p = planHome(input(base));
    if (!p.ok) throw new Error(p.error);
    expect(p.reached).toEqual(['smart']);
    expect(p.ops).toContainEqual(expect.objectContaining({ op: 'add', type: 'rule', name: 'netui_share_all_1', values: expect.objectContaining({ src: 'lan', dest: 'iot', target: 'ACCEPT' }) }));
    // With that share in place, a second run adds nothing.
    const r = new FakeRouter({ network: v.uci.network(), firewall: v.uci.firewall(), wireless: v.uci.wireless(), dhcp: v.uci.dhcp() });
    const after = stageOn(r, p.ops).firewall!;
    const again = planHome(input({ ...base, firewall: after }));
    if (!again.ok) throw new Error(again.error);
    expect(again.reached).toEqual([]);
    expect(again.ops).toEqual([]);
    // The devices to move are still told.
    expect(again.moves[0]).toMatchObject({ network: 'iot', wifi: [expect.objectContaining({ mac: tv.mac })] });
  });

  it('tells apart a device that is away from one netui cannot move', () => {
    const gone = { ...cam, wireless: undefined, wired: undefined } as Client;
    const p = planHome(input({ clients: [gone], assign: { [gone.mac]: 'cameras' } }));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves[0]).toMatchObject({ network: 'cameras', away: [expect.objectContaining({ mac: gone.mac })], manual: [] });
  });

  it('leaves out what was not asked for', () => {
    const p = planHome(input({ create: ['work'], keys: { work: 'work-pass-1' }, approval: false, counting: false, relay: false, assign: {} }));
    if (!p.ok) throw new Error(p.error);
    const c = applied(p.ops);
    expect(c.network!.work).toBeDefined();
    expect(sharesOf(c.firewall!, [])).toEqual([]);
    expect(c.firewall!.netui_approval).toBeUndefined();
    expect(c.firewall!.netui_watch).toBeUndefined();
  });

  it('passes the Access Map checks for every network it makes', () => {
    const p = planHome(input({ approval: false, counting: false }));
    if (!p.ok) throw new Error(p.error);
    const c = applied(p.ops);
    const subnets = [
      ...input().subnets,
      ...p.networks.map((n) => ({ network: n.network, address: n.address!.replace(/1$/, '0'), prefix: 24, gateway: n.address! })),
    ];
    const ctx: AccessContext = { fw: c.firewall!, network: c.network!, wireless: c.wireless!, dhcp: c.dhcp!, subnets, clients: [] };
    for (const [network, purpose] of Object.entries(p.purposes)) {
      if (network === 'lan') continue;
      const gaps = isolationChecks(network, purpose, ctx, { purposes: p.purposes }).filter((x) => x.status === 'warn');
      expect(gaps.map((g) => `${network}: ${g.title}`)).toEqual([]);
    }
  });

  it('moves a lone wired device with its port when every group is already there', () => {
    const v = wrxFixtures('vlan');
    const network = v.uci.network();
    const firewall = v.uci.firewall();
    const sw = normalizeSwitch(network, firewall, v.deviceStatus(), v.board());
    const wiredTv = { ...tv, wireless: undefined, wired: { port: 'lan3', mesh: false, age: 1, alone: true } } as Client;
    const base = { network, firewall, dhcp: v.uci.dhcp(), wireless: v.uci.wireless(), sw, subnets: localSubnets(network, firewall, v.ifaceDump()), create: [] as never[], existing: { smart: 'iot' }, clients: [wiredTv], assign: { [wiredTv.mac]: 'smart' as const }, approval: false, counting: false, relay: false };
    const p = planHome(input(base));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves[0]).toMatchObject({ ports: [{ port: 'lan3' }] });
    const after = stageOn(new FakeRouter({ network: v.uci.network(), firewall: v.uci.firewall(), wireless: v.uci.wireless(), dhcp: v.uci.dhcp() }), p.ops);
    const now = normalizeSwitch(after.network!, after.firewall!, v.deviceStatus(), v.board());
    expect(now.ports.find((x) => x.name === 'lan3')!.profile.native).toBe(vlanOf(now, 'iot')!.vid);
    expect(now.ports.find((x) => x.name === 'lan2')!.profile.native).toBe(vlanOf(now, 'lan')!.vid);
    // A switch with no room left matters only for new networks.
    expect(planHome(input({ ...base, sw: { ...sw, chip: { edit: { full: true, ops: () => [] } } } as never })).ok).toBe(true);
  });

  it('says what a move breaks, and keeps the link so it can be fixed in one step', () => {
    const firewall = f.uci.firewall();
    firewall.pf = { '.name': 'pf', '.type': 'redirect', '.anonymous': true, '.index': 80, name: 'Media', src: 'wan', src_dport: '32400', dest: 'lan', dest_ip: '192.168.1.50', target: 'DNAT' } as never;
    const p = planHome(input({ firewall, clients: [tv] }));
    if (!p.ok) throw new Error(p.error);
    expect(p.moves[0]!.breaks).toEqual([{ client: tv, uses: ['Port forward: Media'] }]);
    // Not reserved before: the address it has is, so its settings still know the forward is its own.
    expect(p.ops).toContainEqual(expect.objectContaining({ op: 'add', config: 'dhcp', type: 'host', values: expect.objectContaining({ ip: '192.168.1.50' }) }));
    const none = planHome(input({ clients: [tv] }));
    if (!none.ok) throw new Error(none.error);
    expect(none.moves[0]!.breaks).toEqual([]);
  });
});
