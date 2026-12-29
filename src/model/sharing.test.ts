import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Client } from './clients';
import type { Subnet } from './network';
import { pathBetween, dev as placeDev, type AccessContext } from './access';
import { discoveryFor, discoveryOf, discoveryOps, partyLabel, planShare, removeShareOps, renameShareOps, shareSentenceOf, sharesOf, syncDiscoveryOps, type Party, type ShareContext } from './sharing';

// DL-WRX36 "vlan" recording: lan (192.168.1.0/24, zone lan, forward ACCEPT,
// lan -> wan) and iot (192.168.10.0/24, its own zone, input/forward REJECT,
// iot -> wan only).
const subnets: Subnet[] = [
  { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
  { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
];

const client = (mac: string, name: string, ip: string, network: string, extra: Partial<Client> = {}): Client => ({
  mac,
  name,
  ip,
  network,
  randomMac: false,
  ...extra,
});

const laptop = client('aa:00:00:00:00:01', 'laptop', '192.168.1.50', 'lan');
const tv = client('aa:00:00:00:00:02', 'living-room-tv', '192.168.1.110', 'lan');
const speaker = client('aa:00:00:00:00:03', 'kitchen-speaker', '192.168.10.104', 'iot', {
  reservation: { section: 'cfg_spk', ip: '192.168.10.104' },
});
const plug = client('aa:00:00:00:00:04', 'smart-plug', '192.168.10.103', 'iot');
const phone = client('7a:00:00:00:00:05', 'phone', '192.168.10.120', 'iot', { randomMac: true });
const clients = [laptop, tv, speaker, plug, phone];

function ctx(fw: UciConfig = wrxFixtures('vlan').uci.firewall(), dhcp = wrxFixtures('vlan').uci.dhcp()): ShareContext {
  return { fw, dhcp, subnets, clients };
}

const dev = (c: Client): Party => ({ kind: 'device', mac: c.mac });
const net = (network: string): Party => ({ kind: 'network', network });

/** Apply a plan's ops to a fake router holding the vlan recording. */
function applied(ops: Parameters<typeof stageOn>[1]) {
  const r = new FakeRouter({ firewall: wrxFixtures('vlan').uci.firewall(), dhcp: wrxFixtures('vlan').uci.dhcp() });
  return stageOn(r, ops);
}

// What a share opens, as the Access Map (model/access.ts) sees it.
describe('shares on the Access Map', () => {
  const access = (fw: UciConfig): AccessContext => ({ fw, subnets, clients });
  const place = (c: Client) => placeDev(c.mac);

  it('names what a share opens and leaves the rest blocked', () => {
    expect(pathBetween(place(plug), place(tv), access(wrxFixtures('vlan').uci.firewall())).level).toBe('none');
    const plan = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx());
    if (!plan.ok) throw new Error(plan.error);
    const fw = applied(plan.ops).firewall!;
    const p = pathBetween(place(plug), place(tv), access(fw));
    expect(p.level).toBe('some');
    expect(p.why).toContainEqual(expect.objectContaining({ section: 'netui_share_print_1', tab: 'sharing', text: expect.stringMatching(/^Shared for printing and scanning/) }));
    expect(pathBetween(place(plug), place(laptop), access(fw)).level).toBe('none');
  });

  it('shows a share of casting as every port of the device, over IPv4', () => {
    const plan = planShare({ verb: 'cast', src: dev(speaker), dest: dev(tv) }, ctx());
    if (!plan.ok) throw new Error(plan.error);
    const fw = applied(plan.ops).firewall!;
    const p = pathBetween(place(speaker), place(tv), access(fw));
    expect(p.level).toBe('some');
    expect(p.label).toBe('Everything (IPv4)');
    expect(p.why[0]?.text).toMatch(/^Shared for casting and streaming/);
    // Another device on the same network is not covered by a per-device share.
    expect(pathBetween(place(plug), place(tv), access(fw)).level).toBe('none');
  });
});

describe('discovery relay', () => {
  it('relays the services of each verb between the networks of the shares', () => {
    const plan = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx(), true);
    if (!plan.ok) throw new Error(plan.error);
    const fw = applied(plan.ops).firewall!;
    expect(discoveryOf(fw)).toEqual({ networks: ['iot', 'lan'], services: expect.arrayContaining(['_ipp._tcp', '_ipps._tcp']) });
    expect(discoveryOf(fw).services).not.toContain('_googlecast._tcp');
    // The isolated zone refuses input: a rule lets its devices reach the relay; the LAN accepts already.
    expect(fw.netui_mdns_iot).toMatchObject({ '.type': 'rule', src: 'iot', proto: 'udp', dest_port: '5353', target: 'ACCEPT' });
    expect(fw.netui_mdns_lan).toBeUndefined();
    // The firewall script that writes the relay's config runs from the include.
    expect(fw.netui_limits).toMatchObject({ '.type': 'include', type: 'script', path: '/usr/share/netui/limits.sh' });
    expect(plan.notes.join(' ')).toMatch(/discovery relay passes the names of such devices/);
  });

  it('adds services with a second share and removes everything with the last', () => {
    const a = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx(), true);
    if (!a.ok) throw new Error(a.error);
    const once = applied(a.ops).firewall!;
    const b = planShare({ verb: 'cast', src: dev(speaker), dest: dev(tv) }, ctx(once), true);
    if (!b.ok) throw new Error(b.error);
    const twice = applied([...a.ops, ...b.ops]).firewall!;
    expect(discoveryOf(twice).services).toEqual(expect.arrayContaining(['_ipp._tcp', '_googlecast._tcp']));

    const [first, second] = sharesOf(twice, subnets);
    const less = applied([...a.ops, ...b.ops, ...removeShareOps(first!, ctx(twice), true)]).firewall!;
    expect(discoveryOf(less).services).not.toContain('_ipp._tcp');
    expect(discoveryOf(less).services).toContain('_googlecast._tcp');
    const none = applied([...a.ops, ...b.ops, ...removeShareOps(first!, ctx(twice), true), ...removeShareOps(second!, ctx(less), true)]).firewall!;
    expect(none.netui_discovery).toBeUndefined();
    expect(none.netui_mdns_iot).toBeUndefined();
    expect(none.netui_limits).toBeDefined();
  });

  it('keeps a share of a device that is away on its zone\'s network', () => {
    const p = planShare({ verb: 'cast', src: dev(speaker), dest: dev(tv) }, ctx(), true);
    if (!p.ok) throw new Error(p.error);
    const fw = applied(p.ops).firewall!;
    const away = { ...ctx(fw), clients: clients.filter((c) => c !== speaker) };
    expect(syncDiscoveryOps(away)).toEqual([]);
  });

  it('says devices may not find each other without the relay, and leaves it alone', () => {
    const p = planShare({ verb: 'cast', src: net('iot'), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.notes.join(' ')).toMatch(/install the discovery relay/);
    expect(p.ops.some((o) => 'section' in o ? o.section === 'netui_discovery' : o.name === 'netui_discovery')).toBe(false);
  });

  it('turns off for shares within one network or of disabled rules', () => {
    expect(discoveryFor([], ctx())).toEqual({ networks: [], services: [] });
    expect(discoveryOps(wrxFixtures('vlan').uci.firewall(), { networks: ['lan'], services: ['_ipp._tcp'] })).toEqual([]);
  });
});

