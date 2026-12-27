import { describe, expect, it } from 'vitest';
import type { UciConfig } from '../api/types';
import { FakeRouter, stageOn } from '../../test/fakeRouter';
import type { Client } from './clients';
import { approvalNetworkOps, approveOps, isWaiting, normalizeApproval, unapproveOps, waitingDevices } from './approval';

const client = (mac: string, network: string, extra: Partial<Client> = {}): Client => ({ mac, name: mac.slice(-2), network, randomMac: false, ...extra }) as Client;
const laptop = client('aa:00:00:00:00:01', 'lan');
const tv = client('aa:00:00:00:00:02', 'lan');
const guest = client('aa:00:00:00:00:03', 'guest');
const apply = (fw: UciConfig, ops: Parameters<typeof stageOn>[1]) => stageOn(new FakeRouter({ firewall: fw }), ops).firewall!;

describe('approval', () => {
  it('approves everything known on the network when switched on, the access points too', () => {
    const fw = apply({}, approvalNetworkOps({}, 'lan', true, [laptop, tv, guest], ['AA:00:00:00:00:AA']));
    const a = normalizeApproval(fw);
    expect(a.networks).toEqual(['lan']);
    expect([...a.macs].sort()).toEqual(['aa:00:00:00:00:01', 'aa:00:00:00:00:02', 'aa:00:00:00:00:aa']);
    // The firewall script runs from its include.
    expect(fw.netui_limits).toMatchObject({ '.type': 'include', path: '/usr/share/netui/limits.sh' });
    expect(waitingDevices([laptop, tv, guest], a)).toEqual([]);
  });

  it('makes a device new on that network wait, and approving it lets it in', () => {
    const fw = apply({}, approvalNetworkOps({}, 'lan', true, [laptop]));
    const phone = client('aa:00:00:00:00:09', 'lan');
    expect(isWaiting(phone, normalizeApproval(fw))).toBe(true);
    // Elsewhere nothing waits.
    expect(isWaiting(client('aa:00:00:00:00:08', 'guest'), normalizeApproval(fw))).toBe(false);
    // Blocked outright is not "waiting".
    expect(isWaiting({ ...phone, block: { enabled: true } } as Client, normalizeApproval(fw))).toBe(false);
    const after = apply(fw, approveOps(fw, [phone]));
    expect(isWaiting(phone, normalizeApproval(after))).toBe(false);
    const back = apply(after, unapproveOps(after, phone));
    expect(isWaiting(phone, normalizeApproval(back))).toBe(true);
  });

  it('goes by the MAC the router hears: a repeater stands for the devices behind it', () => {
    const fw = apply({}, approvalNetworkOps({}, 'lan', true, []));
    const behind = client('aa:00:00:00:00:21', 'lan', { linkMac: 'aa:00:00:00:00:20' });
    const after = apply(fw, approveOps(fw, [behind]));
    expect(normalizeApproval(after).macs.has('aa:00:00:00:00:20')).toBe(true);
  });

  it('removes the section with the last network', () => {
    const on = apply({}, approvalNetworkOps({}, 'lan', true, [laptop]));
    const off = apply(on, approvalNetworkOps(on, 'lan', false, [laptop]));
    expect(off.netui_approval).toBeUndefined();
    expect(normalizeApproval(off).networks).toEqual([]);
  });
});
