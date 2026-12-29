import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import type { Client } from './clients';
import { addressHold, addressUsers, followAddressOps, keepAddressOps } from './addressUse';
import type { Subnet } from './network';

const sec = (name: string, type: string, values: Record<string, unknown>) =>
  ({ '.name': name, '.type': type, '.anonymous': false, '.index': 0, ...values }) as never;

const firewall: UciConfig = {
  pf: sec('pf', 'redirect', { name: 'Plex', dest_ip: '192.168.1.50', target: 'DNAT' }),
  dmz: sec('dmz', 'redirect', { name: 'netui: DMZ', dest_ip: '192.168.1.50' }),
  netui_share_cast_1: sec('netui_share_cast_1', 'rule', { name: 'LAN can cast and stream to tv', dest_ip: ['192.168.1.50'] }),
  r1: sec('r1', 'rule', { name: 'netui: rule No games', src_ip: ['192.168.1.50/32', '192.168.1.9'], dest: 'wan' }),
  vpn: sec('netui_vpnclient_pass_dev', 'rule', { name: 'netui: VPN pass', src_ip: ['192.168.1.50'] }),
  other: sec('other', 'rule', { name: 'Elsewhere', dest_ip: ['192.168.1.5'] }),
  subnet: sec('subnet', 'rule', { name: 'Whole', dest_ip: ['192.168.1.0/24'] }),
};
const network: UciConfig = { d1: sec('netui_vpnclient_dev1', 'rule', { src: '192.168.1.50/32', lookup: '51' }) };
const mwan3: UciConfig = { m: sec('m', 'rule', { src_ip: '192.168.1.50', use_policy: 'wanb_only' }) };

