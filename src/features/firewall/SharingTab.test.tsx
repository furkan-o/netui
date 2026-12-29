import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import type { DhcpLeases, UciConfig } from '../../api/types';
import { fixtures } from '../../../test/fixtures';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { pick } from '../../../test/dom';
import { applyReviewed } from '../../../test/applyFlow';
import { seedPackages } from '../../../test/fakeReads/packages';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording (lan 10.231.1.0/24, laptop at .128) plus an
// isolated iot network the way netui creates one, with a speaker on it.
const LAPTOP = '02:4e:55:00:01:10';
const SPEAKER = 'aa:00:00:00:10:04';

function withIot(): Record<string, UciConfig> {
  const network = fixtures.uci.network();
  network.iot = { '.name': 'iot', '.type': 'interface', '.anonymous': false, '.index': 90, proto: 'static', device: 'br-lan.10', ipaddr: ['192.168.10.1/24'] } as never;
  const firewall = fixtures.uci.firewall();
  const add = (name: string, type: string, values: Record<string, unknown>, i: number) =>
    (firewall[name] = { '.name': name, '.type': type, '.anonymous': true, '.index': 90 + i, ...values } as never);
  add('z_iot', 'zone', { name: 'iot', network: ['iot'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }, 0);
  add('f_iot', 'forwarding', { src: 'iot', dest: 'wan' }, 1);
  return { network, firewall };
}

beforeEach(() => {
  resetRouter(withIot());
  router.overrides.push((c) => {
    if (c.object !== 'luci-rpc' || c.method !== 'getDHCPLeases') return undefined;
    const l: DhcpLeases = fixtures.leases();
    l.dhcp_leases.push({ hostname: 'kitchen-speaker', ipaddr: '192.168.10.104', macaddr: SPEAKER.toUpperCase(), expires: 4000 } as never);
    return l;
  });
});

const rules = () => Object.values(router.configs.firewall!).filter((s) => s['.type'] === 'rule');

async function openSharing() {
  renderApp('#/settings/security');
  fireEvent.click(await screen.findByRole('tab', { name: 'Sharing' }));
  return screen.findByRole('heading', { name: 'Can this reach that?' });
}

describe('Sharing', () => {
  it('explains why a device cannot reach another network, then shares it from the answer', async () => {
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', `dev:${SPEAKER}`);
    const answer = within(check).getByRole('status');
    expect(answer.textContent).toContain('No');
    expect(answer.textContent).toContain('laptop cannot connect to kitchen-speaker: the LAN network is kept apart from the IoT network.');

    fireEvent.click(within(answer).getByRole('button', { name: 'Let laptop cast and stream' }));
    // The preview takes the answer's place: same card, nothing to scroll to.
    const preview = within(check).getByRole('status');
    expect(preview.textContent).toContain('Preview: laptop can cast and stream to kitchen-speaker.');
    expect(preview.textContent).toContain('Keeps 192.168.10.104');
    expect(preview.textContent).toMatch(/keeps the address 192\.168\.10\.104/);
    expect(screen.queryByRole('heading', { name: 'Share Something' })).toBeNull();
    fireEvent.click(within(preview).getByRole('button', { name: 'Share' }));
    await applyReviewed();

    expect(rules()).toContainEqual(
      expect.objectContaining({
        '.name': 'netui_share_cast_1',
        name: 'laptop can cast and stream to kitchen-speaker',
        src: 'lan',
        src_mac: [LAPTOP.toUpperCase()],
        dest: 'iot',
        dest_ip: ['192.168.10.104'],
        target: 'ACCEPT',
      }),
    );
    const hosts = Object.values(router.configs.dhcp!).filter((s) => s['.type'] === 'host');
    expect(hosts).toContainEqual(expect.objectContaining({ mac: [SPEAKER.toUpperCase()], ip: '192.168.10.104' }));
  });

  it('lists a share as a sentence and stops it', async () => {
    router.configs.firewall!.netui_share_print_1 = {
      '.name': 'netui_share_print_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'IoT can print and scan on laptop',
      src: 'iot',
      dest: 'lan',
      dest_ip: ['10.231.1.128'],
      proto: 'tcp',
      dest_port: ['80', '443', '515', '631', '9100'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    const item = (await screen.findByText('IoT can print and scan on laptop')).closest('li')!;
    fireEvent.click(within(item).getByRole('button', { name: /Stop sharing/ }));
    await applyReviewed();
    expect(router.configs.firewall!.netui_share_print_1).toBeUndefined();
  });

  it('answers yes for a pair a casting share covers, and offers no more shares', async () => {
    router.configs.firewall!.netui_share_cast_1 = {
      '.name': 'netui_share_cast_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'laptop can cast and stream to kitchen-speaker',
      src: 'lan',
      src_mac: [LAPTOP.toUpperCase()],
      dest: 'iot',
      dest_ip: ['192.168.10.104'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', `dev:${SPEAKER}`);
    const answer = within(check).getByRole('status');
    expect(answer.textContent).toMatch(/^Yes/);
    expect(answer.textContent).toContain('laptop can connect to kitchen-speaker in every way (over IPv4');
    expect(answer.textContent).not.toMatch(/Partly/);
    expect(within(answer).queryByRole('button', { name: /cast and stream/ })).toBeNull();
  });

  it('offers no share for two on the same network', async () => {
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', 'net:lan');
    const answer = within(check).getByRole('status');
    expect(answer.textContent).toMatch(/same network/);
    expect(within(answer).queryByRole('button', { name: /^Let / })).toBeNull();
  });

  it('cancels a preview back to the answer', async () => {
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', `dev:${SPEAKER}`);
    fireEvent.click(within(check).getByRole('button', { name: 'Let laptop print and scan' }));
    expect(within(check).getByRole('status').textContent).toContain('Preview: laptop can print and scan on kitchen-speaker.');
    fireEvent.click(within(check).getByRole('button', { name: 'Cancel' }));
    expect(within(check).getByRole('status').textContent).not.toContain('Preview');
    // Picking another pair drops a preview too.
    fireEvent.click(within(check).getByRole('button', { name: 'Let laptop print and scan' }));
    pick(check, 'To', 'net:iot');
    expect(within(check).getByRole('status').textContent).not.toContain('Preview');
  });

  it('keeps the discovery relay in step when it is installed', async () => {
    seedPackages(router, '', { discovery: true });
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', 'net:lan');
    pick(check, 'To', `dev:${SPEAKER}`);
    fireEvent.click(within(check).getByRole('button', { name: 'Let LAN print and scan' }));
    const preview = within(check).getByRole('status');
    await waitFor(() => expect(preview.textContent).toMatch(/discovery relay passes the names of such devices/));
    expect(preview.textContent).toContain('Apps find it');
    expect(preview.textContent).not.toContain('needs the relay');
    fireEvent.click(within(preview).getByRole('button', { name: 'Share' }));
    await applyReviewed();
    expect(router.configs.firewall!.netui_discovery).toMatchObject({ '.type': 'netui_discovery', network: ['iot', 'lan'] });
    expect(router.configs.firewall!.netui_mdns_iot).toMatchObject({ src: 'iot', dest_port: '5353' });
  });

  it('shows a share from the list in the check above', async () => {
    router.configs.firewall!.netui_share_print_1 = {
      '.name': 'netui_share_print_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'IoT can print and scan on laptop',
      src: 'iot',
      dest: 'lan',
      dest_ip: ['10.231.1.128'],
      proto: 'tcp',
      dest_port: ['80', '443', '515', '631', '9100'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    fireEvent.click(await screen.findByRole('button', { name: 'Show IoT can print and scan on laptop above' }));
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    expect((within(check).getByLabelText('From') as HTMLSelectElement).value).toBe('net:iot');
    expect((within(check).getByLabelText('To') as HTMLSelectElement).value).toBe(`dev:${LAPTOP}`);
    expect(within(check).getByRole('status').textContent).toMatch(/Partly|Only/);
  });

  it('offers to bring the relay up to date for shares made before it was installed', async () => {
    seedPackages(router, '', { discovery: true });
    router.configs.firewall!.netui_share_print_1 = {
      '.name': 'netui_share_print_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'IoT can print and scan on laptop',
      src: 'iot',
      dest: 'lan',
      dest_ip: ['10.231.1.128'],
      proto: 'tcp',
      dest_port: ['80', '443', '515', '631', '9100'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    fireEvent.click(await screen.findByRole('button', { name: 'Update Relay' }));
    await applyReviewed();
    expect(router.configs.firewall!.netui_discovery).toMatchObject({ network: ['iot', 'lan'] });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Update Relay' })).toBeNull());
  });

  it('offers the relay where a share needs it and it is missing', async () => {
    router.configs.firewall!.netui_share_cast_1 = {
      '.name': 'netui_share_cast_1',
      '.type': 'rule',
      '.anonymous': false,
      '.index': 99,
      name: 'IoT can cast and stream to laptop',
      src: 'iot',
      dest: 'lan',
      dest_ip: ['10.231.1.128'],
      target: 'ACCEPT',
    } as never;
    await openSharing();
    expect(await screen.findByText(/apps will not find it by name yet/)).toBeTruthy();
  });

  it('says when a shared device only leases its address, and keeps it for it', async () => {
    // The speaker has no reservation in this setup: DHCP could give 192.168.10.104 to another device.
    router.configs.firewall!.netui_share_print_1 = {
      '.name': 'netui_share_print_1', '.type': 'rule', '.anonymous': false, '.index': 99,
      name: 'LAN can print and scan on kitchen-speaker', src: 'lan', dest: 'iot', dest_ip: ['192.168.10.104'],
      proto: 'tcp', dest_port: ['80', '443', '515', '631', '9100'], target: 'ACCEPT',
    } as never;
    await openSharing();
    const item = (await screen.findByText('LAN can print and scan on kitchen-speaker')).closest('li')!;
    await waitFor(() => expect(item.textContent).toContain('Not fixed'));
    fireEvent.click(within(item).getByRole('button', { name: 'Keep for kitchen-speaker' }));
    await applyReviewed();
    const hosts = Object.values(router.configs.dhcp!).filter((x) => x['.type'] === 'host');
    expect(hosts).toContainEqual(expect.objectContaining({ mac: [SPEAKER.toUpperCase()], ip: '192.168.10.104' }));
  });

  it('says that casting opens every port, and printing only what it needs', async () => {
    await openSharing();
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    await waitFor(() => expect(within(check).getAllByRole('option', { name: 'kitchen-speaker' }).length).toBeGreaterThan(0));
    pick(check, 'From', `dev:${LAPTOP}`);
    pick(check, 'To', `dev:${SPEAKER}`);
    fireEvent.click(within(check).getByRole('button', { name: 'Let laptop cast and stream' }));
    expect(check.textContent).toContain('Partly: Every other connection too');
    expect(check.textContent).not.toContain('Anything else');
    fireEvent.click(within(check).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(check).getByRole('button', { name: 'Let laptop print and scan' }));
    expect(check.textContent).toContain('No: Anything else');
  });

  it('offers no share a block would win over, and marks one that is overridden', async () => {
    const add = (name: string, i: number, x: Record<string, unknown>) => (router.configs.firewall![name] = { '.name': name, '.type': 'rule', '.anonymous': false, '.index': i, ...x } as never);
    add('r_block', 200, { name: 'netui: rule No IoT', src: 'lan', dest: 'iot', proto: 'all', target: 'REJECT' });
    add('netui_share_print_1', 201, { name: 'LAN can print and scan on IoT', src: 'lan', dest: 'iot', proto: 'tcp', dest_port: ['631'], target: 'ACCEPT' });
    await openSharing();
    const row = (await screen.findByText('LAN can print and scan on IoT')).closest('li')!;
    expect(row.textContent).toContain('Blocked by a rule');
    const check = screen.getByRole('heading', { name: 'Can this reach that?' }).closest('section')!;
    pick(check, 'From', 'net:lan');
    pick(check, 'To', 'net:iot');
    expect(check.textContent).toMatch(/a block wins over it.*No IoT/);
    expect(within(check).queryByRole('button', { name: /^Let / })).toBeNull();
    expect(within(check).getByRole('link', { name: 'Traffic Rules' })).toBeTruthy();
  });
});
