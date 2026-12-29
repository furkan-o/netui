import { Link } from 'wouter-preact';
import { useMemo } from 'preact/hooks';
import { useBlocked } from '../api/blocked';
import type { UciConfig } from '../api/types';
import { getSession } from '../api/ubus';
import { useApply } from '../api/useApply';
import type { Place } from '../model/access';
import { agoLabel, blockedFull, groupAttempts, parseBlocked, watchOn, watchOps, type AttemptGroup, type End } from '../model/blocked';
import { displayName, type Client } from '../model/clients';
import { networkLabel, type Subnet } from '../model/network';
import { ClientIcon } from './ClientIcon';
import { IconBlock, IconRouter } from './icons';
import { CountBar, End as EndBox, More, ReachLine } from './Reach';
import { Button, Card, Empty } from './ui';

// What the firewall refused, by who tried what (model/blocked.ts): proof that
// keeping networks apart works, and a sign of a device poking around.

const touches = (e: End, focus: Place) =>
  focus.kind === 'device' ? e.kind === 'device' && e.client.mac === focus.mac : focus.kind === 'network' ? e.kind !== 'router' && e.network === focus.network : focus.kind === 'router' ? e.kind === 'router' : false;

function focusName(focus: Place, clients: Client[]): string {
  if (focus.kind === 'network') return networkLabel(focus.network);
  if (focus.kind === 'device') {
    const c = clients.find((x) => x.mac === focus.mac);
    return c ? displayName(c) : focus.mac;
  }
  return 'this router';
}

function Who({ e }: { e: End }) {
  const box = (
    <EndBox
      icon={e.kind === 'device' ? <ClientIcon c={e.client} size={15} /> : e.kind === 'router' ? <IconRouter size={15} /> : undefined}
      title={e.label}
      sub={e.kind !== 'router' && e.network ? networkLabel(e.network) : undefined}
    />
  );
  // A device opens its panel: that is where it can be blocked.
  return e.kind === 'device' ? (
    <Link href={`/clients/${e.client.mac}`} class="min-w-0 hover:opacity-80" aria-label={`Open ${e.label}`}>
      {box}
    </Link>
  ) : (
    box
  );
}

function Row({ g, max }: { g: AttemptGroup; max: number }) {
  return (
    <li class="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-5 py-2.5">
      <ReachLine class="min-w-0 flex-1" from={<Who e={g.from} />} to={<Who e={g.to} />} kind="none" label={g.services.slice(0, 2).join(', ') + (g.services.length > 2 ? ` +${g.services.length - 2}` : '')} />
      <span class="flex shrink-0 flex-col items-end gap-1" title="Refused attempts, retries included">
        <span class="font-medium tabular-nums">
          {g.count.toLocaleString()}× <span class="font-normal text-muted">· {agoLabel(g.agoS)}</span>
        </span>
        <CountBar value={g.count} max={max} />
      </span>
    </li>
  );
}

/**
 * The card. With `focus`, only attempts from or to that network or device.
 * `compact`: inside a device panel (no card, fewer rows).
 */
export function BlockedAttempts({
  fw,
  subnets,
  clients,
  focus,
  compact,
}: {
  fw: UciConfig;
  subnets: Subnet[];
  clients: Client[];
  focus?: Place;
  compact?: boolean;
}) {
  const apply = useApply();
  const readOnly = !!getSession()?.readOnly;
  const on = watchOn(fw);
  const q = useBlocked(on);
  const attempts = useMemo(() => (q.data ? parseBlocked(q.data) : []), [q.data]);
  const groups = useMemo(() => groupAttempts(attempts, clients, subnets), [attempts, clients, subnets]);
  const full = useMemo(() => !!q.data && blockedFull(q.data), [q.data]);
  const shown = focus ? groups.filter((g) => touches(g.from, focus) || touches(g.to, focus)) : groups;
  const limit = compact ? 5 : 12;
  const where = focus ? focusName(focus, clients) : undefined;

  let body;
  if (!on) {
    body = (
      <div class={compact ? '' : 'px-5 py-4'}>
        <p class="text-muted">See which device tried to reach something it may not, and how often.</p>
        {!readOnly && (
          <Button class="mt-3" disabled={apply.busy} onClick={() =>
              void apply.start(watchOps(fw, true), {
                summary: ['The firewall starts keeping a list of the connections it refuses.', 'netui’s firewall script does the counting (the same one that does speed limits).'],
              })
            }>
            Start Counting
          </Button>
        )}
      </div>
    );
  } else if (q.isError) {
    body = <Empty>This router's netui cannot count blocked attempts yet. Update netui to see them.</Empty>;
  } else if (q.data && !q.data.on) {
    body = <Empty>Counting starts with the next firewall reload.</Empty>;
  } else if (q.data && shown.length === 0) {
    body = <Empty>{where ? `Nothing to or from ${where} was refused in the last week.` : 'Nothing was refused in the last week.'}</Empty>;
  } else if (q.data) {
    body = (
      <>
        <ul class="divide-y divide-line">
          {shown.slice(0, limit).map((g) => (
            <Row key={g.key} g={g} max={shown[0]?.count ?? 1} />
          ))}
        </ul>
        {shown.length > limit && <p class="px-5 py-2 text-xs text-muted">And {shown.length - limit} more.</p>}
        {full && (
          <p class="px-5 py-2 text-xs text-warn">The list is full: stop counting and start again to clear it.</p>
        )}
        {q.data.partial && <p class="px-5 py-2 text-xs text-muted">Only the first part of the list could be read.</p>}
        {!compact && (
          <More label="About this list" class="border-t border-line px-5 py-2.5">
            <p>
              Refused attempts, retries included. A few are normal: gadgets look around for other devices by themselves. Many
              tries at file sharing, remote desktop or the router’s sign-in from a device with no reason for them are worth a
              look: click the device to open it, where you can block it.
            </p>
            <p>
              An entry is kept for a week after its last try. Not on this list: devices talking within one network, and
              anything the firewall drops without an answer. An empty list does not prove a network is walled off. The list
              starts over when the router or its firewall restarts.
            </p>
          </More>
        )}
      </>
    );
  }
  if (compact) {
    return (
      <div>
        <h3 class="mb-1 text-[15px] font-semibold">Blocked Attempts</h3>
        {body}
      </div>
    );
  }
  return (
    <Card
      title={where ? `Blocked Attempts: ${where}` : 'Blocked Attempts'}
      icon={<IconBlock size={15} />}
      flush
      actions={
        on &&
        !readOnly && (
          <Button class="h-7 px-2.5 text-xs" disabled={apply.busy} onClick={() => void apply.start(watchOps(fw, false))}>
            Stop Counting
          </Button>
        )
      }
    >
      {body}
    </Card>
  );
}
