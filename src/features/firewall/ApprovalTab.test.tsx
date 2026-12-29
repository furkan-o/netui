import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import type { DhcpLeases } from '../../api/types';
import { fixtures } from '../../../test/fixtures';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import { recorded, seedDevices } from '../../../test/fakeReads/devices';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording (lan 10.231.1.0/24) plus a phone nobody approved.
const PHONE = 'aa:00:00:00:00:99';

beforeEach(() => {
  resetRouter();
});

function newPhone() {
  router.overrides.push((c) => {
    if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
    const l: DhcpLeases = fixtures.leases();
    l.dhcp_leases.push({ hostname: 'new-phone', ipaddr: '10.231.1.77', macaddr: PHONE.toUpperCase(), expires: 4000 } as never);
    return l;
  });
}

describe('New devices', () => {
  it('switches waiting on for the LAN, approving everything connected', async () => {
    renderApp('#/settings/security/approval');
    const card = (await screen.findByRole('heading', { name: 'New Devices Wait for Approval' })).closest('section')!;
    fireEvent.click(await within(card).findByRole('switch', { name: 'LAN' }));
    await applyReviewed();
    const s = router.configs.firewall!.netui_approval as unknown as { network: string[]; mac: string[] };
    expect(s.network).toEqual(['lan']);
    expect(s.mac.length).toBeGreaterThan(0);
    expect(router.configs.firewall!.netui_limits).toBeDefined();
  });

  it('lists a new device and approves it', async () => {
    router.configs.firewall!.netui_approval = { '.name': 'netui_approval', '.type': 'netui_approval', '.anonymous': false, '.index': 300, network: ['lan'], mac: ['02:4E:55:00:01:10'] } as never;
    newPhone();
    renderApp('#/settings/security/approval');
    const list = (await screen.findByRole('heading', { name: 'Waiting' })).closest('section')!;
    const row = (await within(list).findByText('new-phone')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Approve' }));
    await applyReviewed();
    const s = router.configs.firewall!.netui_approval as unknown as { mac: string[] };
    expect(s.mac).toContain(PHONE.toUpperCase());
  });

  it('warns on the client list and in the panel', async () => {
    router.configs.firewall!.netui_approval = { '.name': 'netui_approval', '.type': 'netui_approval', '.anonymous': false, '.index': 300, network: ['lan'], mac: ['02:4E:55:00:01:10'] } as never;
    newPhone();
    renderApp('#/clients');
    await waitFor(() => expect(screen.getAllByText(/waits for approval|wait for approval/).length).toBeGreaterThan(0));
    renderApp(`#/clients/${PHONE.replace(/:/g, '-')}`);
    expect((await screen.findAllByText('Waiting for approval')).length).toBeGreaterThan(0);
  });

  it('marks a waiting device as held on the Access Map', async () => {
    router.configs.firewall!.netui_approval = { '.name': 'netui_approval', '.type': 'netui_approval', '.anonymous': false, '.index': 300, network: ['lan'], mac: ['02:4E:55:00:01:10'] } as never;
    newPhone();
    renderApp(`#/settings/security/access/device:${PHONE}`);
    await waitFor(() => expect(document.body.textContent).toMatch(/waits for approval \(Firewall & Security > New Devices\)/));
  });

  it('never shows an adopted access point as waiting: the firewall lets it through', async () => {
    const ap = recorded.device;
    router.configs.firewall!.netui_approval = { '.name': 'netui_approval', '.type': 'netui_approval', '.anonymous': false, '.index': 300, network: ['lan'], mac: ['02:4E:55:00:01:10'] } as never;
    router.overrides.push((c) => {
      if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
      const l: DhcpLeases = fixtures.leases();
      l.dhcp_leases.push({ hostname: 'hall-ap', ipaddr: '10.231.1.78', macaddr: ap.mac.toUpperCase(), expires: 4000 } as never);
      l.dhcp_leases.push({ hostname: 'new-phone', ipaddr: '10.231.1.77', macaddr: PHONE.toUpperCase(), expires: 4000 } as never);
      return l;
    });
    seedDevices(router, { managed: [ap] });
    renderApp('#/settings/security/approval');
    const list = (await screen.findByRole('heading', { name: 'Waiting' })).closest('section')!;
    await within(list).findByText('new-phone');
    await waitFor(() => expect(within(list).queryByText('hall-ap')).toBeNull());
  });
});
