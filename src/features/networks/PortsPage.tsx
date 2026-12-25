import { useMemo, useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { useLocation, useParams } from 'wouter-preact';
import type { UciConfig } from '../../api/types';
import { useManagedDevices } from '../../api/queries';
import { useApply } from '../../api/useApply';
import { useNetworks, useSwitch } from '../../model/hooks';
import { currentPlan, editView, switchOps, vlanOf, type PortProfile, type Switch, type SwitchPort } from '../../model/ports';
import { sortDevices } from '../../model/devices';
import { normalizeMac } from '../../lib/mac';
import { IconExternal } from '../../components/icons';
import { Banner, Card, Dot, Empty, LoadError, Page, Segmented, Spinner } from '../../components/ui';
import { vlanLabel } from '../../components/vlanStyle';
import { NetworkLegend, PortEditor, PortPanel, PortTable } from './portParts';

// Ports of this router and of every adopted access point, one device at a
// time. Access points load their part on demand.
const ApPortsView = lazy(() => import('./ApPortsView').then((m) => ({ default: m.ApPortsView })));

const LUCI_DEVICES = '/cgi-bin/luci/admin/network/network';

const UNSUPPORTED: Record<NonNullable<Switch['unsupported']>, string> = {
  swconfig: 'This router has an older switch chip (swconfig), and netui does not edit this chip or this layout. Its VLANs are set up in LuCI.',
  'no-bridge': 'This router has no LAN bridge, so there are no port settings to change here.',
  custom:
    'The LAN bridge has interfaces netui cannot place on a VLAN (made in LuCI or by hand). Port settings are shown read-only; change them in LuCI.',
};

function GatewayPortForm({
  port,
  sw,
  network,
  mgmt,
  readOnly,
  onClose,
}: {
  port: SwitchPort;
  sw: Switch;
  network: UciConfig;
  /** Why no port of this switch can be changed here. */
  readOnly?: string;
  /** VLAN of the network this page was loaded from, if it is on the bridge. */
  mgmt?: { vid: number; name: string };
  onClose: () => void;
}) {
  const apply = useApply();
  // The chip's own VLANs are shown (an editor): say "switch", not "bridge".
  const chip = sw.chip?.edit ? sw.chip.name : undefined;
  const planFor = (next: PortProfile) => {
    const plan = currentPlan(sw);
    plan.profiles[port.name] = next;
    return plan;
  };
  // This port leaves the network the page was opened over: a device plugged
  // into it keeps its old address until it reconnects.
  const leavesMgmt = (next: PortProfile) => !!mgmt && port.profile.native === mgmt.vid && next.native !== mgmt.vid;
  const movedTo = (next: PortProfile) => (next.native !== undefined ? vlanLabel(sw, next.native) : undefined);
  const reconnectHint = (next: PortProfile) => {
    const to = movedTo(next);
    return to
      ? `If this device is plugged into ${port.name}, unplug its cable and plug it back in so it gets an address on ${to}. If ${to} cannot reach the router, the change is undone.`
      : undefined;
  };
  const warnings = (next: PortProfile) => {
    if (!mgmt) return null;
    if (leavesMgmt(next)) {
      return (
        <div class="pb-2">
          <Banner tone="warn" role="status">
            You reached this page over {mgmt.name}. If this computer is plugged into {port.name},{' '}
            {movedTo(next)
              ? `it moves to ${movedTo(next)}: reconnect its cable after applying.`
              : 'it loses access and the router undoes the change when the safety timer runs out.'}
          </Banner>
        </div>
      );
    }
    if (!Object.values(planFor(next).profiles).some((p) => p.native === mgmt.vid)) {
      return (
        <div class="pb-2">
          <Banner tone="warn" role="status">
            No port will carry {mgmt.name} untagged.
          </Banner>
        </div>
      );
    }
    return null;
  };

  return (
    <PortEditor
      port={port}
      sw={sw}
      vids={sw.vlans.map((v) => v.vid)}
      bridge={chip ?? sw.bridge}
      kind={chip ? 'switch' : 'bridge'}
      details={[[chip ? 'Switch' : 'Bridge', port.role === 'lan' ? (chip ?? sw.bridge) : port.role === 'wan' ? 'Internet uplink' : port.locked ? 'Shared with the internet port' : 'Not in use']]}
      readOnly={
        port.role === 'wan'
          ? 'This port carries the internet connection. Change it under Internet or in LuCI.'
          : (readOnly ?? port.locked)
      }
      warnings={warnings}
      busy={apply.busy}
      onApply={(next) => {
        const hint = leavesMgmt(next) ? reconnectHint(next) : undefined;
        void apply.start(switchOps(sw, planFor(next), network), {
          disruptive: true,
          returnTo: '/settings/ports',
          onConfirmed: onClose,
          ...(hint ? { reconnect: [hint] } : {}),
        });
      }}
      onClose={onClose}
    />
  );
}

function GatewayPorts({
  sw,
  network,
  pending,
  chipError,
  chipUnknown,
}: {
  sw: Switch;
  network: UciConfig | undefined;
  /** An older switch chip not read yet: whether its ports can be changed is not known. */
  pending: boolean;
  /** The chip could not be read. */
  chipError: boolean;
  /** The chip answered without saying what it is (a netui on the router older than this page). */
  chipUnknown: boolean;
}) {
  const { networks } = useNetworks();
  const [selected, setSelected] = useState<string | null>(null);
  const port = sw.ports.find((p) => p.name === selected);
  const toggle = (p: string) => setSelected(p === selected ? null : p);

  const mgmt = useMemo(() => {
    const n = networks?.find((x) => x.address === location.hostname);
    const v = n ? vlanOf(sw, n.id) : undefined;
    return n && v ? { vid: v.vid, name: vlanLabel(sw, v.vid) } : undefined;
  }, [networks, sw]);

  const vids = sw.vlans.map((v) => v.vid);
  // Why nothing can be changed, for the banner and (shorter) for a port's panel.
  const why: { banner?: string; port: string } | undefined = !sw.unsupported
    ? undefined
    : pending
      ? { port: 'Still reading the switch chip.' }
      : chipError
        ? { banner: 'The switch chip could not be read, so its ports are shown read-only for now.', port: 'The switch chip could not be read.' }
        : chipUnknown
          ? {
              banner:
                'netui could not tell which switch chip this router has, so its ports are shown read-only. If netui was just updated, reload this page.',
              port: 'netui could not tell which switch chip this router has.',
            }
          : { banner: UNSUPPORTED[sw.unsupported], port: "This router's switch layout is edited in LuCI." };
  const editor = !!sw.chip?.edit;
  return (
    <>
      {why?.banner && (
        <div class="mb-4">
          <Banner tone="warn" role="status">
            {why.banner}
          </Banner>
        </div>
      )}
      {sw.ports.length === 0 ? (
        <Card>
          <Empty>No ethernet ports found.</Empty>
        </Card>
      ) : (
        <div class="space-y-4">
          <Card
            title={editor ? sw.chip!.name : sw.bridge || 'Ports'}
            actions={
              <span class="text-muted">
                {editor
                  ? sw.vlanFiltering
                    ? `Switch chip · ${sw.vlans.length} VLANs`
                    : 'Switch chip, one network'
                  : sw.vlanFiltering
                    ? `VLAN filtering · ${sw.vlans.length} VLANs`
                    : 'Plain bridge, no VLANs'}
              </span>
            }
          >
            <PortPanel sw={sw} ports={sw.ports} selected={selected} onSelect={toggle} live />
            <NetworkLegend sw={sw} vids={vids} />
          </Card>
          <Card flush>
            <PortTable sw={sw} ports={sw.ports} vids={vids} selected={selected} onSelect={toggle} live />
          </Card>
        </div>
      )}
      {port && network && (
        <GatewayPortForm key={port.name} port={port} sw={sw} network={network} mgmt={mgmt} readOnly={why?.port} onClose={() => setSelected(null)} />
      )}
    </>
  );
}

export function PortsPage() {
  const params = useParams<{ mac?: string }>();
  const [, navigate] = useLocation();
  const { sw, chip, chipPending, chipError, network, error } = useSwitch();
  const managed = useManagedDevices(30_000);
  const devices = useMemo(() => sortDevices(managed.data ?? []), [managed.data]);
  const mac = params.mac ? normalizeMac(params.mac) : undefined;
  const device = devices.find((d) => d.mac === mac);
  const loading = (
    <div class="flex justify-center py-10">
      <Spinner />
    </div>
  );

  return (
    <Page
      title="Ports"
      subtitle="What each port carries: one native network plus any tagged VLANs"
      actions={
        !mac && (
          <a
            href={LUCI_DEVICES}
            target="_blank"
            rel="noreferrer"
            class="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 font-medium hover:bg-hover"
          >
            Devices in LuCI <IconExternal size={14} />
          </a>
        )
      }
    >
      {(devices.length > 0 || mac) && (
        <div class="mb-4 overflow-x-auto">
          <Segmented
            label="Device"
            value={mac ?? 'gateway'}
            onChange={(v) => navigate(v === 'gateway' ? '/settings/ports' : `/settings/ports/${v}`)}
            options={[
              { value: 'gateway', label: 'Gateway' },
              ...devices.map((d) => ({
                value: d.mac,
                label: (
                  <span class="inline-flex items-center gap-1.5">
                    {d.name}
                    {!d.online && <Dot tone="bad" />}
                  </span>
                ),
              })),
            ]}
          />
        </div>
      )}
      <LoadError error={error} />
      {!sw ? (
        loading
      ) : !mac ? (
        <GatewayPorts sw={editView(sw)} network={network.data} pending={chipPending} chipError={chipError} chipUnknown={!!chip?.name && !chip.model} />
      ) : device ? (
        <Suspense fallback={loading}>
          <ApPortsView key={device.mac} device={device} sw={sw} />
        </Suspense>
      ) : managed.isPending ? (
        loading
      ) : (
        <Card>
          <Empty>No adopted access point with that address.</Empty>
        </Card>
      )}
    </Page>
  );
}
