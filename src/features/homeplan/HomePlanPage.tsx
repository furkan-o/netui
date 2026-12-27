import { useMemo, useState } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { usePackages } from '../../api/packages';
import { useManagedDevices, useUci } from '../../api/queries';
import type { UciConfig } from '../../api/types';
import { sectionsOfType } from '../../api/uci';
import { getSession } from '../../api/ubus';
import { useApply } from '../../api/useApply';
import type { Purpose } from '../../model/access';
import { displayName, type Client } from '../../model/clients';
import {
  deviceList,
  existingGroup,
  GROUP_ORDER,
  GROUPS,
  newPassword,
  planHome,
  defaultAssign,
  suggestGroup,
  type Assign,
  type GroupKey,
  type HomePlan,
} from '../../model/homePlan';
import { useClients, useNetworks, useSwitch } from '../../model/hooks';
import { networkLabel } from '../../model/network';
import { editView } from '../../model/ports';
import { normalizeWifi, wifiQrPayload } from '../../model/wifi';
import { ClientIcon } from '../../components/ClientIcon';
import { IconCheckCircle } from '../../components/icons';
import { QrCode } from '../../components/QrCode';
import { Banner, Button, Card, Field, Page, Spinner, ToggleRow, cx } from '../../components/ui';

// "Split up my network": groups, devices, WiFi, review, then moving the
// devices (model/homePlan.ts).

const PURPOSE_KEY = 'netui.networkPurposes';
const DONE_KEY = 'netui.homePlanDone';

function savePurposes(add: Record<string, Purpose>) {
  try {
    const saved = JSON.parse(localStorage.getItem(PURPOSE_KEY) ?? '{}') as Record<string, Purpose>;
    // What someone chose on the Access Map stays.
    localStorage.setItem(PURPOSE_KEY, JSON.stringify({ ...add, ...saved }));
  } catch {
    // Private browsing: the Access Map asks again.
  }
}

function loadPurposes(): Record<string, Purpose> {
  try {
    return JSON.parse(localStorage.getItem(PURPOSE_KEY) ?? '{}') as Record<string, Purpose>;
  } catch {
    return {};
  }
}

/** What the last plan asked of the devices, kept while the page reloads after the change. */
interface Done {
  networks: { label: string; network: string; ssid?: string; key?: string }[];
  moves: { label: string; network: string; ssid?: string; wifi: string[]; ports: { name: string; port: string }[]; manual: string[] }[];
}

function loadDone(): Done | null {
  try {
    return JSON.parse(sessionStorage.getItem(DONE_KEY) ?? 'null') as Done | null;
  } catch {
    return null;
  }
}

type Step = 'groups' | 'devices' | 'wifi' | 'review';
const STEPS: { value: Step; label: string }[] = [
  { value: 'groups', label: 'Groups' },
  { value: 'devices', label: 'Devices' },
  { value: 'wifi', label: 'WiFi' },
  { value: 'review', label: 'Review' },
];

function Steps({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.value === step);
  return (
    <ol class="mb-4 flex flex-wrap gap-2 text-xs">
      {STEPS.map((s, i) => (
        <li
          key={s.value}
          class={cx('rounded-full px-3 py-1', i === at ? 'bg-accent text-white' : i < at ? 'bg-subtle text-fg' : 'bg-subtle text-muted')}
          aria-current={i === at ? 'step' : undefined}
        >
          {i + 1}. {s.label}
        </li>
      ))}
    </ol>
  );
}

