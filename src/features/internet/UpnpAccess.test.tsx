import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/preact';
import type { UciGet } from '../../api/types';
import plain from '../../../test/fixtures/ubus/dl-wrx36/plain/uci.get.upnpd.json';
import { resetRouter, router } from '../../../test/fakeRouter';
import { renderApp } from '../../../test/renderApp';
import { applyReviewed } from '../../../test/applyFlow';
import { pick } from '../../../test/dom';

vi.mock('../../api/ubus', async (orig) => (await import('../../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording with UPnP installed and on: the laptop, reserved at 10.231.1.50.
const DEVICE = '02:4e:55:00:01:10';

beforeEach(() => {
  const upnpd = structuredClone((plain as UciGet).values);
  (upnpd.config as Record<string, unknown>).enabled = '1';
  resetRouter({ upnpd });
});

describe('UPnP: who may open ports', () => {
  it('limits it to a chosen device, by its fixed address', async () => {
    renderApp('#/settings/internet');
    const card = (await screen.findByRole('heading', { name: 'UPnP' })).closest('section')!;
    fireEvent.click(await within(card).findByRole('tab', { name: 'Chosen devices' }));
    expect(within(card).getByRole('status').textContent).toMatch(/No device may open ports/);
    // (The device list arrives with the client list.)
    await within(card).findByLabelText('Add a device that may open ports');
    await within(card).findByRole('option', { name: /laptop/ });
    pick(card, 'Add a device that may open ports', DEVICE);
    fireEvent.click(within(card).getByRole('button', { name: 'Apply' }));
    await applyReviewed();
    const rules = Object.values(router.configs.upnpd!).filter((s) => s['.type'] === 'perm_rule').sort((a, b) => a['.index'] - b['.index']);
    expect(rules.map((r) => [r.action, r.int_addr])).toEqual([
      ['allow', '10.231.1.50/32'],
      ['deny', '0.0.0.0/0'],
    ]);
    // It reads back as chosen.
    expect(await within(card).findByText('laptop')).toBeTruthy();
  });
});
