import { useEffect, useMemo } from 'preact/hooks';
import { useUci } from '../../api/queries';
import type { UciConfig } from '../../api/types';
import type { UciOp } from '../../api/uci';
import { isIPv4 } from '../../lib/ip';
import { addressUsers, followAddressOps } from '../../model/addressUse';
import type { Client, ClientSettings } from '../../model/clients';
import { Can, CanRow } from '../../components/Reach';

/**
 * What names this device's fixed address (shares, rules, forwards, VPN and
 * internet choices), and what happens to them with the change in the form:
 * they move with a new address, or stay behind when the address is let go.
 * Reports the ops that move them; null until every config is read.
 */
export function FollowAddress({
  c,
  draft,
  fw,
  onFollow,
}: {
  c: Client;
  draft: ClientSettings;
  fw: UciConfig;
  onFollow: (ops: UciOp[] | null) => void;
}) {
  const network = useUci('network');
  const mwan3 = useUci('mwan3');
  const ready = !network.isPending && !mwan3.isPending;
  const old = c.reservation?.ip ?? '';
  const cfg = useMemo(() => ({ firewall: fw, network: network.data, mwan3: mwan3.data }), [fw, network.data, mwan3.data]);
  const users = useMemo(() => addressUsers(old, cfg), [old, cfg]);
  const moving = draft.fixedIp && draft.ip !== old && isIPv4(draft.ip);
  const ops = useMemo(() => (moving ? followAddressOps(old, draft.ip, cfg) : []), [moving, old, draft.ip, cfg]);
  const key = JSON.stringify(ops);
  useEffect(() => onFollow(ready ? ops : null), [ready, key]);

  if (!users.length) return null;
  const label = moving ? `Moves to ${draft.ip}` : !draft.fixedIp ? `Left at ${old}` : 'Uses this address';
  return (
    <div class="py-2">
      <CanRow label={label}>
        {users.map((u) => (
          <Can
            key={u.section}
            ok={draft.fixedIp ? true : 'partly'}
            title={draft.fixedIp ? undefined : `Keeps pointing at ${old}, which DHCP may give to another device`}
          >
            {u.label}
          </Can>
        ))}
      </CanRow>
    </div>
  );
}
