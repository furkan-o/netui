import { useMemo, useState } from 'preact/hooks';
import { usePackages } from '../../api/packages';
import type { UciConfig } from '../../api/types';
import { useApply } from '../../api/useApply';
import { getSession } from '../../api/ubus';
import { dev, net, pathBetween, type Level, type Path, type Place } from '../../model/access';
import { useAccessContext } from '../../model/accessHooks';
import { displayName, type Client } from '../../model/clients';
import { networkLabel, type Subnet } from '../../model/network';
import { zoneOfNetwork } from '../../model/policy';
import {
  discoveryFor,
  discoveryOf,
  partyLabel,
  planShare,
  removeShareOps,
  sharesOf,
  syncDiscoveryOps,
  VERB_ORDER,
  VERBS,
  type Party,
  type ShareContext,
  type ShareVerb,
} from '../../model/sharing';
import { IconBlock, IconCheckCircle, IconTrash } from '../../components/icons';
import { AddonMissing } from '../../components/InstallAddon';
import { Banner, Button, Card, Empty, Field, Pill, cx } from '../../components/ui';
import { PLAN } from './shared';

// Plain-language sharing between networks: "can this reach that?" (answered
// by the Access Map's model) and "<who> can <verb> <what>" (model/sharing.ts),
// with the discovery relay that lets apps find what was shared.

