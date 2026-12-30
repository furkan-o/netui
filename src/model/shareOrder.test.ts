import { describe, expect, it } from 'vitest';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { UciConfig } from '../api/types';
import type { UciOp } from '../api/uci';
import { dev, pathBetween, type AccessContext } from './access';
import type { Client } from './clients';
import { blockOps, normalizeBlockRules } from './firewall';
import { localSubnets } from './network';
import { movesShares, sharesAfterOps } from './shareOrder';
import { newTrafficRule, normalizeTrafficRules, trafficRuleOps } from './trafficRules';

// The firewall takes the first matching rule. The wizard shares "LAN can reach
// everything on IoT"; a block made afterwards has to come before it.
const f = wrxFixtures('vlan');
const subnets = localSubnets(f.uci.network(), f.uci.firewall(), f.ifaceDump());
const client = (mac: string, name: string, ip: string, network: string, x: Partial<Client> = {}) => ({ mac, name, ip, network, randomMac: false, ...x }) as Client;
const laptop = client('aa:00:00:00:00:01', 'laptop', '192.168.1.50', 'lan');
const tv = client('aa:00:00:00:00:02', 'tv', '192.168.10.50', 'iot', { reservation: { section: 'h', ip: '192.168.10.50' } });
const clients = [laptop, tv];
const share: UciOp = { op: 'add', config: 'firewall', type: 'rule', name: 'netui_share_all_1', values: { name: 'LAN can reach everything on IoT', src: 'lan', dest: 'iot', proto: 'all', target: 'ACCEPT' } };

const apply = (fw: UciConfig, ops: UciOp[]) => stageOn(new FakeRouter({ firewall: fw, dhcp: f.uci.dhcp() }), ops).firewall!;
const path = (fw: UciConfig) => pathBetween(dev(laptop.mac), dev(tv.mac), { fw, subnets, clients } as AccessContext);
const level = (fw: UciConfig) => path(fw).level;
const shared = () => apply(f.uci.firewall(), [share]);
const ctx = (fw: UciConfig) => ({ fw, subnets, clients, dhcp: f.uci.dhcp() });
const block = { ...newTrafficRule('lan'), name: 'No TV', dest: 'network' as const, destNetwork: 'iot' };

describe('blocks win over shares', () => {
  it('puts a new traffic rule that blocks ahead of the shares, which stay as they were', () => {
    const fw = shared();
    expect(level(fw)).toBe('all');
    const ops = trafficRuleOps(block, undefined, ctx(fw));
    expect(movesShares(ops)).toBe(true);
    const after = apply(fw, ops);
    expect(level(after)).toBe('none');
    const { '.index': _a, ...was } = fw.netui_share_all_1!;
    const { '.index': _b, ...is } = after.netui_share_all_1!;
    expect(is).toEqual(was);
  });

  it('does the same when a block is turned on or a rule becomes one, not when it is off or allows', () => {
    // The rule first added switched off: the share stays where it is, ahead of nothing.
    const fw = apply(shared(), trafficRuleOps({ ...block, enabled: false }, undefined, ctx(shared())));
    expect(level(fw)).toBe('all');
    const rule = normalizeTrafficRules(ctx(fw)).find((r) => r.name === 'No TV')!;
    expect(level(apply(fw, trafficRuleOps({ ...rule.draft!, enabled: true }, rule.section, ctx(fw))))).toBe('none');
    expect(movesShares(trafficRuleOps({ ...block, action: 'allow' }, undefined, ctx(shared())))).toBe(false);
  });

  it('blocks one device by its address: IPv4, and the form says so', () => {
    const fw = shared();
    const after = apply(fw, trafficRuleOps({ ...block, dest: 'devices', destMacs: [tv.mac] }, undefined, ctx(fw)));
    expect(path(after).label).toBe('Everything (IPv6)');
  });

  it('leaves shares alone that already come after the block', () => {
    const fw = apply(apply(f.uci.firewall(), trafficRuleOps(block, undefined, ctx(f.uci.firewall()))), [share]);
    const rule = normalizeTrafficRules(ctx(fw)).find((r) => r.name === 'No TV')!;
    expect(sharesAfterOps(fw, rule.section)).toEqual([]);
  });

  it('keeps a blocked device from using a share', () => {
    const fw = shared();
    const after = apply(fw, blockOps(laptop.mac, 'laptop', undefined, fw));
    expect(level(after)).toBe('none');
    // Blocked, unblocked by hand (disabled), shared, blocked again: the old rule is reused, and still wins.
    const rule = normalizeBlockRules(after).find((b) => b.macs.includes(laptop.mac))!;
    const off = apply(after, [{ op: 'set', config: 'firewall', section: rule.section, values: { enabled: '0' } }]);
    expect(level(off)).toBe('all');
    expect(level(apply(off, blockOps(laptop.mac, 'laptop', { ...rule, enabled: false }, off)))).toBe('none');
  });

  it('moves VPN skip ACCEPT rules (and kill/nov6 behind them) after a new block', () => {
    const fw = apply(f.uci.firewall(), [
      { op: 'add', config: 'firewall', type: 'rule', name: 'netui_vpnclient_pass', values: { name: 'skip', src: 'lan', dest: 'wan', proto: 'all', target: 'ACCEPT', dest_ip: ['203.0.113.1'] } },
      { op: 'add', config: 'firewall', type: 'rule', name: 'netui_vpnclient_kill', values: { name: 'kill', src: 'lan', dest: 'wan', proto: 'all', target: 'REJECT' } },
    ]);
    const after = apply(fw, blockOps(laptop.mac, 'laptop', undefined, fw));
    const names = Object.entries(after).sort((a, b) => (a[1]['.index'] ?? 0) - (b[1]['.index'] ?? 0)).map(([k]) => k);
    const blk = normalizeBlockRules(after).find((b) => b.macs.includes(laptop.mac))!.section;
    expect(names.indexOf(blk)).toBeLessThan(names.indexOf('netui_vpnclient_pass'));
    expect(names.indexOf('netui_vpnclient_pass')).toBeLessThan(names.indexOf('netui_vpnclient_kill'));
  });
});