describe('rules that name an address', () => {
  it('finds every kind, by its own name', () => {
    expect(addressUsers('192.168.1.50', { firewall, network, mwan3 }).map((u) => u.label)).toEqual([
      'Share: LAN can cast and stream to tv',
      'Traffic rule: No games',
      'VPN Service',
      'Port forward: Plex',
      'DMZ',
      'VPN service: chosen devices',
      'Internet choice for one device',
    ]);
    expect(addressUsers('192.168.1.5', { firewall })).toEqual([{ config: 'firewall', section: 'other', label: 'Traffic rule: Elsewhere' }]);
    // With the devices known, a share is said with today's names.
    const subnets: Subnet[] = [{ network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' }];
    const tv = { mac: 'aa:00:00:00:00:01', ip: '192.168.1.50', name: 'big-tv', network: 'lan' } as Client;
    const zoned = { ...firewall, z: sec('z', 'zone', { name: 'lan', network: ['lan'] }), netui_share_cast_1: sec('netui_share_cast_1', 'rule', { name: 'LAN can cast and stream to tv', src: 'lan', dest: 'lan', dest_ip: ['192.168.1.50'] }) };
    expect(addressUsers('192.168.1.50', { firewall: zoned, clients: [tv], subnets })[0]!.label).toBe('Share: LAN can cast and stream to big-tv');
    // A side it cannot name keeps the stored sentence.
    expect(addressUsers('192.168.1.50', { firewall, clients: [tv], subnets })[0]!.label).toBe('Share: LAN can cast and stream to tv');
    expect(addressUsers('', { firewall })).toEqual([]);
  });

  it('moves them all, keeping each option as it was written', () => {
    const ops = followAddressOps('192.168.1.50', '192.168.1.60', { firewall, network, mwan3 });
    expect(ops).toEqual([
      { op: 'set', config: 'firewall', section: 'netui_share_cast_1', values: { dest_ip: ['192.168.1.60'] } },
      { op: 'set', config: 'firewall', section: 'r1', values: { src_ip: ['192.168.1.60/32', '192.168.1.9'] } },
      { op: 'set', config: 'firewall', section: 'netui_vpnclient_pass_dev', values: { src_ip: ['192.168.1.60'] } },
      { op: 'set', config: 'firewall', section: 'pf', values: { dest_ip: '192.168.1.60' } },
      { op: 'set', config: 'firewall', section: 'dmz', values: { dest_ip: '192.168.1.60' } },
      { op: 'set', config: 'network', section: 'netui_vpnclient_dev1', values: { src: '192.168.1.60/32' } },
      { op: 'set', config: 'mwan3', section: 'm', values: { src_ip: '192.168.1.60' } },
    ]);
    expect(followAddressOps('192.168.1.50', '192.168.1.50', { firewall })).toEqual([]);
    expect(followAddressOps('192.168.1.50', '', { firewall })).toEqual([]);
  });
});

describe('whether an address is fixed to a device', () => {
  const subnets: Subnet[] = [{ network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' }];
  const dhcp: UciConfig = { h: sec('h', 'host', { mac: ['AA:00:00:00:00:01'], ip: '192.168.1.50', name: 'tv' }) };
  const tv = { mac: 'aa:00:00:00:00:01', ip: '192.168.1.50', name: 'tv', reservation: { section: 'h', ip: '192.168.1.50', name: 'tv' } } as Client;
  const laptop = { mac: 'aa:00:00:00:00:02', ip: '192.168.1.120', name: 'laptop' } as Client;
  const ctx = { clients: [tv, laptop], dhcp, subnets };

  it('tells reserved, only leased and nobody’s apart', () => {
    expect(addressHold('192.168.1.50', ctx)).toMatchObject({ state: 'fixed', client: tv });
    expect(addressHold('192.168.1.120/32', ctx)).toEqual({ state: 'loose', client: laptop });
    expect(addressHold('192.168.1.77', ctx)).toEqual({ state: 'none' });
  });

  it('says nothing about subnets and addresses outside the local networks', () => {
    expect(addressHold('192.168.1.0/24', ctx)).toBeUndefined();
    expect(addressHold('203.0.113.5', ctx)).toBeUndefined();
  });

  it('reserves the address a device has now', () => {
    expect(keepAddressOps(laptop, dhcp)).toEqual([
      { op: 'add', config: 'dhcp', type: 'host', values: { mac: ['AA:00:00:00:00:02'], ip: '192.168.1.120' } },
    ]);
  });

  it('says nothing about the router’s own address', () => {
    expect(addressHold('192.168.1.1', ctx)).toBeUndefined();
  });
});

describe('what else names an address', () => {
  const dhcp: UciConfig = {
    d: sec('d', 'domain', { name: 'nas.lan', ip: '192.168.1.50' }),
    m: sec('m', 'dnsmasq', { address: ['/home.lan/192.168.1.50', '/other.lan/192.168.1.5'] }),
  };
  const upnpd: UciConfig = { netui_upnp_1: sec('netui_upnp_1', 'perm_rule', { action: 'allow', int_addr: '192.168.1.50/32' }) };

  it('moves DNS names, wildcards included, and the UPnP permission', () => {
    expect(addressUsers('192.168.1.50', { dhcp, upnpd }).map((u) => u.label)).toEqual(['DNS name: nas.lan', 'DNS name: *.home.lan', 'May open ports (UPnP)']);
    expect(followAddressOps('192.168.1.50', '192.168.1.60', { dhcp, upnpd })).toEqual([
      { op: 'set', config: 'dhcp', section: 'd', values: { ip: '192.168.1.60' } },
      { op: 'set', config: 'dhcp', section: 'm', values: { address: ['/home.lan/192.168.1.60', '/other.lan/192.168.1.5'] } },
      { op: 'set', config: 'upnpd', section: 'netui_upnp_1', values: { int_addr: '192.168.1.60/32' } },
    ]);
  });

  it('takes the firewall zone along to another network', () => {
    const subnets: Subnet[] = [
      { network: 'lan', address: '192.168.1.0', prefix: 24, gateway: '192.168.1.1' },
      { network: 'iot', address: '192.168.10.0', prefix: 24, gateway: '192.168.10.1' },
    ];
    const fw: UciConfig = {
      zl: sec('zl', 'zone', { name: 'lan', network: ['lan'] }),
      zi: sec('zi', 'zone', { name: 'iot', network: ['iot'] }),
      pf: sec('pf', 'redirect', { name: 'Plex', src: 'wan', dest: 'lan', dest_ip: '192.168.1.50', target: 'DNAT' }),
      any: sec('any', 'rule', { name: 'netui: rule To TV', src: 'lan', dest: '*', dest_ip: ['192.168.1.50'] }),
      two: sec('two', 'rule', { name: 'Two', src: 'wan', dest: 'lan', dest_ip: ['192.168.1.50', '192.168.1.51'] }),
    };
    const values = (ip: string) => Object.fromEntries(followAddressOps('192.168.1.50', ip, { firewall: fw, subnets }).map((o) => (o.op === 'set' ? [o.section, o.values] : [])));
    expect(values('192.168.10.50')).toEqual({
      pf: { dest_ip: '192.168.10.50', dest: 'iot' },
      any: { dest_ip: ['192.168.10.50'] },
      // The other address is still on the LAN: its zone stays.
      two: { dest_ip: ['192.168.10.50', '192.168.1.51'] },
    });
    expect(values('192.168.1.60').pf).toEqual({ dest_ip: '192.168.1.60' });
  });
});
