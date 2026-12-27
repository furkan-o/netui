import { describe, expect, it } from 'vitest';
import { wrxFixtures } from '../../test/fixtures';
import { FakeRouter } from '../../test/fakeRouter';
import type { UciGet } from '../api/types';
import plain from '../../test/fixtures/ubus/dl-wrx36/plain/uci.get.upnpd.json';
import { upnpPermissionOps, upnpPermissions } from './upnpPerm';
import type { UciOp } from '../api/uci';

void wrxFixtures;
const cfg = () => structuredClone((plain as UciGet).values);

function applied(ops: UciOp[]) {
  const r = new FakeRouter({ upnpd: cfg() });
  for (const o of ops) {
    if (o.op === 'add') r.handle('uci', 'add', { config: o.config, type: o.type, name: o.name, values: o.values });
    else if (o.op === 'delete') r.handle('uci', 'delete', { config: o.config, section: o.section });
  }
  return r.current('upnpd')!;
}

describe('UPnP permissions', () => {
  it('reads the stock rules as everyone', () => {
    expect(upnpPermissions(cfg())).toEqual({ mode: 'everyone', devices: [] });
  });

  it('lets only chosen devices open ports, with the deny-all last', () => {
    const c = applied(upnpPermissionOps(cfg(), 'chosen', [{ ip: '192.168.1.20', name: 'game-console' }]));
    const rules = Object.values(c).filter((s) => s['.type'] === 'perm_rule').sort((a, b) => a['.index'] - b['.index']);
    expect(rules.map((r) => [r.action, r.int_addr])).toEqual([
      ['allow', '192.168.1.20/32'],
      ['deny', '0.0.0.0/0'],
    ]);
    expect(upnpPermissions(c)).toEqual({ mode: 'chosen', devices: [{ section: 'netui_upnp_1', ip: '192.168.1.20', name: 'game-console' }] });
  });

  it('reads "chosen" with nobody chosen as that, not as everyone', () => {
    const c = applied(upnpPermissionOps(cfg(), 'chosen', []));
    expect(upnpPermissions(c)).toEqual({ mode: 'chosen', devices: [] });
  });

  it('goes back to everyone', () => {
    const chosen = applied(upnpPermissionOps(cfg(), 'chosen', [{ ip: '192.168.1.20', name: 'game-console' }]));
    const back = applied([...upnpPermissionOps(cfg(), 'chosen', [{ ip: '192.168.1.20', name: 'x' }]), ...upnpPermissionOps(chosen, 'everyone', [])]);
    expect(upnpPermissions(back).mode).toBe('everyone');
  });

  it('calls rules written by hand custom', () => {
    const c = cfg();
    (c.cfg02ed70 as Record<string, unknown>).int_addr = '192.168.1.0/28';
    expect(upnpPermissions(c).mode).toBe('custom');
  });
});
