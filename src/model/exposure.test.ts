import { describe, expect, it } from 'vitest';
import { wrxFixtures } from '../../test/fixtures';
import type { AccessContext } from './access';
import { exposureReason, internetExposure } from './exposure';
import { localSubnets } from './network';

// The stock firewall lets IPsec in to the LAN (Allow-ISAKMP, Allow-IPSec-ESP).
const f = wrxFixtures('plain');
const sec = (name: string, type: string, x: Record<string, unknown>) => ({ '.name': name, '.type': type, '.anonymous': false, '.index': 90, ...x }) as never;
const clients = Array.from({ length: 25 }, (_, i) => ({ mac: `aa:00:00:00:00:${(i + 16).toString(16)}`, name: `d${i}`, ip: `192.168.1.${50 + i}`, network: 'lan', randomMac: false }));
const ctx = (extra: Record<string, unknown> = {}): AccessContext => {
  const fw = { ...f.uci.firewall(), ...extra } as AccessContext['fw'];
  return { fw, network: f.uci.network(), subnets: localSubnets(f.uci.network(), fw, f.ifaceDump()), clients: clients as never };
};

describe('open to the internet', () => {
  it('lists a network a rule opens once, not once per device', () => {
    expect(internetExposure(ctx()).map((i) => i.what)).toEqual(['Every device on LAN']);
  });

  it('adds the devices that are open further than their network', () => {
    const items = internetExposure(ctx({ pf: sec('pf', 'redirect', { name: 'Game', src: 'wan', src_dport: '3074', dest: 'lan', dest_ip: '192.168.1.52', dest_port: '3074', proto: 'udp', target: 'DNAT' }) }));
    expect(items.map((i) => i.title).sort()).toEqual(['LAN', 'd2']);
  });

  it('gives a reason that is part of the answer', () => {
    const items = internetExposure(ctx({ vpn: sec('vpn', 'rule', { name: 'VPN', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' }) }));
    const router = items.find((i) => i.place.kind === 'router')!;
    // (The stock Allow-DHCP-Renew comes first in the config; it lets in replies only.)
    expect(exposureReason(router.path)).toMatch(/Rule "VPN"/);
  });

  it('says a zone policy opens it when one does', () => {
    const lan = internetExposure(ctx({ fwd: sec('fwd', 'forwarding', { src: 'wan', dest: 'lan' }) })).find((i) => i.title === 'LAN')!;
    expect(lan.path).toMatchObject({ level: 'all', decided: 'policy', base: 'allow' });
  });
});