const encode = (p: Party) => (p.kind === 'network' ? `net:${p.network}` : `dev:${p.mac ?? p.ip}`);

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
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Group[];
}) {
  return (
    <Field label={label} stacked>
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

/** The answer in one sentence; the Access Map's reasons follow it. */
function lead(p: Path, from: string, to: string): string {
  switch (p.level) {
    case 'same':
      return `${from} and ${to} are on the same network.`;
    case 'all':
      return `${from} can reach everything on ${to}.`;
    case 'some':
      return `${from} can reach ${to} in part: ${p.label}.`;
    case 'none':
      return p.held ? `${from} cannot reach ${to} right now.` : `${from} cannot start connections to ${to}.`;
    default:
      return `netui cannot tell whether ${from} can reach ${to}.`;
  }
}

function ReachCheck({
  ctx,
  share,
  options,
  onFix,
}: {
  ctx: ReturnType<typeof useAccessContext>['ctx'];
  share: ShareContext;
  options: Group[];
  onFix: (src: Party, dest: Party, verb: ShareVerb) => void;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const src = decode(from);
  const dest = decode(to);
  const a = src && dest ? placeOf(src) : undefined;
  const b = src && dest ? placeOf(dest) : undefined;
  const path = a && b && from !== to ? pathBetween(a, b, ctx) : undefined;
  const answer = path && ANSWER[path.level];
  const fixable = !!path && (path.level === 'none' || path.level === 'some') && !path.held;

  return (
    <Card title="Can this reach that?">
      <p class="text-muted">
        Pick two devices or networks to see whether the first can open connections to the second, and why. Replies
        always get back.
      </p>
      <div class="mt-2 grid gap-x-4 sm:grid-cols-2">
        <PartySelect label="From" value={from} onChange={setFrom} options={options} />
        <PartySelect label="To" value={to} onChange={setTo} options={options} />
      </div>
      {path && answer && (
        <div
          role="status"
          class={cx('mt-3 rounded-xl border px-4 py-3', answer.tone === 'ok' ? 'border-ok' : answer.tone === 'bad' ? 'border-bad' : 'border-line')}
        >
          <div class="flex items-start gap-3">
            <span class={cx('mt-0.5', answer.tone === 'ok' ? 'text-ok' : answer.tone === 'bad' ? 'text-bad' : 'text-warn')}>
              {answer.tone === 'ok' ? <IconCheckCircle size={18} /> : <IconBlock size={18} />}
            </span>
            <div class="min-w-0 flex-1">
              <p>
                <Pill tone={answer.tone}>{answer.label}</Pill>{' '}
                <span class="ml-1">{lead(path, partyLabel(src!, share), partyLabel(dest!, share))}</span>
              </p>
              {path.why.length > 0 && (
                <ul class="mt-2 list-disc space-y-1 pl-5 text-muted">
                  {path.why.slice(0, 4).map((w) => (
                    <li key={w.text}>{w.text}</li>
                  ))}
                </ul>
              )}
              {fixable && !getSession()?.readOnly && (
                <div class="mt-3 flex flex-wrap gap-2">
                  {VERB_ORDER.map((v) => (
                    <Button key={v} onClick={() => onFix(src!, dest!, v)}>
                      Let {partyLabel(src!, share)} {VERBS[v].phrase.replace(/ (to|on)$/, '')}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

interface Draft {
  src: string;
  verb: ShareVerb;
  dest: string;
}

function Sentence({ text }: { text: string }) {
  return <span class="font-medium">{text}</span>;
}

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
  const { ctx: access } = useAccessContext({ fw, subnets, clients, uiZone });
  const share = useMemo<ShareContext>(() => ({ fw, dhcp, subnets, clients }), [fw, dhcp, subnets, clients]);
  const options = useMemo(() => groups(subnets, clients, fw), [subnets, clients, fw]);
  const shares = useMemo(() => sharesOf(fw, subnets), [fw, subnets]);
  const packages = usePackages();
  // Unknown (no netui.packages, a viewer): treat as not installed, but do not offer it.
  const relay = !!packages.data?.addons.discovery?.installed;
  const [draft, setDraft] = useState<Draft>({ src: '', verb: 'cast', dest: '' });

  const src = decode(draft.src);
  const dest = decode(draft.dest);
  const plan = src && dest ? planShare({ verb: draft.verb, src, dest }, share, relay) : undefined;
  const a = src && placeOf(src);
  const b = dest && placeOf(dest);
  const already = a && b ? pathBetween(a, b, access) : undefined;
  const redundant = !!already && (already.level === 'all' || already.level === 'same');

  const wanted = useMemo(() => discoveryFor(shares, share), [shares, share]);
  const outOfStep = relay && !sameDiscovery(discoveryOf(fw), wanted);
  const needsRelay = shares.some((s) => s.enabled && s.verb !== 'all');

  const add = () => {
    if (!plan?.ok) return;
    void apply.start(plan.ops, { ...PLAN, onConfirmed: () => setDraft((d) => ({ ...d, src: '', dest: '' })) });
  };

  return (
    <div class="space-y-4">
      <ReachCheck
        ctx={access}
        share={share}
        options={options}
        onFix={(s, d, verb) => {
          setDraft({ src: encode(s), verb, dest: encode(d) });
          document.getElementById('share-builder')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        }}
      />

      <Card title="Sharing between networks" flush>
        <p class="px-5 pt-4 text-muted">
          Networks keep to themselves unless their policies say otherwise. Share one device or network with another for
          just what is needed, for example guests casting to the living room TV.
        </p>
        {packages.data && !relay && needsRelay && !readOnly && (
          <div class="px-5 pt-3">
            <AddonMissing addon="discovery">
              Apps find TVs, speakers and printers by name only on their own network. The discovery relay passes those
              names to the networks you share with.
            </AddonMissing>
          </div>
        )}
        {outOfStep && (
          <div class="px-5 pt-3">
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
          <Empty>Nothing is shared yet.</Empty>
        ) : (
          <ul class="mt-3 divide-y divide-line border-t border-line">
            {shares.map((s) => (
              <li key={s.section} class="flex min-h-12 items-center gap-3 px-5 py-2">
                <span class="min-w-0 flex-1">
                  <Sentence text={`${partyLabel(s.src, share)} can ${VERBS[s.verb].phrase} ${partyLabel(s.dest, share)}`} />
                  {!s.enabled && (
                    <span class="ml-2">
                      <Pill>Off</Pill>
                    </span>
                  )}
                </span>
                {!readOnly && (
                  <Button
                    aria-label={`Stop sharing: ${s.name}`}
                    onClick={() => void apply.start(removeShareOps(s, share, relay), PLAN)}
                    disabled={apply.busy}
                  >
                    <IconTrash size={14} /> Stop
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {!readOnly && (
          <div id="share-builder" class="border-t border-line px-5 pt-3 pb-5">
            <h3 class="text-sm font-semibold">Share Something</h3>
            <div class="grid items-end gap-x-3 sm:grid-cols-[1fr_auto_1fr]">
              <PartySelect label="Who" value={draft.src} onChange={(v) => setDraft({ ...draft, src: v })} options={options} />
              <Field label="Can" stacked>
                {(id) => (
                  <select
                    id={id}
                    class="input"
                    value={draft.verb}
                    onChange={(e) => setDraft({ ...draft, verb: e.currentTarget.value as ShareVerb })}
                  >
                    {VERB_ORDER.map((v) => (
                      <option key={v} value={v}>
                        {VERBS[v].phrase}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <PartySelect label="What" value={draft.dest} onChange={(v) => setDraft({ ...draft, dest: v })} options={options} />
            </div>
            <p class="text-xs text-muted">{VERBS[draft.verb].hint}</p>

            {plan && (
              <div class="mt-3 space-y-2">
                {!plan.ok ? (
                  <Banner tone="warn" role="status">
                    {plan.error}
                  </Banner>
                ) : redundant ? (
                  <Banner tone="ok" role="status">
                    Already possible. {already.why[0]?.text}
                  </Banner>
                ) : (
                  <>
                    <p>
                      <Sentence text={plan.sentence} />.
                    </p>
                    {plan.notes.length > 0 && (
                      <ul class="list-disc space-y-1 pl-5 text-xs text-muted">
                        {plan.notes.map((n) => (
                          <li key={n}>{n}</li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            )}
            <div class="mt-3 flex justify-end">
              <Button variant="primary" onClick={add} disabled={apply.busy || !plan?.ok || redundant}>
                Share
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