describe('planShare', () => {
  it('adds one named rule from a network to a device, with ports for the verb', () => {
    const plan = planShare({ verb: 'print', src: net('iot'), dest: dev(speaker) }, ctx());
    expect(plan).toMatchObject({ ok: false, error: expect.stringMatching(/same network/) });

    const p = planShare({ verb: 'print', src: net('iot'), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.sentence).toBe('IoT can print and scan on living-room-tv');
    expect(p.ops[0]).toEqual({
      op: 'add',
      config: 'firewall',
      type: 'rule',
      name: 'netui_share_print_1',
      values: {
        name: 'IoT can print and scan on living-room-tv',
        src: 'iot',
        dest: 'lan',
        dest_ip: ['192.168.1.110'],
        proto: 'tcp',
        dest_port: ['80', '443', '515', '631', '9100'],
        target: 'ACCEPT',
      },
    });
  });

  it('gives the target a fixed address when it has none', () => {
    const p = planShare({ verb: 'cast', src: net('iot'), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[1]).toEqual({
      op: 'add',
      config: 'dhcp',
      type: 'host',
      values: { mac: ['AA:00:00:00:00:02'], ip: '192.168.1.110' },
    });
    expect(p.notes.join(' ')).toMatch(/keeps the address 192.168.1.110/);
    expect(p.notes.join(' ')).toMatch(/may not find it by themselves/);
    // Casting has no port list and leaves the protocol at fw4's tcp+udp.
    expect(p.ops[0]).toMatchObject({ values: expect.not.objectContaining({ proto: expect.anything() }) });
  });

  it('matches a source device by MAC and warns about private addresses', () => {
    const p = planShare({ verb: 'cast', src: dev(phone), dest: dev(tv) }, ctx());
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[0]).toMatchObject({ values: { src: 'iot', src_mac: ['7A:00:00:00:00:05'] } });
    expect(p.notes[0]).toMatch(/private WiFi address \(a random hardware address\) that can change/);
  });

  it('numbers shares and reads them back', () => {
    const a = planShare({ verb: 'cast', src: net('iot'), dest: dev(tv) }, ctx());
    if (!a.ok) throw new Error(a.error);
    const once = applied(a.ops);
    const b = planShare({ verb: 'cast', src: dev(speaker), dest: net('lan') }, ctx(once.firewall));
    if (!b.ok) throw new Error(b.error);
    expect(b.ops[0]).toMatchObject({ name: 'netui_share_cast_2' });

    const twice = applied([...a.ops, ...b.ops]);
    expect(sharesOf(twice.firewall!, subnets)).toEqual([
      expect.objectContaining({ section: 'netui_share_cast_1', verb: 'cast', src: net('iot'), dest: { kind: 'device', ip: '192.168.1.110' } }),
      expect.objectContaining({ section: 'netui_share_cast_2', verb: 'cast', src: dev(speaker), dest: net('lan') }),
    ]);
  });

  it('names the subnet when the zone holds more than one network', () => {
    const fw = wrxFixtures('vlan').uci.firewall();
    for (const s of Object.values(fw)) {
      if (s['.type'] === 'zone' && s.name === 'lan') s.network = ['lan', 'guest'];
    }
    const withGuest = [...subnets, { network: 'guest', address: '192.168.20.0', prefix: 24, gateway: '192.168.20.1' }];
    const p = planShare({ verb: 'all', src: net('iot'), dest: net('lan') }, { ...ctx(fw), subnets: withGuest });
    if (!p.ok) throw new Error(p.error);
    expect(p.ops[0]).toMatchObject({ values: { dest: 'lan', dest_ip: ['192.168.1.0/24'], proto: 'all' } });
    expect(sharesOf(applied(p.ops).firewall!, withGuest)).toEqual([
      expect.objectContaining({ verb: 'all', src: net('iot'), dest: net('lan') }),
    ]);
  });

  it('refuses the internet and unknown devices', () => {
    expect(planShare({ verb: 'all', src: net('wan'), dest: dev(tv) }, ctx())).toMatchObject({ ok: false });
    expect(planShare({ verb: 'all', src: { kind: 'device', mac: 'aa:bb:cc:dd:ee:ff' }, dest: dev(tv) }, ctx())).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not connected/),
    });
  });
});

