import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/preact';
import type { DhcpLeases, UciConfig } from '../../api/types';
import { fixtures } from '../../../test/fixtures';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

beforeEach(() => {
  resetRouter();
  localStorage.removeItem('netui.splitDismissed');
  router.overrides.push((c) => {
    if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
    const l: DhcpLeases = fixtures.leases();
    l.dhcp_leases.push({ hostname: 'living-room-tv', ipaddr: '10.231.1.80', macaddr: 'AA:00:00:00:00:80', expires: 4000 } as never);
    l.dhcp_leases.push({ hostname: 'doorbell-camera', ipaddr: '10.231.1.81', macaddr: 'AA:00:00:00:00:81', expires: 4000 } as never);
    return l;
  });
});

describe('the nudge to split the network', () => {
  it('goes for good when waved off', async () => {
    const { unmount } = renderApp('#/');
    await screen.findByRole('link', { name: 'Split It Up' });
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(screen.queryByRole('link', { name: 'Split It Up' })).toBeNull();
    unmount();
    renderApp('#/');
    await screen.findByText('Top Clients');
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole('link', { name: 'Split It Up' })).toBeNull();
  });

  it('is not shown where the router cannot add networks', async () => {
    // An older switch chip netui does not know: its VLANs are read-only here.
    const network = router.configs.network as UciConfig;
    network.sw = { '.name': 'sw', '.type': 'switch', '.anonymous': true, '.index': 90, name: 'switch0', reset: '1', enable_vlan: '1' } as never;
    renderApp('#/');
    await screen.findByText('Top Clients');
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.queryByRole('link', { name: 'Split It Up' })).toBeNull();
  });
});
