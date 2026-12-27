import { useMemo } from 'preact/hooks';
import { useManagedDevices } from '../../api/queries';
import type { UciConfig } from '../../api/types';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { approvalNetworkOps, approveOps, normalizeApproval, waitingDevices } from '../../model/approval';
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
          On the networks you choose, a device the router has not seen before gets an address and nothing else: no
          internet, no other networks, and no other devices the router connects itself, until you approve it here or in
          its panel. Everything connected now is approved when you switch it on, so nothing stops working. Good for your
          main network; leave it off where guests come and go.
        </p>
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
                onChange={(v) => void apply.start(approvalNetworkOps(fw, s.network, v, clients, aps), plan)}
              />
            );
          })}
        </div>
        <p class="mt-2 text-xs text-muted">
          A waiting device can still reach devices on the same WiFi band of this router, or on the same access point: the
          radio and the access point connect those directly, without the router. A phone that picks a new private address
          for your WiFi (after forgetting it) counts as new.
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
                      {networkLabel(c.network!)} · {c.ip ?? 'no address yet'} · {c.mac}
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
