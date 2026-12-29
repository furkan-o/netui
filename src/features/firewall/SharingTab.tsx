import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { usePackages } from '../../api/packages';
import type { UciConfig } from '../../api/types';
import { useApply } from '../../api/useApply';
import { getSession } from '../../api/ubus';
import { dev, net, pathBetween, type Level, type Path, type Place } from '../../model/access';
import { useAccessContext } from '../../model/accessHooks';
import { displayName, frameMac, type Client } from '../../model/clients';
import { networkLabel, type Subnet } from '../../model/network';
import { zoneOfNetwork } from '../../model/policy';
import {
  discoveryFor,
  discoveryOf,
  partyLabel,
  partyNetwork,
  planShare,
  removeShareOps,
  sharesOf,
  syncDiscoveryOps,
  VERB_ORDER,
  VERBS,
  type Party,
  type Share,
  type ShareContext,
  type ShareVerb,
} from '../../model/sharing';
import { withOps } from '../../model/reconnect';
import { ClientIcon } from '../../components/ClientIcon';
import { EdgeLabel, EdgeMark, type EdgeKind } from '../../components/AccessDiagram';
import { IconChevronRight, IconNetwork, IconTrash } from '../../components/icons';
import { Can, CanRow, End, More, ReachLine } from '../../components/Reach';
import { AddonMissing } from '../../components/InstallAddon';
import { Banner, Button, Card, Empty, Field } from '../../components/ui';
import { AddressHoldMark } from './AddressHold';
import { PLAN } from './shared';

// Plain-language sharing between networks: "can this reach that?" (answered
// by the Access Map's model) and "<who> can <verb> <what>" (model/sharing.ts),
// with the discovery relay that lets apps find what was shared.

/** A share's side as a picker value; a device a share names by address is found by it. */
function encode(p: Party, clients: Client[]): string | undefined {
  if (p.kind === 'network') return `net:${p.network}`;
  const c = clients.find((x) => (!!p.mac && (x.mac === p.mac || frameMac(x) === p.mac)) || (!!p.ip && (x.reservation?.ip === p.ip || x.ip === p.ip)));
  return c ? `dev:${c.mac}` : undefined;
}

function decode(v: string): Party | undefined {
  if (v.startsWith('net:')) return { kind: 'network', network: v.slice(4) };
  if (v.startsWith('dev:')) return { kind: 'device', mac: v.slice(4) };
  return undefined;
}

const placeOf = (p: Party): Place | undefined => (p.kind === 'network' ? net(p.network) : p.mac ? dev(p.mac) : undefined);

interface Group {
  network: string;
  devices: Client[];
}

/** Local networks (not the internet) with their connected devices. */
function groups(subnets: Subnet[], clients: Client[], fw: UciConfig): Group[] {
  return subnets
    .filter((s) => {
      const z = zoneOfNetwork(fw, s.network);
      return z && !z.internet;
    })
    .map((s) => ({
      network: s.network,
      devices: clients
        .filter((c) => c.network === s.network && !c.block?.enabled)
        .sort((a, b) => displayName(a).localeCompare(displayName(b))),
    }));
}

