import { useMemo, useState } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { usePackages } from '../../api/packages';
import { useManagedDevices, useUci } from '../../api/queries';
import type { UciConfig } from '../../api/types';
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
  groupSsid,
  isCamera,
  suggestGroup,
  type Assign,
  type GroupKey,
  type HomePlan,
} from '../../model/homePlan';
import { useClients, useNetworks, useSwitch } from '../../model/hooks';
import { attachedSubnets, networkLabel } from '../../model/network';
import { editView } from '../../model/ports';
import { syncDiscoveryOps } from '../../model/sharing';
import { normalizeWifi, wifiQrPayload } from '../../model/wifi';
import { ClientIcon } from '../../components/ClientIcon';
import { IconCheckCircle } from '../../components/icons';
import { QrCode } from '../../components/QrCode';
import { AddonMissing } from '../../components/InstallAddon';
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
  /** The main network reaches a group now, and the discovery relay was not installed. */
  needsRelay?: boolean;
  networks: { label: string; network: string; ssid?: string; key?: string }[];
  moves: { label: string; network: string; ssid?: string; wifi: string[]; ports: { name: string; port: string }[]; manual: string[]; away?: string[] }[];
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
      <ul class="space-y-3">
        {m.wifi.length > 0 && (
          <li>
            <span class="font-medium">On WiFi: {m.wifi.join(', ')}.</span>{' '}
            {m.ssid ? (
              <>
                On each one, open its WiFi settings, choose <span class="font-medium">{m.ssid}</span> and type that WiFi’s password
                (shown above; a phone can scan the square code instead). If it keeps going back to the old WiFi, tell it to forget
                the old one.
              </>
            ) : (
              <>
                {m.label} has no WiFi from this router yet. Add one under{' '}
                <Link href="/settings/wifi" class="text-accent hover:underline">
                  WiFi
                </Link>
                , then join it on each device.
              </>
            )}
          </li>
        )}
        {m.ports.length > 0 && (
          <li>
            <span class="font-medium">On a cable: {m.ports.map((p) => `${p.name} (router port ${p.port})`).join(', ')}.</span> Their
            ports belong to {m.label} now. Pull each cable out and push it back in, so the device asks for its new address.
          </li>
        )}
        {m.manual.length > 0 && (
          <li>
            <span class="font-medium">On a cable, not moved: {m.manual.join(', ')}.</span>{' '}
            {m.manual.length === 1 ? 'It shares' : 'They share'} a router port with other devices (through a switch or another
            box), so netui left the port alone. Plug {m.manual.length === 1 ? 'it' : 'each'} into a router port of its own, then
            set that port to {m.label} under{' '}
            <Link href="/settings/ports" class="text-accent hover:underline">
              Ports
            </Link>
            {m.ssid ? `, or join ${m.ssid} if it has WiFi` : ''}.
          </li>
        )}
        {!!m.away?.length && (
          <li>
            <span class="font-medium">Not here right now: {m.away.join(', ')}.</span>{' '}
            {m.ssid
              ? `When ${m.away.length === 1 ? 'it is' : 'they are'} back, join ${m.ssid} on ${m.away.length === 1 ? 'it' : 'each'}, the same way.`
              : `When ${m.away.length === 1 ? 'it is' : 'they are'} back, connect ${m.away.length === 1 ? 'it' : 'them'} to ${m.label}.`}
          </li>
        )}
      </ul>
    </Card>
  );
}

