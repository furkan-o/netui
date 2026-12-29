import { useEffect, useMemo } from 'preact/hooks';
import { useUci } from '../../api/queries';
import type { UciConfig } from '../../api/types';
import type { UciOp } from '../../api/uci';
import { isIPv4 } from '../../lib/ip';
import { addressUsers, followAddressOps } from '../../model/addressUse';
import type { Client, ClientSettings } from '../../model/clients';
import type { Subnet } from '../../model/network';
import { renameShareOps } from '../../model/sharing';
import { Can, CanRow } from '../../components/Reach';

export interface Follow {
  /** Everything that names the address the device has now, pointed at the new one. */
  moves: UciOp[];
  /** Shares whose stored name says the device's old name. */
  renames: UciOp[];
}

/**
 * What names this device (shares, rules, forwards, VPN and internet choices,
 * DNS names and UPnP by its address, fixed or only leased; shares by name),
 * and what the change in the form does to them: they move with a new address,
 * stay behind when the address is let go, and shares take a new name. Reports
 * the ops; null until every config is read.
 */
export function FollowAddress({
  c,
  draft,
  fw,
  dhcp,
  clients,
  subnets,
  onFollow,
}: {
  c: Client;
  draft: ClientSettings;
  fw: UciConfig;
  dhcp?: UciConfig;
  clients: Client[];
  subnets: Subnet[];
  onFollow: (f: Follow | null) => void;
}) {
  const network = useUci('network');
  const mwan3 = useUci('mwan3');
  const upnpd = useUci('upnpd');
  const ready = !network.isPending && !mwan3.isPending && !upnpd.isPending;
  const fixed = !!c.reservation?.ip;
  const old = c.reservation?.ip ?? c.ip ?? '';
  const cfg = useMemo(
    () => ({ firewall: fw, network: network.data, mwan3: mwan3.data, upnpd: upnpd.data, dhcp, clients, subnets }),
    [fw, network.data, mwan3.data, upnpd.data, dhcp, clients, subnets],
  );
  const users = useMemo(() => addressUsers(old, cfg), [old, cfg]);
  const moving = !!old && draft.fixedIp && draft.ip !== old && isIPv4(draft.ip);
  const moves = useMemo(() => (moving ? followAddressOps(old, draft.ip, cfg) : []), [moving, old, draft.ip, cfg]);
  const renames = useMemo(() => renameShareOps(c, draft.alias, { fw, dhcp, subnets, clients }), [c, draft.alias, fw, dhcp, subnets, clients]);
  const key = JSON.stringify([moves, renames]);
  useEffect(() => onFollow(ready ? { moves, renames } : null), [ready, key]);

  const label = moving ? `Moves to ${draft.ip}` : !draft.fixedIp && fixed ? `Left at ${old}` : 'Uses this address';
  return (
    <>
      {users.length > 0 && (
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
      )}
      {renames.length > 0 && (
        <div class="py-2">
          <CanRow label={`Renamed to ${draft.alias}`}>
            {renames.map((r) =>
              r.op === 'set' ? (
                <Can key={r.section} ok>
                  Share: {String(r.values.name)}
                </Can>
              ) : null,
            )}
          </CanRow>
        </div>
      )}
    </>
  );
}
