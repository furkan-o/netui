import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/preact';
import { resetRouter, router } from '../../test/fakeRouter';
import { renderApp } from '../../test/renderApp';
import { applyReviewed } from '../../test/applyFlow';

vi.mock('../api/ubus', async (orig) => (await import('../../test/fakeRouter')).fakeUbusModule(await orig()));

// The dev-container recording: lan 10.231.1.0/24, the router at .2, laptop at .128.
const SET = (elements: string) => `table inet fw4 {
	set netui_blocked4 {
		type ipv4_addr . ipv4_addr . inet_proto . inet_service
		size 4096
		flags dynamic,timeout
		counter
		timeout 7d
		elements = { ${elements} }
	}
}
`;

beforeEach(() => {
  resetRouter();
});

async function card() {
  renderApp('#/settings/security/access');
  return (await screen.findByRole('heading', { name: /^Blocked Attempts/ })).closest('section')!;
}

describe('Blocked attempts', () => {
  it('explains counting and turns it on through the review', async () => {
    const c = await card();
    expect(c.textContent).toMatch(/which device tried to reach something it may not/);
    fireEvent.click(within(c).getByRole('button', { name: 'Start Counting' }));
    await applyReviewed();
    expect(router.configs.firewall!.netui_watch).toMatchObject({ '.type': 'netui_watch', enabled: '1' });
    expect(router.configs.firewall!.netui_limits).toMatchObject({ '.type': 'include', path: '/usr/share/netui/limits.sh' });
  });

  it('lists who tried to reach what', async () => {
    router.configs.firewall!.netui_watch = { '.name': 'netui_watch', '.type': 'netui_watch', '.anonymous': false, '.index': 200, enabled: '1' } as never;
    router.overrides.push((call) =>
      call.object === 'netui.traffic' && call.method === 'blocked'
        ? { on: true, partial: false, v6: '', v4: SET('10.231.1.128 . 10.231.1.2 . tcp . 22 counter packets 7 bytes 420 expires 6d22h') }
        : undefined,
    );
    const c = await card();
    // Drawn as a blocked arrow from the laptop to the router, labeled with what it tried.
    await waitFor(() => expect(within(c).getByRole('link', { name: 'Open laptop' })).toBeTruthy());
    expect(c.textContent).toMatch(/This router/);
    expect(c.textContent).toMatch(/SSH/);
    expect(c.textContent).toMatch(/7× · 2 h ago/);
    expect(within(c).getByRole('button', { name: 'Stop Counting' })).toBeTruthy();
  });

  it('leaves the list out on a router whose netui cannot count yet', async () => {
    router.configs.firewall!.netui_watch = { '.name': 'netui_watch', '.type': 'netui_watch', '.anonymous': false, '.index': 200 } as never;
    const c = await card();
    await waitFor(() => expect(c.textContent).toMatch(/Update netui to see them|Nothing to or from/));
  });
});