function DoneView({ done, relay, sync, onFinish }: { done: Done; relay: boolean; sync?: () => void; onFinish: () => void }) {
  const moving = done.moves.some((m) => m.wifi.length || m.ports.length || m.manual.length || m.away?.length);
  return (
    <div class="space-y-4">
      <Banner tone="ok" role="status">
        {moving
          ? 'Your networks are ready. One thing is left, and only you can do it: move the devices. Until a device joins its new network, it stays where it was and nothing changes for it.'
          : 'Your networks are ready.'}
      </Banner>
      {done.needsRelay && !relay && (
        <Card title="Casting and Finding Gadgets">
          <AddonMissing addon="discovery">
            Apps look for TVs, speakers and printers only on their own network, so your phone will not find a TV once it is in
            another group. The Discovery Relay add-on passes their names on. Install it, and this page offers the last step.
          </AddonMissing>
        </Card>
      )}
      {relay && sync && (
        <Card title="Casting and Finding Gadgets">
          <div class="flex flex-wrap items-center gap-4">
            <p class="min-w-0 flex-1 text-muted">
              The Discovery Relay is installed but does not pass names between your new groups yet. One more change switches
              that on, so your phone finds TVs and speakers in the other groups.
            </p>
            <Button variant="primary" onClick={sync}>
              Let Apps Find Them
            </Button>
          </div>
        </Card>
      )}
      <div class="grid gap-4 lg:grid-cols-2">
        {done.networks
          .filter((n) => n.ssid && n.key)
          .map((n) => (
            <Card key={n.network} title={`${n.label} WiFi`}>
              <div class="flex flex-wrap items-center gap-4">
                <QrCode value={wifiQrPayload({ ssid: n.ssid!, security: 'sae-mixed', key: n.key!, hidden: false })} size={144} label={`Join ${n.ssid}`} />
                <div class="min-w-0">
                  <div class="text-xs text-muted">WiFi name</div>
                  <div class="font-medium break-all">{n.ssid}</div>
                  <div class="mt-2 text-xs text-muted">Password</div>
                  <div class="font-mono break-all">{n.key}</div>
                  <div class="mt-2 text-xs text-muted">Point a phone’s camera at the code to join.</div>
                </div>
              </div>
            </Card>
          ))}
      </div>
      {done.moves.map((m) => (
        <MoveCard key={m.network} m={m} />
      ))}
      <p class="text-xs text-muted">
        The WiFi names and passwords are also under{' '}
        <Link href="/settings/wifi" class="text-accent hover:underline">
          WiFi
        </Link>
        . To go back to how it was, open{' '}
        <Link href="/settings/history" class="text-accent hover:underline">
          Change History
        </Link>{' '}
        and undo this change.
      </p>
      <div class="flex flex-wrap justify-end gap-2">
        <Link href="/settings/security/access" class="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 font-medium hover:bg-hover">
          See Who Can Reach What
        </Link>
        <Button variant="primary" onClick={onFinish}>
          Done
        </Button>
      </div>
    </div>
  );
}

