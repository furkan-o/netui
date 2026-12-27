import { useMemo } from 'preact/hooks';
import { useManagedDevices } from '../../api/queries';
import type { UciConfig } from '../../api/types';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { approvalNetworkOps, approveOps, normalizeApproval, waitingDevices } from '../../model/approval';
import { vendorLabel } from '../../lib/oui';
import { displayName, frameMac, type Client } from '../../model/clients';
import { blockOps } from '../../model/firewall';
import { networkLabel, type Subnet } from '../../model/network';
import { zoneOfNetwork } from '../../model/policy';
import { ClientIcon } from '../../components/ClientIcon';
import { IconBlock } from '../../components/icons';
import { Button, Card, Empty, ToggleRow } from '../../components/ui';
import { PLAN } from './shared';

// New devices wait for approval (model/approval.ts): which networks, and who
// is waiting now.

export function ApprovalTab({ fw, subnets, clients }: { fw: UciConfig; subnets: Subnet[]; clients: Client[] }) {
  const apply = useApply();
  const readOnly = !!getSession()?.readOnly;
  const approval = useMemo(() => normalizeApproval(fw), [fw]);
  const waiting = waitingDevices(clients, approval);
  // Access points pass every device's traffic on: approved with the network, whatever happens.
  const aps = useManagedDevices(false).data?.map((d) => d.mac) ?? [];
  const local = subnets.filter((s) => {
    const z = zoneOfNetwork(fw, s.network);
    return z && !z.internet;
  });
  const plan = { ...PLAN, returnTo: '/settings/security/approval' };

  return (
    <div class="space-y-4">
      <Card title="New Devices Wait for Approval">
        <p class="text-muted">
          On the networks you switch on here, a device the router has never seen has to wait until you approve it. Every
          device netui knows at the moment you switch it on is approved, so nothing stops working. Good for your main network;
          leave it off where guests come and go.
        </p>
        <dl class="mt-3 grid gap-x-4 gap-y-1.5 sm:grid-cols-[auto_1fr]">
          <dt class="font-medium">A waiting device gets</dt>
          <dd class="text-muted">an address and name lookups, so it shows up here.</dd>
          <dt class="font-medium">It does not get</dt>
          <dd class="text-muted">the internet, your other networks, or the router’s settings.</dd>
          <dt class="font-medium">On the same network</dt>
          <dd class="text-muted">
            the router keeps it from devices it passes traffic for: between WiFi and cable, and between different WiFi names or
            bands. It cannot stop what never passes through it: devices on the same WiFi name and band, behind the same access
            point, switch or repeater, and on most routers two devices on the router’s own cable ports.
          </dd>
        </dl>
        <div class="mt-2 divide-y divide-line">
          {local.map((s) => {
            const on = approval.networks.includes(s.network);
            const count = clients.filter((c) => c.network === s.network).length;
            return (
              <ToggleRow
                key={s.network}
                label={networkLabel(s.network)}
                hint={on ? `New devices wait. ${count} device${count === 1 ? '' : 's'} known here.` : `${count} device${count === 1 ? '' : 's'} known here.`}
                checked={on}
                disabled={readOnly || apply.busy}
                onChange={(v) =>
                  void apply.start(approvalNetworkOps(fw, s.network, v, clients, aps), {
                    ...plan,
                    summary: v
                      ? [
                          `From now on a device that is new to ${networkLabel(s.network)} waits for your approval.`,
                          'Every device netui knows there now is approved: the list of addresses below.',
                        ]
                      : [`New devices on ${networkLabel(s.network)} no longer wait for approval.`],
                  })
                }
              />
            );
          })}
        </div>
        {approval.networks.length > 0 && (
          <p class="mt-2 text-xs text-muted">
            Approved so far: {approval.macs.size} devices (the ones netui knew when you switched it on and the ones you approved
            since; your access points always are).
          </p>
        )}
        <p class="mt-2 text-xs text-muted">
          Approve from a device that is already approved: a waiting device cannot open netui. A phone that changes its private
          WiFi address (after forgetting your WiFi, or by itself every so often) counts as new. Some repeaters hide the devices
          behind them: those are never held. A device can copy the hardware address of an approved one, so this is a gate, not
          a lock; your WiFi password stays the lock.
        </p>
      </Card>

      <Card title="Waiting" flush>
        {waiting.length === 0 ? (
          <Empty>{approval.networks.length ? 'No device is waiting.' : 'Switch it on for a network to see new devices here.'}</Empty>
        ) : (
          <>
            <ul class="divide-y divide-line">
              {waiting.map((c) => (
                <li key={c.mac} class="flex min-h-12 items-center gap-3 px-5 py-2">
                  <ClientIcon c={c} />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-medium">{displayName(c)}</span>
                    <span class="block text-xs text-muted">
                      {[vendorLabel(c.mac) ?? (c.randomMac ? 'A phone or tablet using a private WiFi address' : 'Maker unknown'), networkLabel(c.network!), c.ip ?? 'no address yet', c.mac].join(' · ')}
                    </span>
                  </span>
                  {!readOnly && (
                    <>
                      <Button disabled={apply.busy} onClick={() => void apply.start(blockOps(frameMac(c), displayName(c), c.block), plan)}>
                        <IconBlock size={14} /> Block
                      </Button>
                      <Button variant="primary" disabled={apply.busy} onClick={() => void apply.start(approveOps(fw, [c]), plan)}>
                        Approve
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <p class="border-t border-line px-5 py-3 text-xs text-muted">
              Approve only what you recognize (did someone just bring a new phone or gadget?). Not sure? Block does no harm: you
              can unblock it under Blocked Devices.
            </p>
            {waiting.length > 1 && !readOnly && (
              <div class="flex justify-end border-t border-line px-5 py-3">
                <Button disabled={apply.busy} onClick={() => void apply.start(approveOps(fw, waiting), plan)}>
                  Approve All {waiting.length}
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
