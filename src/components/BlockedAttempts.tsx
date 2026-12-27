import { Link } from 'wouter-preact';
import { useMemo } from 'preact/hooks';
import { useBlocked } from '../api/blocked';
import type { UciConfig } from '../api/types';
import { getSession } from '../api/ubus';
import { useApply } from '../api/useApply';
import type { Place } from '../model/access';
import { agoLabel, BLOCKED_CAPACITY, endLabel, groupAttempts, parseBlocked, watchOn, watchOps, type AttemptGroup, type End } from '../model/blocked';
import { displayName, type Client } from '../model/clients';
import { networkLabel, type Subnet } from '../model/network';
import { IconBlock } from './icons';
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
  // A device's name opens its panel: that is where it can be blocked.
  return e.kind === 'device' ? (
    <Link href={`/clients/${e.client.mac}`} class="font-medium hover:underline">
      {endLabel(e)}
    </Link>
  ) : (
    <span class="font-medium">{endLabel(e)}</span>
  );
}

function Row({ g }: { g: AttemptGroup }) {
  return (
    <li class="flex items-start gap-3 px-5 py-2.5">
      <IconBlock size={15} class="mt-0.5 shrink-0 text-muted" />
      <span class="min-w-0 flex-1">
        <Who e={g.from} /> tried to reach <Who e={g.to} />
        <span class="block text-xs text-muted">
          {g.services.slice(0, 3).join(', ')}
          {g.services.length > 3 && ` and ${g.services.length - 3} more`} · last {agoLabel(g.agoS)}
        </span>
      </span>
      <span class="shrink-0 tabular-nums font-medium" title="Refused attempts, retries included">
        {g.count.toLocaleString()}×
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
  const full = attempts.length >= BLOCKED_CAPACITY - 8;
  const shown = focus ? groups.filter((g) => touches(g.from, focus) || touches(g.to, focus)) : groups;
  const limit = compact ? 5 : 12;
  const where = focus ? focusName(focus, clients) : undefined;

  let body;
  if (!on) {
    body = (
      <div class={compact ? '' : 'px-5 py-4'}>
        <p class="text-muted">
          The firewall can keep a list of the connections it refuses between your networks and to the router: which device
          tried to reach what, and how often. It lets you notice a device that keeps trying things it has no reason to. (An
          empty list does not prove a group is walled off: the Access Map above is where to check that.)
        </p>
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
            <Row key={g.key} g={g} />
          ))}
        </ul>
        {shown.length > limit && <p class="px-5 py-2 text-xs text-muted">And {shown.length - limit} more.</p>}
        {full && (
          <p class="px-5 py-2 text-xs text-warn">
            The list is full: one device tried a great many things, and newer attempts are not being added. Stop counting and
            start again to clear it.
          </p>
        )}
        {q.data.partial && <p class="px-5 py-2 text-xs text-muted">Only the first part of the list could be read.</p>}
        {!compact && (
          <p class="border-t border-line px-5 py-3 text-xs text-muted">
            Refused attempts, retries included. A few are normal: gadgets look around for other devices by themselves. Many
            tries at file sharing, remote desktop or the router’s sign-in from a device with no reason for them are worth a
            look: click the device to open it, where you can block it. An entry is kept for a week after its last try. Not on
            this list: devices talking within one network, and anything the firewall drops without an answer. The list starts
            over when the router or its firewall restarts.
          </p>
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
