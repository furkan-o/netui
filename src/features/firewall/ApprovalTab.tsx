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
import { Can, CanRow, More } from '../../components/Reach';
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
        <p class="text-muted">A device the router has never seen waits until you approve it. Everything it knows now is approved.</p>
        <div class="mt-3 space-y-2">
          <CanRow label="While it waits">
            <Can ok>An address</Can>
            <Can ok>Name lookups</Can>
            <Can ok={false}>Internet</Can>
            <Can ok={false}>Your other networks</Can>
            <Can ok={false}>Router settings</Can>
            <Can ok="partly" title="Kept from devices the router passes traffic for; see the details">
              Devices on the same network
            </Can>
          </CanRow>
          <More label="What it cannot stop">
            <p>
              On the same network the router keeps a waiting device from devices it passes traffic for: between WiFi and cable,
              and between different WiFi names or bands. It cannot stop what never passes through it: devices on the same WiFi
              name and band, behind the same access point, switch or repeater, and on most routers two devices on the router’s
              own cable ports.
            </p>
            <p>
              A phone that changes its private WiFi address counts as new. Some repeaters hide the devices behind them: those
              are never held. A device can copy the hardware address of an approved one: this is a gate, not a lock; your WiFi
              password stays the lock.
            </p>
            <p>Approve from a device that is already approved: a waiting device cannot open netui.</p>
          </More>
        </div>
        <div class="mt-3 divide-y divide-line border-t border-line">
          {local.map((s) => {
            const on = approval.networks.includes(s.network);
            const count = clients.filter((c) => c.network === s.network).length;
            return (
              <ToggleRow
                key={s.network}
                label={networkLabel(s.network)}
                hint={`${count} device${count === 1 ? '' : 's'}${on ? ' · new ones wait' : ''}`}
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
            <span class="font-medium text-fg tabular-nums">{approval.macs.size}</span> approved so far
          </p>
        )}
      </Card>

      <Card title="Waiting" flush>
        {waiting.length === 0 ? (
          <Empty>{approval.networks.length ? 'No device is waiting.' : 'Off for every network.'}</Empty>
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
                      <Button disabled={apply.busy} onClick={() => void apply.start(blockOps(frameMac(c), displayName(c), c.block, fw), plan)}>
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
            <p class="border-t border-line px-5 py-2.5 text-xs text-muted">Not sure what it is? Block does no harm: you can unblock it later.</p>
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