describe('names in shares', () => {
  const rule = (section: string, values: Record<string, unknown>) =>
    ({ '.name': section, '.type': 'rule', '.anonymous': false, '.index': 99, target: 'ACCEPT', ...values }) as never;
  const fw = () => ({
    ...wrxFixtures('vlan').uci.firewall(),
    netui_share_files_1: rule('netui_share_files_1', { name: 'laptop can open shared folders on kitchen-speaker', src: 'lan', src_mac: ['AA:00:00:00:00:01'], dest: 'iot', dest_ip: ['192.168.10.104'] }),
    netui_share_cast_1: rule('netui_share_cast_1', { name: 'IoT can cast and stream to living-room-tv', src: 'iot', dest: 'lan', dest_ip: ['192.168.1.110'] }),
  });

  it('describes a share with the names devices have now', () => {
    const renamed = { ...ctx(fw()), clients: clients.map((c) => (c === speaker ? { ...c, name: 'kitchen' } : c)) };
    expect(shareSentenceOf('netui_share_files_1', renamed)).toBe('laptop can open shared folders on kitchen');
    expect(shareSentenceOf('netui_mdns_iot', renamed)).toBeUndefined();
  });

  it('renames the shares that name a device, by its address or its MAC', () => {
    expect(renameShareOps(speaker, 'kitchen', ctx(fw()))).toEqual([
      { op: 'set', config: 'firewall', section: 'netui_share_files_1', values: { name: 'laptop can open shared folders on kitchen' } },
    ]);
    expect(renameShareOps(laptop, 'alex-laptop', ctx(fw()))).toEqual([
      { op: 'set', config: 'firewall', section: 'netui_share_files_1', values: { name: 'alex-laptop can open shared folders on kitchen-speaker' } },
    ]);
    expect(renameShareOps(speaker, 'kitchen-speaker', ctx(fw()))).toEqual([]);
    expect(renameShareOps(speaker, '', ctx(fw()))).toEqual([]);
  });

  it('finds a device behind a repeater by the MAC the router hears', () => {
    const behind = client('aa:00:00:00:00:09', 'tablet', '192.168.1.60', 'lan', { linkMac: 'bb:00:00:00:00:09' });
    expect(partyLabel({ kind: 'device', mac: 'bb:00:00:00:00:09' }, { ...ctx(), clients: [...clients, behind] })).toBe('tablet');
  });
});