function MoveCard({ m }: { m: Done['moves'][number] }) {
  return (
    <Card title={`Move to ${m.label}`}>
      <div>
        <ul class="space-y-2">
          {m.wifi.length > 0 && (
            <li>
              <span class="font-medium">WiFi:</span> on {m.wifi.join(', ')}, forget the WiFi it uses now and join{' '}
              {m.ssid ? (
                <>
                  <span class="font-medium">{m.ssid}</span> (the code above signs a phone in; type the password on the rest)
                </>
              ) : (
                <>a WiFi of {networkLabel(m.network)} (none broadcasts from this router: add one under WiFi)</>
              )}
              .
            </li>
          )}
          {m.ports.length > 0 && (
            <li>
              <span class="font-medium">Wired:</span>{' '}
              {m.ports.map((p) => `${p.name} (port ${p.port})`).join(', ')}: their ports are on {networkLabel(m.network)} now. Unplug
              each cable and plug it back in, so the device asks for a new address.
            </li>
          )}
          {m.manual.length > 0 && (
            <li>
              <span class="font-medium">By hand:</span> {m.manual.join(', ')}. Connect {m.manual.length === 1 ? 'it' : 'each'} to{' '}
              {m.ssid ? `the ${m.ssid} WiFi or ` : ''}a port set to {m.label} (
              <Link href="/settings/ports" class="text-accent hover:underline">
                Ports
              </Link>
              ): netui moves a port only when one device alone is on it.
            </li>
          )}
        </ul>
      </div>
    </Card>
  );
}

function DoneView({ done, onFinish }: { done: Done; onFinish: () => void }) {
  return (
    <div class="space-y-4">
      <Banner tone="ok" role="status">
        Your networks are set up. Now move the devices: until they join their new network, they stay where they were.
      </Banner>
      <div class="grid gap-4 lg:grid-cols-2">
        {done.networks
          .filter((n) => n.ssid && n.key)
          .map((n) => (
            <Card key={n.network} title={n.label}>
              <div class="flex flex-wrap items-center gap-4">
                <QrCode value={wifiQrPayload({ ssid: n.ssid!, security: 'sae-mixed', key: n.key!, hidden: false })} size={144} label={`Join ${n.ssid}`} />
                <div class="min-w-0">
                  <div class="text-xs text-muted">WiFi</div>
                  <div class="font-medium break-all">{n.ssid}</div>
                  <div class="mt-2 text-xs text-muted">Password</div>
                  <div class="font-mono break-all">{n.key}</div>
                </div>
              </div>
            </Card>
          ))}
      </div>
      {done.moves.map((m) => (
        <MoveCard key={m.network} m={m} />
      ))}
      <div class="flex flex-wrap justify-end gap-2">
        <Link href="/settings/security/access" class="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 font-medium hover:bg-hover">
          See It on the Access Map
        </Link>
        <Button variant="primary" onClick={onFinish}>
          Finish
        </Button>
      </div>
    </div>
  );
}

