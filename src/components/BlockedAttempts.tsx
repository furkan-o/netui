import { useMemo } from 'preact/hooks';
import { useBlocked } from '../api/blocked';
import type { UciConfig } from '../api/types';
import { getSession } from '../api/ubus';
import { useApply } from '../api/useApply';
import type { Place } from '../model/access';
import { agoLabel, endLabel, groupAttempts, parseBlocked, watchOn, watchOps, type AttemptGroup, type End } from '../model/blocked';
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

function Row({ g }: { g: AttemptGroup }) {
  return (
    <li class="flex items-start gap-3 px-5 py-2.5">
      <IconBlock size={15} class="mt-0.5 shrink-0 text-bad" />
      <span class="min-w-0 flex-1">
        <span class="font-medium">{endLabel(g.from)}</span> tried to reach <span class="font-medium">{endLabel(g.to)}</span>
        <span class="block text-xs text-muted">
          {g.services.slice(0, 3).join(', ')}
          {g.services.length > 3 && ` and ${g.services.length - 3} more`} · last {agoLabel(g.agoS)}
        </span>
      </span>
      <span class="shrink-0 tabular-nums font-medium">{g.count.toLocaleString()}×</span>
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
  const groups = useMemo(() => (q.data ? groupAttempts(parseBlocked(q.data), clients, subnets) : []), [q.data, clients, subnets]);
  const shown = focus ? groups.filter((g) => touches(g.from, focus) || touches(g.to, focus)) : groups;
  const limit = compact ? 5 : 12;
  const where = focus ? focusName(focus, clients) : undefined;

  let body;
  if (!on) {
    body = (
      <div class={compact ? '' : 'px-5 py-4'}>
        <p class="text-muted">
          The firewall can count the connections it refuses between your networks, and to the router: which device tried
          to reach what, and how often, for the last week. It shows that keeping networks apart works, and points out a
          device that pokes around where it should not.
        </p>
        {!readOnly && (
          <Button class="mt-3" disabled={apply.busy} onClick={() => void apply.start(watchOps(fw, true))}>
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
        {q.data.partial && <p class="px-5 py-2 text-xs text-muted">Only the first part of the list could be read.</p>}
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
