import { useMemo } from 'preact/hooks';
import type { UciConfig } from '../../api/types';
import { useApply } from '../../api/useApply';
import { useDraft } from '../../lib/useDraft';
import { clientSettings, clientSettingsOps, displayName, type Client } from '../../model/clients';
import { useClients } from '../../model/hooks';
import { networkLabel } from '../../model/network';
import { upnpPermissionOps, upnpPermissions, type UpnpMode } from '../../model/upnpPerm';
import { IconTrash } from '../../components/icons';
import { More } from '../../components/Reach';
import { Banner, Button, Segmented } from '../../components/ui';

// Who may open ports through UPnP / NAT-PMP / PCP (model/upnp.ts): everyone,
// or only chosen devices, each kept on a fixed address so its rule holds.
// Loaded on demand.

const addressOf = (c: Client) => c.reservation?.ip ?? c.ip;

export function UpnpAccess({ cfg, networks }: { cfg: UciConfig; networks: string[] }) {
  const apply = useApply();
  const { clients, dhcp } = useClients();
  const perm = useMemo(() => upnpPermissions(cfg), [cfg]);
  const ruled = useMemo(
    () => perm.devices.map((d) => clients.find((c) => addressOf(c) === d.ip)?.mac ?? `ip:${d.ip}`),
    [perm, clients],
  );
  const source = useMemo(() => ({ mode: perm.mode, macs: ruled }), [perm.mode, ruled]);
  const { draft, dirty: changed, update, reset } = useDraft(source);
  const mode: UpnpMode = draft?.mode ?? perm.mode;
  const macs = draft?.macs ?? ruled;
  const candidates = clients
    .filter((c) => c.network && networks.includes(c.network) && addressOf(c) && !macs.includes(c.mac))
    .sort((a, b) => displayName(a).localeCompare(displayName(b)));

  const save = () => {
    if (mode === 'custom') return;
    const devices = macs.map((m) => {
      const c = clients.find((x) => x.mac === m);
      return c ? { ip: addressOf(c)!, name: displayName(c), c } : { ip: m.slice(3), name: m.slice(3), c: undefined };
    });
    const fixed = devices.flatMap((d) =>
      d.c && !d.c.reservation?.ip && dhcp.data ? clientSettingsOps({ ...clientSettings(d.c), fixedIp: true, ip: d.ip }, d.c, dhcp.data) : [],
    );
    void apply.start([...upnpPermissionOps(cfg, mode, devices), ...fixed], { returnTo: '/settings/internet', onConfirmed: reset });
  };

  return (
    <div class="border-t border-line py-2.5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div>Who may open ports</div>
          <div class="text-xs text-muted">Chosen devices is the safer choice.</div>
          <More>
            <p>
              Only the devices you pick (a game console, say) can then ask the router to open ports for them; a hacked gadget
              cannot, unless it takes over a chosen device’s address. Ports you forwarded yourself stay as they are, and a port
              another device has open now may stay until it runs out: remove it in the list below.
            </p>
          </More>
        </div>
        <Segmented
          label="Who may open ports"
          value={mode === 'custom' ? 'everyone' : mode}
          onChange={(v) => update({ mode: v })}
          options={[
            { value: 'everyone', label: 'Every device' },
            { value: 'chosen', label: 'Chosen devices' },
          ]}
        />
      </div>
      {perm.mode === 'custom' && mode === 'custom' && (
        <p class="mt-2 text-xs text-muted">The rules were written by hand (in LuCI, say). Choosing here replaces them.</p>
      )}
      {mode === 'chosen' && (
        <div class="mt-2 space-y-2">
          {macs.length === 0 && (
            <Banner tone="warn" role="status">
              No device may open ports: add the ones that need it.
            </Banner>
          )}
          <ul class="divide-y divide-line">
            {macs.map((m) => {
              const c = clients.find((x) => x.mac === m);
              return (
                <li key={m} class="flex min-h-9 items-center gap-3 py-1">
                  <span class="min-w-0 flex-1 truncate">
                    {c ? displayName(c) : m.slice(3)}
                    {c && <span class="ml-2 font-mono text-xs text-muted">{addressOf(c)}</span>}
                  </span>
                  <Button variant="ghost" aria-label={`Remove ${c ? displayName(c) : m}`} onClick={() => update({ macs: macs.filter((x) => x !== m) })}>
                    <IconTrash size={14} />
                  </Button>
                </li>
              );
            })}
          </ul>
          {candidates.length > 0 && (
            <select
              class="input"
              aria-label="Add a device that may open ports"
              value=""
              onChange={(e) => e.currentTarget.value && update({ macs: [...macs, e.currentTarget.value] })}
            >
              <option value="">Add a device…</option>
              {candidates.map((c) => (
                <option key={c.mac} value={c.mac}>
                  {displayName(c)} ({networkLabel(c.network!)})
                </option>
              ))}
            </select>
          )}
          <p class="text-xs text-muted">Each one gets a fixed address, so its permission stays with it.</p>
        </div>
      )}
      {changed && mode !== 'custom' && (
        <div class="mt-2 flex justify-end">
          <Button variant="primary" disabled={apply.busy} onClick={save}>
            Apply
          </Button>
        </div>
      )}
    </div>
  );
}