export function HomePlanPage() {
  const { subnets, network, dhcp, firewall } = useNetworks();
  const { clients } = useClients();
  const { sw: shown } = useSwitch();
  const sw = shown && editView(shown);
  const wireless = useUci('wireless');
  const aps = useManagedDevices(false).data ?? [];
  const relay = !!usePackages().data?.addons.discovery?.installed;
  const apply = useApply();
  const readOnly = !!getSession()?.readOnly;

  const [step, setStep] = useState<Step>('groups');
  const [done, setDone] = useState<Done | null>(loadDone);
  const purposes = useMemo(loadPurposes, []);
  const net = network.data;
  const existing = useMemo(() => {
    const out: Partial<Record<GroupKey, string>> = {};
    if (net) for (const k of GROUP_ORDER) {
      const e = existingGroup(k, net, purposes);
      if (e) out[k] = e;
    }
    return out;
  }, [net, purposes]);

  const devices = useMemo(
    () => clients.filter((c) => !c.block?.enabled && suggestGroup(c) !== undefined).sort((a, b) => displayName(a).localeCompare(displayName(b))),
    [clients],
  );
  const hasCameras = devices.some((c) => suggestGroup(c) === 'cameras');
  const [chosen, setChosen] = useState<Set<GroupKey> | null>(null);
  const groups = chosen ?? new Set<GroupKey>(['smart', 'guests', ...(hasCameras ? (['cameras'] as const) : [])]);
  const [assign, setAssign] = useState<Record<string, Assign>>({});
  const targets: Exclude<Assign, 'stay'>[] = ['family', ...GROUP_ORDER.filter((k) => groups.has(k) || existing[k])];
  const assigned = (c: Client): Assign => {
    const a = assign[c.mac];
    if (a && (a === 'stay' || targets.includes(a))) return a;
    const s = defaultAssign(c, existing)!;
    return s === 'stay' || targets.includes(s) ? s : c.network && c.network !== 'lan' ? 'stay' : 'family';
  };

  const wifi = useMemo(() => (wireless.data ? normalizeWifi(wireless.data) : undefined), [wireless.data]);
  const mainSsid = wifi?.wlans.find((w) => w.network.includes('lan'))?.ssid;
  const [ssidBase, setSsidBase] = useState<string | null>(null);
  const base = ssidBase ?? mainSsid ?? 'Home';
  const [keys, setKeys] = useState<Partial<Record<GroupKey, string>>>(() => Object.fromEntries(GROUP_ORDER.map((k) => [k, newPassword()])));
  const [approval, setApproval] = useState(false);
  const [counting, setCounting] = useState(true);
  const [movePorts, setMovePorts] = useState(true);

  const create = GROUP_ORDER.filter((k) => groups.has(k) && !existing[k]);
  const radios = wireless.data ? sectionsOfType(wireless.data, 'wifi-device').map((s) => s['.name']).filter((r) => !r.startsWith('netui_aps_')) : [];
  const plan: HomePlan | undefined =
    sw && net && firewall.data
      ? planHome({
          create,
          existing,
          assign: Object.fromEntries(devices.map((c) => [c.mac, assigned(c)])),
          ssidBase: base,
          keys,
          approval,
          counting,
          relay,
          movePorts,
          sw,
          network: net,
          firewall: firewall.data,
          wireless: wireless.data as UciConfig | undefined,
          dhcp: dhcp.data,
          subnets,
          clients,
          radios,
          aps: aps.map((d) => d.mac),
        })
      : undefined;

  const finish = () => {
    sessionStorage.removeItem(DONE_KEY);
    setDone(null);
    setStep('groups');
  };

  const run = () => {
    if (!plan?.ok) return;
    const label = (n: string) => Object.values(GROUPS).find((g) => g.name === n || existing[g.key] === n)?.label ?? networkLabel(n);
    // A network that was already there: its WiFi as it is, for the code and the moves.
    const own = (n: string) => wifi?.wlans.find((w) => w.enabled && w.network.includes(n) && w.ssid);
    const networks = plan.networks.map((n) => {
      const w = n.created ? undefined : own(n.network);
      return { label: label(n.network), network: n.network, ssid: n.ssid ?? w?.ssid, key: n.key_ ?? (w?.key || undefined) };
    });
    const result: Done = {
      networks: networks.filter((n) => plan.networks.find((p) => p.network === n.network)?.created || plan.moves.some((m) => m.network === n.network)),
      moves: plan.moves.map((m) => ({
        label: m.key === 'family' ? `Main (${networkLabel('lan')})` : label(m.network),
        network: m.network,
        ssid: networks.find((n) => n.network === m.network)?.ssid ?? (m.network === 'lan' ? own('lan')?.ssid : undefined),
        wifi: m.wifi.map(displayName),
        ports: m.ports.map((p) => ({ name: displayName(p.client), port: p.port })),
        manual: m.manual.map(displayName),
      })),
    };
    void apply.start(plan.ops, {
      disruptive: true,
      returnTo: '/settings/networks/plan',
      onConfirmed: () => {
        savePurposes(plan.purposes);
        try {
          sessionStorage.setItem(DONE_KEY, JSON.stringify(result));
        } catch {
          // The page shows it once.
        }
        setDone(result);
      },
    });
  };

  // No wireless config at all (a router without WiFi): no radios, not loading.
  const loading = !sw || !net || !firewall.data || wireless.isPending;
  return (
    <Page title="Split Up My Network" subtitle="Keep guests, gadgets and cameras apart from your own devices, in a few steps">
      {done ? (
        <DoneView done={done} onFinish={finish} />
      ) : loading ? (
        <div class="flex justify-center py-10">
          <Spinner />
        </div>
      ) : readOnly ? (
        <Banner role="status">Only an administrator can change the networks.</Banner>
      ) : sw.unsupported ? (
        <Banner tone="warn" role="status">
          This router’s ports are set up in a way netui cannot change, so netui cannot add networks here.
        </Banner>
      ) : (
        <>
          <Steps step={step} />
          {step === 'groups' && (
            <Card title="Which Groups Do You Want?">
              <p class="text-muted">
                Your own phones and computers stay on your main network ({networkLabel('lan')}). Each group you pick gets a
                network and WiFi of its own, with the right walls around it.
              </p>
              <div class="mt-3 divide-y divide-line">
                {GROUP_ORDER.map((k) => (
                  <ToggleRow
                    key={k}
                    label={GROUPS[k].label}
                    hint={existing[k] ? `Already there: ${networkLabel(existing[k]!)}. ${GROUPS[k].description}` : GROUPS[k].description}
                    checked={groups.has(k) || !!existing[k]}
                    disabled={!!existing[k]}
                    onChange={(v) => {
                      const next = new Set(groups);
                      if (v) next.add(k);
                      else next.delete(k);
                      setChosen(next);
                    }}
                  />
                ))}
              </div>
              <div class="mt-3 flex justify-end">
                <Button variant="primary" disabled={targets.length < 2} onClick={() => setStep('devices')}>
                  Next
                </Button>
              </div>
            </Card>
          )}

          {step === 'devices' && (
            <Card title="Where Does Each Device Go?" flush>
              <p class="px-5 pt-4 text-muted">
                netui guessed from each device's name and maker. Change any that are wrong. Devices that are not here yet can
                join the right WiFi later.
              </p>
              <ul class="mt-3 divide-y divide-line border-t border-line">
                {devices.map((c) => (
                  <li key={c.mac} class="flex min-h-12 items-center gap-3 px-5 py-2">
                    <ClientIcon c={c} />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate font-medium">{displayName(c)}</span>
                      <span class="block text-xs text-muted">
                        {c.wireless ? 'WiFi' : c.wired ? `Wired, ${c.wired.port}` : 'Away'} · now on {c.network ? networkLabel(c.network) : 'no network'}
                      </span>
                    </span>
                    <select
                      class="input w-40"
                      aria-label={`Group for ${displayName(c)}`}
                      value={assigned(c)}
                      onChange={(e) => setAssign({ ...assign, [c.mac]: e.currentTarget.value as Assign })}
                    >
                      {c.network && c.network !== 'lan' && !targets.some((t) => t !== 'family' && existing[t] === c.network) && (
                        <option value="stay">Leave on {networkLabel(c.network)}</option>
                      )}
                      {targets.map((t) => (
                        <option key={t} value={t}>
                          {t === 'family' ? `Main (${networkLabel('lan')})` : GROUPS[t].label}
                        </option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
              <div class="flex justify-between border-t border-line px-5 py-3">
                <Button onClick={() => setStep('groups')}>Back</Button>
                <Button variant="primary" onClick={() => setStep('wifi')}>
                  Next
                </Button>
              </div>
            </Card>
          )}

          {step === 'wifi' && (
            <Card title="WiFi and Extras">
              {create.length > 0 && radios.length > 0 && (
                <>
                  <Field label="WiFi names start with" stacked hint={`For example "${base} ${GROUPS[create[0]!].label}".`}>
                    {(id) => <input id={id} class="input" value={base} onInput={(e) => setSsidBase(e.currentTarget.value)} />}
                  </Field>
                  {create.map((k) => (
                    <Field key={k} label={`${GROUPS[k].label} WiFi password`} stacked>
                      {(id) => (
                        <input id={id} class="input font-mono" value={keys[k] ?? ''} onInput={(e) => setKeys({ ...keys, [k]: e.currentTarget.value })} />
                      )}
                    </Field>
                  ))}
                </>
              )}
              {create.length > 0 && radios.length === 0 && (
                <p class="text-muted">This router has no WiFi: the new networks reach access points and the ports you give them.</p>
              )}
              <div class="mt-2 divide-y divide-line">
                <ToggleRow
                  label="Move wired devices with their port"
                  hint="A device alone on one of this router's ports gets its port moved to its group. Plug its cable in again afterwards."
                  checked={movePorts}
                  onChange={setMovePorts}
                />
                <ToggleRow
                  label="New devices wait for approval"
                  hint={`A device new to ${networkLabel('lan')} gets no internet until you approve it. Everything here now is approved.`}
                  checked={approval}
                  onChange={setApproval}
                />
                <ToggleRow
                  label="Count blocked attempts"
                  hint="See which device tried to reach what it may not, for the last week (Access Map)."
                  checked={counting}
                  onChange={setCounting}
                />
              </div>
              {!relay && create.some((k) => GROUPS[k].familyReaches) && (
                <p class="mt-2 text-xs text-muted">
                  Casting to a TV or speaker in another group needs the discovery relay, so apps find it by name. Install it from
                  Sharing under{' '}
                  <Link href="/settings/security/sharing" class="text-accent hover:underline">
                    Firewall & Security
                  </Link>{' '}
                  before you go on, or afterwards.
                </p>
              )}
              <div class="mt-3 flex justify-between">
                <Button onClick={() => setStep('devices')}>Back</Button>
                <Button variant="primary" onClick={() => setStep('review')}>
                  Next
                </Button>
              </div>
            </Card>
          )}

          {step === 'review' && plan && (
            <Card title="Review">
              {!plan.ok ? (
                <Banner tone="warn" role="alert">
                  {plan.error}
                </Banner>
              ) : (
                <ul class="space-y-2">
                  {plan.networks
                    .filter((n) => n.created)
                    .map((n) => (
                      <li key={n.network} class="flex gap-2">
                        <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                        <span>
                          <span class="font-medium">{GROUPS[n.key].label}</span>: a new network ({n.address}/24, VLAN {n.vid})
                          {n.ssid ? `, WiFi "${n.ssid}"` : ''}. {GROUPS[n.key].description}
                        </span>
                      </li>
                    ))}
                  {plan.moves.map((m) => (
                    <li key={m.network} class="flex gap-2">
                      <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                      <span>
                        To {m.key === 'family' ? `your main network (${networkLabel('lan')})` : `${GROUPS[m.key].label} (${networkLabel(m.network)})`}:{' '}
                        {deviceList([...m.wifi, ...m.ports.map((p) => p.client), ...m.manual])}.
                      </span>
                    </li>
                  ))}
                  {approval && (
                    <li class="flex gap-2">
                      <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                      New devices on {networkLabel('lan')} wait for approval.
                    </li>
                  )}
                  {counting && (
                    <li class="flex gap-2">
                      <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                      Blocked attempts are counted.
                    </li>
                  )}
                </ul>
              )}
              <p class="mt-3 text-xs text-muted">
                Nothing changes until you confirm the next screen. WiFi restarts once, so devices drop off for a moment. If this
                page cannot reach the router afterwards, the router undoes everything by itself.
              </p>
              <div class="mt-3 flex justify-between">
                <Button onClick={() => setStep('wifi')}>Back</Button>
                <Button variant="primary" disabled={!plan.ok || apply.busy || (!create.length && !(plan.ok && plan.moves.length))} onClick={run}>
                  Set It Up
                </Button>
              </div>
            </Card>
          )}
        </>
      )}
    </Page>
  );
}
