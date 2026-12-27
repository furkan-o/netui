import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import type { DhcpLeases } from '../../api/types';
import { fixtures } from '../../../test/fixtures';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording plus a TV and a camera on the LAN.
beforeEach(() => {
  resetRouter({}, 'vlan');
  sessionStorage.clear();
  localStorage.removeItem('netui.networkPurposes');
  router.overrides.push((c) => {
    if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
    const l: DhcpLeases = fixtures.leases();
    l.dhcp_leases.push({ hostname: 'living-room-tv', ipaddr: '10.231.1.80', macaddr: 'AA:00:00:00:00:80', expires: 4000 } as never);
    l.dhcp_leases.push({ hostname: 'doorbell-camera', ipaddr: '10.231.1.81', macaddr: 'AA:00:00:00:00:81', expires: 4000 } as never);
    return l;
  });
});

describe('Split up my network', () => {
  it('walks from groups to a review and sets it up', async () => {
    renderApp('#/settings/networks/plan');
    const groups = (await screen.findByRole('heading', { name: 'Which Groups Do You Want?' })).closest('section')!;
    // A camera is known: the cameras group is suggested with the smart home and guests.
    await waitFor(() => expect(within(groups).getByRole('switch', { name: 'Cameras' })).toHaveProperty('checked', true));
    expect(within(groups).getByRole('switch', { name: 'Smart Home' })).toHaveProperty('checked', true);
    fireEvent.click(within(groups).getByRole('switch', { name: 'Guests' }));
    fireEvent.click(within(groups).getByRole('button', { name: 'Next' }));

    const devices = (await screen.findByRole('heading', { name: 'Where Does Each Device Go?' })).closest('section')!;
    expect((within(devices).getByRole('combobox', { name: 'Group for living-room-tv' }) as HTMLSelectElement).value).toBe('smart');
    expect((within(devices).getByRole('combobox', { name: 'Group for doorbell-camera' }) as HTMLSelectElement).value).toBe('cameras');
    fireEvent.click(within(devices).getByRole('button', { name: 'Next' }));

    const wifi = (await screen.findByRole('heading', { name: 'WiFi and Extras' })).closest('section')!;
    fireEvent.click(within(wifi).getByRole('button', { name: 'Next' }));

    const review = (await screen.findByRole('heading', { name: 'Review' })).closest('section')!;
    expect(review.textContent).toMatch(/Smart Home: a new network/);
    expect(review.textContent).toMatch(/Cameras: a new network/);
    expect(review.textContent).not.toMatch(/Guests: a new network/);
    expect(review.textContent).toMatch(/To Smarthome: living-room-tv/);
    fireEvent.click(within(review).getByRole('button', { name: 'Set It Up' }));
    await applyReviewed();

    expect(router.configs.network!.smarthome).toMatchObject({ '.type': 'interface', proto: 'static' });
    expect(router.configs.network!.cameras).toMatchObject({ '.type': 'interface' });
    expect(router.configs.network!.guest).toBeUndefined();
    expect(router.configs.firewall!.netui_watch).toBeDefined();
    // Then: how to move the devices, and the Access Map knows what each network is for.
    expect(await screen.findByText(/Now move the devices/)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('netui.networkPurposes')!)).toMatchObject({ smarthome: 'smart', cameras: 'local' });
  }, 20_000);
});