function PartySelect({
  label,
  value,
  onChange,
  options,
  share,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Group[];
  share: ShareContext;
}) {
  const p = decode(value);
  const c = p?.kind === 'device' ? share.clients.find((x) => x.mac === p.mac) : undefined;
  const network = p && partyNetwork(p, share);
  return (
    <Field
      label={label}
      stacked
      hint={
        p && (
          <span class="flex items-center gap-1.5">
            {c ? <ClientIcon c={c} size={13} /> : <IconNetwork size={13} />}
            {p.kind === 'network' ? 'Every device' : network ? networkLabel(network) : ''}
          </span>
        )
      }
    >
      {(id) => (
        <select id={id} class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
          <option value="">Choose…</option>
          {options.map((g) => (
            <optgroup key={g.network} label={networkLabel(g.network)}>
              <option value={`net:${g.network}`}>Every device on {networkLabel(g.network)}</option>
              {g.devices.map((c) => (
                <option key={c.mac} value={`dev:${c.mac}`}>
                  {displayName(c)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
    </Field>
  );
}

const ANSWER: Record<Level, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  all: { label: 'Yes', tone: 'ok' },
  same: { label: 'Yes', tone: 'ok' },
  some: { label: 'Partly', tone: 'warn' },
  none: { label: 'No', tone: 'bad' },
  unknown: { label: 'Can’t tell', tone: 'neutral' },
};

/** A rule or share that opens everything, but is written for one address family. */
const WHOLE = /^Everything \((IPv4|IPv6)\)$/;

/** Yes / Partly / No, as people ask it: an IPv4-only "everything" is a yes for a home. */
function verdict(p: Path): { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' } {
  if (p.level === 'some' && WHOLE.test(p.label)) return { label: 'Yes', tone: 'ok' };
  return ANSWER[p.level];
}

/** The answer in one sentence; the Access Map's reasons follow it where they add something. */
function lead(p: Path, from: string, to: string, nets: { from?: string; to?: string }): string {
  switch (p.level) {
    case 'same':
      return `${from} and ${to} are on the same network and connect directly.`;
    case 'all':
      return `${from} can connect to ${to} in every way.`;
    case 'some': {
      const whole = WHOLE.exec(p.label);
      if (whole) {
        return whole[1] === 'IPv4'
          ? `${from} can connect to ${to} in every way (over IPv4, the kind of address home devices use with each other).`
          : `${from} can connect to ${to} in every way, over IPv6 only.`;
      }
      return `${from} can connect to ${to} only for: ${p.label}.`;
    }
    case 'none':
      if (p.held) return `${from} cannot connect to ${to} right now.`;
      return p.decided === 'policy' && nets.from && nets.to
        ? `${from} cannot connect to ${to}: the ${nets.from} network is kept apart from the ${nets.to} network.`
        : `${from} cannot connect to ${to}.`;
    default:
      return `netui cannot tell whether ${from} can connect to ${to}.`;
  }
}

/** A device or network as one end of a line. */
function PartyEnd({ p, share }: { p: Party; share: ShareContext }) {
  const c =
    p.kind === 'device'
      ? share.clients.find((x) => (!!p.mac && (x.mac === p.mac || frameMac(x) === p.mac)) || (!!p.ip && (x.reservation?.ip === p.ip || x.ip === p.ip)))
      : undefined;
  const network = partyNetwork(p, share);
  return (
    <End
      icon={c ? <ClientIcon c={c} size={15} /> : <IconNetwork size={15} />}
      title={partyLabel(p, share)}
      sub={p.kind === 'network' ? 'Every device' : network ? networkLabel(network) : undefined}
    />
  );
}

/** The arrow between the two pickers: the answer, or the share being previewed. Points down where they stack. */
function Arrow({ kind, label, preview }: { kind: EdgeKind; label?: ComponentChildren; preview?: boolean }) {
  const mark = (
    <span class="grid h-7 w-2 place-items-center sm:h-2 sm:w-7">
      <EdgeMark kind={kind} class="rotate-90 sm:rotate-0" />
    </span>
  );
  return (
    <span class="flex flex-col items-center justify-center gap-1 py-1 sm:min-w-44 sm:flex-row sm:pt-10" aria-hidden="true">
      {mark}
      {label && (
        <EdgeLabel kind={kind} selected={preview}>
          {label}
        </EdgeLabel>
      )}
      <span class="flex flex-col items-center sm:flex-row">
        {mark}
        <IconChevronRight size={12} class="-mt-2.5 rotate-90 text-muted sm:mt-0 sm:-ml-1.5 sm:rotate-0" />
      </span>
    </span>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Whether the relay's config matches the shares: it may not after installing it, or when a device moved. */
function sameDiscovery(a: { networks: string[]; services: string[] }, b: { networks: string[]; services: string[] }) {
  const eq = (x: string[], y: string[]) => x.length === y.length && [...x].sort().every((v, i) => v === [...y].sort()[i]);
  return eq(a.networks, b.networks) && eq(a.services, b.services);
}

export function SharingTab({
  fw,
  dhcp,
  subnets,
  clients,
  uiZone,
}: {
  fw: UciConfig;
  dhcp: UciConfig | undefined;
  subnets: Subnet[];
  clients: Client[];
  uiZone?: string;
}) {
  const apply = useApply();
  const readOnly = !!getSession()?.readOnly;
  const { ctx } = useAccessContext({ fw, subnets, clients, uiZone });
  const share = useMemo<ShareContext>(() => ({ fw, dhcp, subnets, clients }), [fw, dhcp, subnets, clients]);
  const options = useMemo(() => groups(subnets, clients, fw), [subnets, clients, fw]);
  const shares = useMemo(() => sharesOf(fw, subnets), [fw, subnets]);
  const packages = usePackages();
  // Unknown (no netui.packages, a viewer): treat as not installed, but do not offer it.
  const relay = !!packages.data?.addons.discovery?.installed;

  // One question, one answer, one action: the pair, and the share being previewed on it.
  const [from, setFromRaw] = useState('');
  const [to, setToRaw] = useState('');
  const [verb, setVerb] = useState<ShareVerb | null>(null);
  const setFrom = (v: string) => (setFromRaw(v), setVerb(null));
  const setTo = (v: string) => (setToRaw(v), setVerb(null));

  const src = decode(from);
  const dest = decode(to);
  const a = src && dest ? placeOf(src) : undefined;
  const b = src && dest ? placeOf(dest) : undefined;
  const path = a && b && from !== to ? pathBetween(a, b, ctx) : undefined;
  const answer = path && verdict(path);
  // A share adds something only where not everything is open yet.
  const fixable = !!path && !path.held && (path.level === 'none' || (path.level === 'some' && !WHOLE.test(path.label)));
  // Blocks win over shares (model/shareOrder.ts): where a rule blocks this pair, a share would change nothing.
  const blocker = useMemo(() => {
    if (!fixable || !path || !a || !b) return undefined;
    const p = planShare({ verb: verb ?? 'all', src: src!, dest: dest! }, share);
    if (!p.ok) return undefined;
    const after = pathBetween(a, b, { ...ctx, fw: withOps(fw, 'firewall', p.ops) });
    if (after.level !== path.level || after.label !== path.label) return undefined;
    return after.why.find((w) => w.tab === 'rules')?.text ?? 'A rule of the firewall blocks this.';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, verb, ctx, share, fixable]);
  const plan = verb && fixable && !blocker ? planShare({ verb, src: src!, dest: dest! }, share, relay) : undefined;
  const preview = !!plan?.ok;

  const netOf = (p: Party | undefined) => {
    const n = p && partyNetwork(p, share);
    return n ? networkLabel(n) : undefined;
  };
  // The plain sentence already says why a pair kept apart by its networks cannot connect.
  const whole = !!path && path.level === 'some' && WHOLE.test(path.label);
  const reasons = !path
    ? []
    : whole
      ? // "Everything" over one kind of address: name what opens it, without the map's "part of the traffic".
        path.why.filter((w) => w.section).map((w) => ({ ...w, text: w.text.replace(/: allows part of the traffic\.$/, '.') }))
      : path.level === 'none' && path.decided === 'policy' && !path.held
        ? path.why.slice(1)
        : path.why;
  const sentence = path ? lead(path, partyLabel(src!, share), partyLabel(dest!, share), { from: netOf(src), to: netOf(dest) }) : '';
  const kind: EdgeKind = !path
    ? 'same'
    : answer?.tone === 'ok'
      ? path.level === 'same'
        ? 'same'
        : 'all'
      : path.level === 'some'
        ? 'some'
        : path.level === 'unknown'
          ? 'unknown'
          : 'none';
  const arrowLabel = !path || !answer ? undefined : answer.tone === 'ok' ? answer.label : path.level === 'some' ? `Only ${path.label}` : path.held ? 'Not now' : answer.label;

  const srcClient = src?.kind === 'device' ? clients.find((c) => c.mac === src.mac) : undefined;
  const srcNet = src && partyNetwork(src, share);
  const pinsAddress = !!plan?.ok && plan.ops.some((o) => o.config === 'dhcp');
  const destClient = dest?.kind === 'device' ? clients.find((c) => c.mac === dest.mac) : undefined;

  const doShare = () => {
    if (!plan?.ok) return;
    void apply.start(plan.ops, { ...PLAN, summary: [`${plan.sentence}.`, ...plan.notes], onConfirmed: () => setVerb(null) });
  };

  // Shared now: a row loads its pair into the card above.
  const wanted = useMemo(() => discoveryFor(shares, share), [shares, share]);
  const outOfStep = relay && !sameDiscovery(discoveryOf(fw), wanted);
  const needsRelay = shares.some((s) => s.enabled);
  const known = useMemo(() => new Set(options.flatMap((g) => [`net:${g.network}`, ...g.devices.map((c) => `dev:${c.mac}`)])), [options]);
  const show = (s: Share) => {
    setFromRaw(encode(s.src, clients)!);
    setToRaw(encode(s.dest, clients)!);
    setVerb(null);
    document.getElementById('reach-check')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div class="space-y-4">
      <div id="reach-check">
        <Card title="Can this reach that?">
          <div class="grid items-start gap-x-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <PartySelect label="From" value={from} onChange={setFrom} options={options} share={share} />
            <Arrow
              kind={preview ? (verb === 'cast' || verb === 'all' ? 'all' : 'some') : kind}
              label={preview ? `${VERBS[verb!].short} · new` : arrowLabel}
              preview={preview}
            />
            <PartySelect label="To" value={to} onChange={setTo} options={options} share={share} />
          </div>

          {path && answer && (
            <div role="status" class="mt-2 space-y-3 border-t border-line pt-3">
              <span class="sr-only">
                {answer.label}. {sentence}
              </span>

              {blocker ? (
                <Banner
                  tone="warn"
                  role="status"
                  actions={
                    <>
                      {verb && <Button onClick={() => setVerb(null)}>Back</Button>}
                      <Link href="/settings/security/rules" class="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3.5 text-[13px] font-medium hover:bg-hover">
                        Traffic Rules
                      </Link>
                    </>
                  }
                >
                  A share cannot open this: a block wins over it. {blocker}
                </Banner>
              ) : !verb ? (
                <>
                  {fixable && !readOnly && (
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-xs text-muted">Let it:</span>
                      {VERB_ORDER.map((v) => (
                        <Button
                          key={v}
                          aria-label={`Let ${partyLabel(src!, share)} ${VERBS[v].phrase.replace(/ (to|on)$/, '')}`}
                          onClick={() => setVerb(v)}
                        >
                          {VERBS[v].short}
                        </Button>
                      ))}
                    </div>
                  )}
                  <More label="Why">
                    <p>{sentence}</p>
                    {reasons.slice(0, 4).map((w) => (
                      <p key={w.text}>{w.text}</p>
                    ))}
                    <p>Read from the firewall’s settings; not a live test.</p>
                  </More>
                </>
              ) : !plan?.ok ? (
                <Banner tone="warn" actions={<Button onClick={() => setVerb(null)}>Back</Button>}>
                  {plan?.error}
                </Banner>
              ) : (
                <>
                  <span class="sr-only">Preview: {plan.sentence}.</span>
                  <CanRow>
                    <Can ok>{cap(VERBS[verb].noun)}</Can>
                    {verb === 'cast' ? (
                      <Can ok="partly" title="Casting needs many kinds of connection, so this opens every port, like “Everything”">
                        Every other connection too
                      </Can>
                    ) : (
                      verb !== 'all' && <Can ok={false}>Anything else</Can>
                    )}
                    <Can ok={relay || verb === 'all' ? true : 'partly'} title={relay ? undefined : 'Takes the Discovery Relay add-on'}>
                      {relay || verb === 'all' ? 'Apps find it' : 'Apps find it: needs the relay'}
                    </Can>
                    {pinsAddress && destClient && <Can ok>Keeps {destClient.ip}</Can>}
                    {srcClient?.randomMac && (
                      <Can ok="partly" title="This device’s private WiFi address can change; the share follows that address">
                        Private WiFi address
                      </Can>
                    )}
                  </CanRow>
                  <More>
                    <p>{VERBS[verb].hint}</p>
                    {plan.notes.map((n) => (
                      <p key={n}>{n}</p>
                    ))}
                    <p>A share works one way: the other side can answer, but cannot start anything itself.</p>
                  </More>
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    {srcClient?.randomMac && srcNet && (
                      <Button class="mr-auto" onClick={() => setFromRaw(`net:${srcNet}`)}>
                        Share With All of {networkLabel(srcNet)}
                      </Button>
                    )}
                    <Button onClick={() => setVerb(null)}>Cancel</Button>
                    <Button variant="primary" onClick={doShare} disabled={apply.busy}>
                      Share
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      </div>

      <Card title="Shared Now" flush>
        {packages.data && !relay && needsRelay && !readOnly && (
          <div class="px-5 pt-4">
            <AddonMissing addon="discovery">
              Shared, but apps will not find it by name yet: that takes the Discovery Relay add-on.
            </AddonMissing>
            <More class="mt-1">
              <p>
                Apps look for TVs, speakers and printers only on their own network. The relay passes those names on. Every network
                that takes part in a share sees the names, in both directions; who can connect is still decided by the firewall.
                A few TVs and streaming boxes are found another way and may still need their address typed in.
              </p>
            </More>
          </div>
        )}
        {outOfStep && (
          <div class="px-5 pt-4">
            <Banner
              role="status"
              actions={
                !readOnly && (
                  <Button disabled={apply.busy} onClick={() => void apply.start(syncDiscoveryOps(share), PLAN)}>
                    Update Relay
                  </Button>
                )
              }
            >
              {wanted.networks.length
                ? `The discovery relay is not passing names for these shares yet (${wanted.networks.map(networkLabel).join(', ')}).`
                : 'The discovery relay still passes names for shares that are gone.'}
            </Banner>
          </div>
        )}
        {shares.length === 0 ? (
          <Empty>Nothing is shared yet. Pick two devices or networks above.</Empty>
        ) : (
          <ul class="mt-3 divide-y divide-line border-t border-line">
            {shares.map((s) => {
              const text = `${partyLabel(s.src, share)} can ${VERBS[s.verb].phrase} ${partyLabel(s.dest, share)}`;
              const f = encode(s.src, clients);
              const t = encode(s.dest, clients);
              // Overridden by a block: say so, the row would claim a way that is not there.
              const pa = f && placeOf(decode(f)!);
              const pb = t && placeOf(decode(t)!);
              const now = s.enabled && pa && pb ? pathBetween(pa, pb, ctx) : undefined;
              const barred = now?.level === 'none' && now.decided === 'rule' && !now.held;
              const line = (
                <ReachLine
                  from={<PartyEnd p={s.src} share={share} />}
                  to={<PartyEnd p={s.dest} share={share} />}
                  kind={s.enabled && !barred ? (s.verb === 'all' || s.verb === 'cast' ? 'all' : 'some') : 'none'}
                  label={!s.enabled ? 'Off' : barred ? 'Blocked by a rule' : VERBS[s.verb].short}
                />
              );
              return (
                <li key={s.section} class="flex min-h-12 flex-wrap items-center gap-3 px-5 py-2">
                  <span class="sr-only">{text}</span>
                  {f && t && known.has(f) && known.has(t) ? (
                    <button
                      type="button"
                      class="-mx-2 min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-subtle"
                      aria-label={`Show ${text} above`}
                      onClick={() => show(s)}
                    >
                      {line}
                    </button>
                  ) : (
                    <span class="min-w-0 flex-1">{line}</span>
                  )}
                  {s.dest.kind === 'device' && s.dest.ip && (
                    <AddressHoldMark ip={s.dest.ip} what="this share" clients={clients} dhcp={dhcp} subnets={subnets} returnTo="/settings/security/sharing" />
                  )}
                  {!readOnly && (
                    <Button
                      aria-label={`Stop sharing: ${text}`}
                      onClick={() => void apply.start(removeShareOps(s, share, relay), PLAN)}
                      disabled={apply.busy}
                    >
                      <IconTrash size={14} /> Stop Sharing
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
