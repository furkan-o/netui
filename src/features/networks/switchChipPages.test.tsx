// The Ports and Networks pages on a router with an older switch chip
// (recorded on the TL-WR1043ND v2), through review and apply.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import wrBoard from '../../../test/fixtures/ubus/tl-wr1043nd-v2/luci-rpc.getBoardJSON.json';
import wrNetwork from '../../../test/fixtures/ubus/tl-wr1043nd-v2/uci.get.network.json';
import wrSwitch from '../../../test/fixtures/ubus/tl-wr1043nd-v2/netui.traffic.switch.json';
import { ar8327 } from '../../../test/ar8327';
import { applyReviewed, review } from '../../../test/applyFlow';
import { pick, type } from '../../../test/dom';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import type { UciConfig } from '../../api/types';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

const start = (model: string | undefined) => {
  resetRouter({ network: structuredClone(wrNetwork.values) as unknown as UciConfig });
  router.live.board = () => wrBoard;
  router.overrides.push((c) =>
    c.object === 'netui.traffic' && c.method === 'switch' ? { ...wrSwitch, ...(model && { model, vlans: 4096 }) } : undefined,
  );
};
const network = () => router.configs.network!;

async function addNetwork() {
  renderApp('#/settings/networks');
  fireEvent.click(await screen.findByRole('button', { name: 'Add Network' }));
  const drawer = await screen.findByRole('complementary');
  type(drawer, 'Name', 'iot');
  type(drawer, 'VLAN ID', '10');
  return drawer;
}

describe('a chip netui edits', () => {
  beforeEach(() => start('Atheros AR8327'));

  it('adds a network, then gives it a port', async () => {
    const drawer = await addNetwork();
    expect(drawer.textContent).toContain('VLAN on switch0');
    expect(screen.queryByRole('link', { name: /New network in LuCI/ })).toBeNull();
    expect(drawer.textContent).not.toMatch(/VLAN filtering/);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Create Network' }));
    expect((await review()).textContent).toContain('br-iot');
    await applyReviewed();
    expect(network().iot).toMatchObject({ device: 'br-iot' });
    expect(network().lan!.device).toBe('br-lan');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    location.hash = '#/settings/ports';
    fireEvent.click(await screen.findByRole('button', { name: 'Port lan2' }));
    // The card is the chip's, with its VLANs.
    expect(screen.getByRole('heading', { name: 'switch0' })).toBeTruthy();
    expect(screen.getByText('Switch chip · 2 VLANs')).toBeTruthy();
    const port = await screen.findByRole('complementary');
    pick(port, 'Untagged traffic', '10');
    fireEvent.click(within(port).getByRole('tab', { name: 'Block All' }));
    fireEvent.click(within(port).getByRole('button', { name: 'Apply Changes' }));
    await review();
    await applyReviewed();
    // lan2 is port 3 on this chip.
    expect(ar8327(network())[3]).toEqual({ native: 10, tagged: [] });
    expect(ar8327(network())[4]).toEqual({ native: 1, tagged: [10] });
  });

  it('refuses the internet connection’s VLAN ID, and does not offer to edit its port', async () => {
    const drawer = await addNetwork();
    type(drawer, 'VLAN ID', '2');
    expect(drawer.textContent).toContain('VLAN 2 is already in use.');
    expect((within(drawer).getByRole('button', { name: 'Create Network' }) as HTMLButtonElement).disabled).toBe(true);

    location.hash = '#/settings/ports';
    fireEvent.click(await screen.findByRole('button', { name: 'Port wan' }));
    await screen.findByText(/This port carries the internet connection/);
    expect(screen.queryByRole('button', { name: 'Apply Changes' })).toBeNull();
    expect(screen.queryByText(/older switch chip/)).toBeNull();
  });
});

describe('while it is not known whether the chip can be edited', () => {
  it('says nothing about LuCI until the chip has answered', async () => {
    start('Atheros AR8327');
    // The chip's answer never comes.
    router.overrides.unshift((c) => (c.object === 'netui.traffic' && c.method === 'switch' ? new Promise(() => {}) : undefined));
    renderApp('#/settings/ports');
    fireEvent.click(await screen.findByRole('button', { name: 'Port lan2' }));
    expect(screen.queryByText(/older switch chip/)).toBeNull();
    // Nor in a port's panel, which only says it is not known yet.
    await screen.findByText('Still reading the switch chip.');
    expect(screen.queryByText(/edited in LuCI|set up in LuCI/)).toBeNull();

    location.hash = '#/settings/networks';
    await screen.findByText('192.168.2.1');
    expect(screen.queryByRole('link', { name: /New network in LuCI/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Network' })).toBeNull();
  });

  it('says so when the chip cannot be read, not that the chip is unknown', async () => {
    start('Atheros AR8327');
    router.overrides.unshift((c) => (c.object === 'netui.traffic' && c.method === 'switch' ? new Error('no answer') : undefined));
    renderApp('#/settings/ports');
    await screen.findByText(/switch chip could not be read/, undefined, { timeout: 8000 });
    expect(screen.queryByText(/does not edit this chip/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Port lan2' }));
    await screen.findByText('The switch chip could not be read.');
    expect(screen.queryByText(/edited in LuCI/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply Changes' })).toBeNull();
  });
});

describe('a chip netui does not edit', () => {
  it.each([
    ['Atheros AR8216', /does not edit this chip/, /switch layout is edited in LuCI/],
    // A netui on the router from before it named the chip.
    [undefined, /could not tell which switch chip.*reload this page/, /^netui could not tell which switch chip this router has\.$/],
  ])('stays read-only: %s', async (model, why, onPort) => {
    start(model);
    renderApp('#/settings/ports');
    await screen.findByText(why);
    fireEvent.click(await screen.findByRole('button', { name: 'Port lan2' }));
    await screen.findByText(onPort);
    expect(screen.queryByRole('button', { name: 'Apply Changes' })).toBeNull();

    location.hash = '#/settings/networks';
    await screen.findByRole('link', { name: /New network in LuCI/ });
    expect(screen.queryByRole('button', { name: 'Add Network' })).toBeNull();
    await waitFor(() => expect(router.writes()).toEqual([]));
  });
});
