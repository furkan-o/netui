import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { wireless } from '../../../test/wireless';
import { traffic } from '../../model/traffic';
import { recorded, seedDevices } from '../../../test/fakeReads/devices';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

beforeEach(() => {
  resetRouter({ wireless: wireless() });
  traffic.reset();
  // Both DL-WRX36 radios up (phy0 = 5 GHz, phy1 = 2.4 GHz).
  router.overrides.push((c) => (c.object === 'iwinfo' && c.method === 'devices' ? { devices: ['phy0-ap0', 'phy1-ap0'] } : undefined));
});

const scans = () => router.calls.filter((c) => c.object === 'iwinfo' && c.method === 'scan');

describe('Insights: WiFi environment', () => {
  it('scans each radio only when asked and lists the neighbors', async () => {
    renderApp('#/insights');
    const scan = await screen.findByRole('button', { name: 'Scan' });
    expect(await screen.findByText('Not scanned yet.', { exact: false })).toBeTruthy();
    // Utilization from the survey shows without a scan.
    expect(await screen.findByText('7%')).toBeTruthy();
    expect(scans()).toEqual([]);

    fireEvent.click(scan);
    await vi.waitFor(() => expect(screen.getAllByRole('row').length).toBeGreaterThan(100));
    expect(scans().map((c) => c.args)).toEqual([{ device: 'phy0-ap0' }, { device: 'phy1-ap0' }]);

    // 71 + 58 recorded networks plus the header row; hidden ones are labelled.
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(71 + 58 + 1);
    expect(within(table).getAllByText('Hidden')).toHaveLength(23 + 14);
    expect(screen.getByText(/Last scanned just now/)).toBeTruthy();
    // Channel 1 is crowded on 2.4 GHz.
    expect(screen.getByText(/Consider channel 11/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: '2.4 GHz' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(58 + 1);
  });
});

describe('Insights: look-alike WiFi', () => {
  it('flags an open copy of our WiFi name and lets it be marked as ours', async () => {
    localStorage.removeItem('netui.lookAlikesMine');
    router.overrides.push((c) =>
      c.object === 'iwinfo' && c.method === 'scan' && (c.args as { device: string }).device === 'phy0-ap0'
        ? { results: [{ band: 5, bssid: '0a:11:22:33:44:66', channel: 44, encryption: { enabled: false }, mhz: 5220, mode: 'Master', signal: -48, ssid: 'Home' }] }
        : undefined,
    );
    renderApp('#/insights');
    fireEvent.click(await screen.findByRole('button', { name: 'Scan' }));
    const card = (await screen.findByRole('heading', { name: 'Look-Alike WiFi' })).closest('section')!;
    expect(card.textContent).toMatch(/0a:11:22:33:44:66/);
    expect(within(card).getByText('No password')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('Look-alike')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'This Is Mine' }));
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Look-Alike WiFi' })).toBeNull());
  });
});

describe('Insights: look-alike WiFi with access points', () => {
  it('gives no all-clear while it still asks the access points', async () => {
    localStorage.removeItem('netui.lookAlikesMine');
    seedDevices(router, { managed: [recorded.device] });
    let answer = false;
    router.overrides.push((c) =>
      c.object === 'iwinfo' && c.method === 'scan' && (c.args as { device: string }).device === 'phy0-ap0'
        ? { results: [{ band: 5, bssid: '0a:11:22:33:44:66', channel: 44, encryption: { enabled: false }, mhz: 5220, mode: 'Master', signal: -48, ssid: 'Home' }] }
        : undefined,
    );
    router.overrides.push((c) => (c.object === 'netui.devices' && (c.method === 'batch' || c.method === 'call') && !answer ? new Promise(() => {}) : undefined));
    renderApp('#/insights');
    fireEvent.click(await screen.findByRole('button', { name: 'Scan' }));
    expect(await screen.findByText(/Asking your access points/)).toBeTruthy();
    expect(screen.queryByText(/No look-alike WiFi/)).toBeNull();
    answer = true;
  });
});

describe('Insights: traffic', () => {
  it('shows connection counts from the connection table', async () => {
    renderApp('#/insights');
    fireEvent.click(await screen.findByRole('tab', { name: 'Traffic' }));
    expect(await screen.findByText('Active connections')).toBeTruthy();
    expect(router.calls.some((c) => c.object === 'netui.traffic' && c.method === 'connections')).toBe(true);
  });

  it('says when the router listed only part of a large table', async () => {
    router.overrides.push((c) =>
      c.object === 'netui.traffic' && c.method === 'connections'
        ? {
            total: 16_293,
            partial: true,
            text: 'ipv4     2 tcp      6 300 ESTABLISHED src=192.168.1.228 dst=192.0.2.1 sport=40000 dport=443 packets=3 bytes=400 src=192.0.2.1 dst=192.168.1.228 sport=443 dport=40000 packets=4 bytes=600 [ASSURED] mark=0 zone=0 use=2\n',
          }
        : undefined,
    );
    renderApp('#/insights');
    fireEvent.click(await screen.findByRole('tab', { name: 'Traffic' }));
    expect(await screen.findByText(/tracks 16,293 connections/)).toBeTruthy();
    expect(screen.getByText('1 read')).toBeTruthy();
  });
});
