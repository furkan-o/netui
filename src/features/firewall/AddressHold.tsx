import type { UciConfig } from '../../api/types';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import { addressHold, holdName, keepAddressOps } from '../../model/addressUse';
import type { Client } from '../../model/clients';
import { useLeases, useManagedDevices } from '../../api/queries';
import type { Subnet } from '../../model/network';
import { Can } from '../../components/Reach';
import { PLAN } from './shared';

/**
 * A mark next to an address a rule names, when DHCP could move the device
 * away from it: "Not fixed" with one click to reserve it, or "No device".
 * Nothing for a reserved address, a subnet or an address outside the LAN.
 */
export function AddressHoldMark({
  ip,
  what,
  clients,
  dhcp,
  subnets,
  returnTo,
}: {
  ip: string;
  /** "this share", "this port forward": said in the review. */
  what: string;
  clients: Client[];
  dhcp?: UciConfig;
  subnets: Subnet[];
  returnTo?: string;
}) {
  const apply = useApply();
  const { isPending } = useLeases();
  const aps = useManagedDevices(false).data;
  const hold = addressHold(ip, { clients, dhcp, subnets });
  if (!hold || hold.state === 'fixed') return null;
  const addr = ip.replace(/\/32$/, '');
  // Still reading who is there; or an access point, which is no client but is there all the same.
  if (hold.state === 'none' && (isPending || !clients.length || aps?.some((d) => d.ip === addr))) return null;
  if (hold.state === 'none') {
    return (
      <Can ok={false} title={`No device has ${addr} now, and none is promised it.`}>
        No device
      </Can>
    );
  }
  const name = holdName(hold)!;
  return (
    <span class="inline-flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <Can ok="partly" title={`${name} has ${addr} for now; DHCP may give it to another device later.`}>
        Not fixed
      </Can>
      {!getSession()?.readOnly && dhcp && (
        <button
          type="button"
          class="text-xs font-medium text-accent hover:underline disabled:opacity-50"
          disabled={apply.busy}
          onClick={() =>
            void apply.start(keepAddressOps(hold.client, dhcp), {
              ...PLAN,
              ...(returnTo ? { returnTo } : {}),
              summary: [`${name} keeps ${addr} from now on, so ${what} keeps reaching it.`],
            })
          }
        >
          Keep for {name}
        </button>
      )}
    </span>
  );
}