export function HomePlanPage() {
  const { subnets, network, dhcp, firewall, ifaces } = useNetworks();
  const { clients } = useClients();
  const { sw: shown } = useSwitch();
  const sw = shown && editView(shown);
  const wireless = useUci('wireless');
  const aps = useManagedDevices(false).data ?? [];
  const packages = usePackages().data;
  const relay = !!packages?.addons.discovery?.installed;
  // hostapd's basic build starts no network that has BSS transition on.
  const basicWifi = packages?.addons.mesh?.installed === false;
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
  // (Cameras is never switched on for you: most cameras need the internet, which that group takes away.)
  const [chosen, setChosen] = useState<Set<GroupKey> | null>(null);
  const groups = chosen ?? new Set<GroupKey>(['smart', 'guests']);
  const [assign, setAssign] = useState<Record<string, Assign>>({});
  const targets: Exclude<Assign, 'stay'>[] = ['family', ...GROUP_ORDER.filter((k) => groups.has(k) || existing[k])];
  const netOf = (t: Assign): string | undefined => (t === 'stay' ? undefined : t === 'family' ? 'lan' : (existing[t] ?? GROUPS[t].name));
  const assigned = (c: Client): Assign => {
    const a = assign[c.mac];
    if (a && (a === 'stay' || targets.includes(a))) return a;
    return defaultAssign(c, existing, targets)!;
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
  // This router's radios the new WiFi goes on: the ones that are on (all of them
  // when every one is off, as on a fresh install), without 6 GHz (WPA3 only).
  const own = (wifi?.radios ?? []).filter((r) => !r.apsOnly && r.band !== '6g');
  const radios = (own.some((r) => r.enabled) ? own.filter((r) => r.enabled) : own).map((r) => r.section);
  const attached = useMemo(() => attachedSubnets(subnets, ifaces.data), [subnets, ifaces.data]);
  const input = (ports: boolean) =>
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
          movePorts: ports,
          sw,
          network: net,
          firewall: firewall.data,
          wireless: wireless.data as UciConfig | undefined,
          dhcp: dhcp.data,
          subnets,
          clients,
          radios,
          basicWifi,
          attached,
          ssids: wifi?.wlans.map((w) => w.ssid) ?? [],
          aps: aps.map((d) => d.mac),
        })
      : undefined;
  const plan: HomePlan | undefined = input(movePorts);
  // Wired devices that would move with their port, whether or not that is switched on.
  const withPorts = input(true);
  const portMoves = withPorts?.ok ? withPorts.moves.flatMap((m) => m.ports.map((x) => ({ ...x, to: m.key }))) : [];
  const groupLabel = (k: GroupKey | 'family') => (k === 'family' ? `your main network (${networkLabel('lan')})` : GROUPS[k].label);
  // A group the main network reaches (to control a TV, watch a camera): apps there need the relay to find things.
  const reaches = GROUP_ORDER.some((k) => GROUPS[k].familyReaches && (groups.has(k) || existing[k]));

  // The relay installed after the groups were made: its part of the change is still to do.
  const relaySync = useMemo(
    () => (relay && firewall.data ? syncDiscoveryOps({ fw: firewall.data, dhcp: dhcp.data, subnets, clients }) : []),
    [relay, firewall.data, dhcp.data, subnets, clients],
  );
  const finish = () => {
    sessionStorage.removeItem(DONE_KEY);
    setDone(null);
    setStep('groups');
  };

  const run = () => {
    if (!plan?.ok) return;
    const label = (n: string) => Object.values(GROUPS).find((g) => g.name === n || existing[g.key] === n)?.label ?? networkLabel(n);
    // A network that was already there: its WiFi as it is, for the code and the moves.
    const wlanOf = (n: string) => wifi?.wlans.find((w) => w.enabled && w.network.includes(n) && w.ssid);
    const networks = plan.networks.map((n) => {
      const w = n.created ? undefined : wlanOf(n.network);
      return { label: label(n.network), network: n.network, ssid: n.ssid ?? w?.ssid, key: n.key_ ?? (w?.key || undefined) };
    });
    const result: Done = {
      needsRelay: reaches && !relay,
      networks: networks.filter((n) => plan.networks.find((p) => p.network === n.network)?.created || plan.moves.some((m) => m.network === n.network)),
      moves: plan.moves.map((m) => ({
        label: m.key === 'family' ? `Main (${networkLabel('lan')})` : label(m.network),
        network: m.network,
        ssid: networks.find((n) => n.network === m.network)?.ssid ?? (m.network === 'lan' ? wlanOf('lan')?.ssid : undefined),
        wifi: m.wifi.map(displayName),
        ports: m.ports.map((p) => ({ name: displayName(p.client), port: p.port })),
        manual: m.manual.map(displayName),
        away: m.away.map(displayName),
      })),
    };
    if (!plan.ops.length) {
      // Nothing to change on the router: only devices to move.
      setDone(result);
      return;
    }
    const made = plan.networks.filter((n) => n.created);
    const reached = plan.reached.map((k) => GROUPS[k].label);
    const summary = [
      ...made.map((n) => `${GROUPS[n.key].label}: a new network${n.ssid ? `, with the WiFi “${n.ssid}”` : ''}, walled off from your other networks.`),
      ...(reached.length ? [`Your main network can reach ${reached.join(' and ')}; ${reached.length === 1 ? 'it' : 'they'} cannot reach your main network.`] : []),
      ...plan.moves.flatMap((m) => m.ports.map((x) => `Router port ${x.port} (${displayName(x.client)}) goes to ${groupLabel(m.key)}.`)),
      ...(relay && reaches ? ['The Discovery Relay passes the names of TVs, speakers and printers between these networks.'] : []),
      ...(approval ? [`New devices on ${networkLabel('lan')} wait for your approval. Every device netui knows now is approved: the list of addresses below.`] : []),
      ...(counting ? ['The firewall counts the connections it refuses. netui’s firewall script does this (the same one that does speed limits).'] : []),
      ...(made.some((n) => n.ssid) ? ['WiFi restarts once: every device drops off for about half a minute.'] : []),
      'No device moves by itself.',
    ];
    void apply.start(plan.ops, {
      summary,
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
        <DoneView
          done={done}
          relay={relay}
          sync={relaySync.length ? () => void apply.start(relaySync, { returnTo: '/settings/networks/plan', summary: ['The Discovery Relay starts passing the names of TVs, speakers and printers between the networks you share with.'] }) : undefined}
          onFinish={finish}
        />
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
                Your own phones and computers stay where they are, on your main network ({networkLabel('lan')}). Each group you
                switch on gets a network and a WiFi of its own, walled off the way its description says. Nothing changes until the
                last step.
              </p>
              <div class="mt-3 divide-y divide-line">
                {GROUP_ORDER.map((k) => (
                  <ToggleRow
                    key={k}
                    label={GROUPS[k].label}
                    hint={
                      existing[k]
                        ? `You already have this: your ${networkLabel(existing[k]!)} network. netui uses it as ${GROUPS[k].label}${GROUPS[k].familyReaches ? ' and makes sure your main network can reach it' : ' as it is'}.`
                        : GROUPS[k].description
                    }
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
                netui guessed from each device’s name and maker. Change any that are wrong: you know your devices better. Nothing
                moves yet; the last page tells you how to move each one.
              </p>
              <ul class="mt-3 divide-y divide-line border-t border-line">
                {devices.map((c) => {
                  const to = assigned(c);
                  const note =
                    to === 'cameras'
                      ? 'No internet there: a camera that needs its maker’s app will stop working.'
                      : isCamera(c) && targets.includes('cameras')
                        ? 'A camera. Only watched at home, or recording to a box at home? Then Cameras keeps it off the internet.'
                        : c.via && to !== 'stay' && netOf(to) !== c.network
                        ? `Connected through ${c.via.name}: it moves only when that box moves, or when it joins another WiFi itself.`
                        : undefined;
                  return (
                    <li key={c.mac} class="flex min-h-12 items-center gap-3 px-5 py-2">
                      <ClientIcon c={c} />
                      <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">{displayName(c)}</span>
                        <span class="block text-xs text-muted">
                          {c.wireless ? 'On WiFi' : c.wired ? `On a cable (port ${c.wired.port})` : 'Away right now'}
                          {c.network ? ` · now on ${networkLabel(c.network)}` : ''}
                        </span>
                        {note && <span class="block text-xs text-warn">{note}</span>}
                      </span>
                      <select
                        class="input w-44"
                        aria-label={`Group for ${displayName(c)}`}
                        value={to}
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
                  );
                })}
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
            <div class="space-y-4">
              {create.length > 0 && (
                <Card title="WiFi for the New Groups">
                  {radios.length > 0 ? (
                    <>
                      <Field
                        label="WiFi names start with"
                        stacked
                        hint={`The new WiFi will be called: ${create.map((k) => `“${groupSsid(base, GROUPS[k].label)}”`).join(', ')}.`}
                      >
                        {(id) => <input id={id} class="input" value={base} onInput={(e) => setSsidBase(e.currentTarget.value)} />}
                      </Field>
                      {create.map((k) => (
                        <Field key={k} label={`${GROUPS[k].label} WiFi password`} stacked>
                          {(id) => (
                            <input id={id} class="input font-mono" value={keys[k] ?? ''} onInput={(e) => setKeys({ ...keys, [k]: e.currentTarget.value })} />
                          )}
                        </Field>
                      ))}
                      <p class="text-xs text-muted">
                        The passwords were made up for you; change them if you like (8 characters or more). You get them again on the
                        last page, each with a code a phone can scan.
                      </p>
                    </>
                  ) : (
                    <p class="text-muted">This router has no WiFi: the new networks reach access points and the cable ports you give them.</p>
                  )}
                </Card>
              )}

              {reaches && packages && !relay && (
                <Card title="Casting and Finding Gadgets">
                  <AddonMissing addon="discovery">
                    Apps look for TVs, speakers and printers only on their own network. Once a TV is in another group, your phone can
                    still reach it but will not find it, unless the Discovery Relay add-on (0.4 MB) passes its name on. Install it
                    now so casting keeps working. It covers what most phones and computers use; a few TVs and streaming boxes are
                    found another way and may still need their address typed in.
                  </AddonMissing>
                </Card>
              )}

              <Card title="Extras">
                <div class="divide-y divide-line">
                  {portMoves.length > 0 && (
                    <ToggleRow
                      label="Move wired devices with their cable port"
                      hint={`${portMoves.map((x) => `${displayName(x.client)} (router port ${x.port}) goes to ${groupLabel(x.to)}`).join('; ')}. Afterwards pull each cable out and push it back in. Anything else plugged into the same port through a switch moves along.`}
                      checked={movePorts}
                      onChange={setMovePorts}
                    />
                  )}
                  <ToggleRow
                    label="New devices wait for approval"
                    hint={`A device that joins ${networkLabel('lan')} for the first time gets no internet until you approve it (from a device that is already approved). Every device netui knows now is approved.`}
                    checked={approval}
                    onChange={setApproval}
                  />
                  <ToggleRow
                    label="Count blocked attempts"
                    hint="Keeps a list of which device tried to reach something it may not, for the last week. You find it on the Access Map."
                    checked={counting}
                    onChange={setCounting}
                  />
                </div>
                <div class="mt-3 flex justify-between">
                  <Button onClick={() => setStep('devices')}>Back</Button>
                  <Button variant="primary" onClick={() => setStep('review')}>
                    Next
                  </Button>
                </div>
              </Card>
            </div>
          )}

          {step === 'review' && plan && (
            <Card title="Review">
              {!plan.ok ? (
                <Banner tone="warn" role="alert">
                  {plan.error}
                </Banner>
              ) : (
                <div class="space-y-4">
                  {plan.networks.some((n) => n.created) && (
                    <div>
                      <h3 class="text-sm font-semibold">New Networks</h3>
                      <ul class="mt-1 space-y-2">
                        {plan.networks
                          .filter((n) => n.created)
                          .map((n) => (
                            <li key={n.network} class="flex gap-2">
                              <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                              <span>
                                <span class="font-medium">{GROUPS[n.key].label}</span>
                                {n.ssid ? `, with the WiFi “${n.ssid}”` : ''}. {GROUPS[n.key].description}
                                <span class="block text-xs text-muted">
                                  Addresses {n.address?.replace(/\.\d+$/, '.x')}, VLAN {n.vid}
                                </span>
                              </span>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                  {plan.moves.length > 0 && (
                    <div>
                      <h3 class="text-sm font-semibold">Devices You Will Move Afterwards</h3>
                      <ul class="mt-1 space-y-2">
                        {plan.moves.map((m) => (
                          <li key={m.network} class="flex gap-2">
                            <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                            <span>
                              To {m.key === 'family' ? `your main network (${networkLabel('lan')})` : `${GROUPS[m.key].label}${existing[m.key] ? ` (your ${networkLabel(m.network)} network)` : ''}`}:{' '}
                              {deviceList([...m.wifi, ...m.ports.map((p) => p.client), ...m.manual, ...m.away])}.
                            </span>
                          </li>
                        ))}
                      </ul>
                      <p class="mt-1 text-xs text-muted">
                        Devices do not move by themselves: the next page says what to do with each one. Until then they stay where
                        they are and keep working.
                      </p>
                    </div>
                  )}
                  <div>
                    <h3 class="text-sm font-semibold">Also</h3>
                    <ul class="mt-1 space-y-2">
                      {plan.reached.length > 0 && (
                        <li class="flex gap-2">
                          <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                          <span>
                            Devices on your main network can reach {plan.reached.map((k) => GROUPS[k].label).join(' and ')}, so you can
                            control and watch them; not the other way around. You can change that under Sharing.
                          </span>
                        </li>
                      )}
                      {aps.length > 0 && create.length > 0 && (
                        <li class="flex gap-2">
                          <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                          Your access points get the new networks and their WiFi too, right after the change.
                        </li>
                      )}
                      {reaches && (
                        <li class="flex gap-2">
                          <IconCheckCircle size={16} class={cx('mt-0.5 shrink-0', relay ? 'text-ok' : 'text-warn')} />
                          <span>
                            {relay
                              ? 'The discovery relay passes the names of TVs, speakers and printers on to your main network, so apps find them.'
                              : 'The discovery relay is not installed: apps on your main network will not find TVs and speakers in the other groups by themselves. You can install it on the previous step, or later under Sharing.'}
                          </span>
                        </li>
                      )}
                      {approval && (
                        <li class="flex gap-2">
                          <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                          New devices on {networkLabel('lan')} wait for your approval.
                        </li>
                      )}
                      {counting && (
                        <li class="flex gap-2">
                          <IconCheckCircle size={16} class="mt-0.5 shrink-0 text-ok" />
                          Blocked attempts are counted.
                        </li>
                      )}
                    </ul>
                  </div>
                </div>
              )}
              <p class="mt-4 text-xs text-muted">
                Next you see every setting that changes, and nothing happens until you confirm there. WiFi then restarts once: every
                device drops off for about half a minute and comes back. If this page cannot reach the router afterwards, the router
                puts everything back by itself. Later you can undo it under Change History.
              </p>
              <div class="mt-3 flex justify-between">
                <Button onClick={() => setStep('wifi')}>Back</Button>
                <Button variant="primary" disabled={!plan.ok || apply.busy || (!plan.ops.length && !plan.moves.length)} onClick={run}>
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
