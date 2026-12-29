import { useState } from 'preact/hooks';
import { useQueries } from '@tanstack/react-query';
import { deviceKeys, fetchDeviceRadios, useManagedDevices, useUci } from '../../api/queries';
import { getSession } from '../../api/ubus';
import { lookAlikes, type LookAlike } from '../../model/lookalike';
import type { Neighbor } from '../../model/rf';
import { BAND_LABEL, normalizeWifi } from '../../model/wifi';
import { IconWarning } from '../../components/icons';
import { More } from '../../components/Reach';
import { Button, Card, Pill } from '../../components/ui';

// Look-alike WiFi after a scan (model/lookalike.ts). Your access points'
// radios count as yours: asked for only when a neighbor uses one of your
// names, so a scan with no match costs no relayed calls.

const KEY = 'netui.lookAlikesMine';

function loadMine(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function useLookAlikes(neighbors: Neighbor[], gatewayBssids: string[]): { found: LookAlike[]; asking: boolean; unread: number; names: string[]; dismiss: (bssid: string) => void } {
  const wireless = useUci('wireless').data;
  // (Only WiFi that is on: a switched-off leftover with a common name would flag every neighbor using it.)
  const ours = wireless ? normalizeWifi(wireless).wlans.filter((w) => w.enabled).map((w) => ({ ssid: w.ssid, security: w.security })) : [];
  const [mine, setMine] = useState(loadMine);
  const first = lookAlikes(neighbors, ours, gatewayBssids, mine);
  const aps = useManagedDevices(false).data ?? [];
  const radios = useQueries({
    queries: aps
      .filter((d) => d.online)
      .map((d) => ({ queryKey: deviceKeys.radios(d.mac), queryFn: () => fetchDeviceRadios(d.mac), enabled: first.length > 0, staleTime: 60_000, retry: false })),
  });
  const apBssids = radios.flatMap((q) => q.data?.map((r) => r.info.bssid).filter((b): b is string => !!b) ?? []);
  // Until every access point has answered, one of them could be the "copy": say nothing yet.
  const waiting = radios.some((q) => q.isPending && q.fetchStatus !== 'idle');
  const found = first.length && !waiting ? lookAlikes(neighbors, ours, [...gatewayBssids, ...apBssids], mine) : [];
  // Access points netui could not ask (off, or not answering): a copy may be one of them.
  const unread = aps.filter((d) => !d.online).length + radios.filter((q) => q.isError).length;
  return {
    found,
    asking: first.length > 0 && waiting,
    unread,
    names: [...new Set(ours.map((w) => w.ssid).filter(Boolean))],
    dismiss: (bssid) => {
      const next = [...mine, bssid.toLowerCase()];
      setMine(next);
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Private browsing: for this page only.
      }
    },
  };
}

export function LookAlikesCard({
  found,
  asking,
  unread,
  dismiss,
  scanned,
  names,
}: {
  found: LookAlike[];
  /** Something uses our name, and the access points are still being asked whether it is theirs. */
  asking: boolean;
  unread: number;
  dismiss: (bssid: string) => void;
  /** Networks the last scan found; undefined before any scan. */
  scanned?: number;
  /** Our WiFi names that were compared. */
  names: string[];
}) {
  if (asking) {
    return (
      <p class="text-xs text-muted" role="status">
        Another radio nearby uses the name of your WiFi. Asking your access points whether it is one of them…
      </p>
    );
  }
  if (!found.length) {
    // After a scan: say that the check ran, and against what.
    return scanned !== undefined && names.length ? (
      <p class="text-xs text-muted">
        No look-alike WiFi: none of the {scanned} networks nearby uses {names.length === 1 ? 'the name' : 'one of the names'}{' '}
        {names.map((n) => `“${n}”`).join(', ')} from a radio that is not yours.
      </p>
    ) : null;
  }
  return (
    <Card title="Look-Alike WiFi" icon={<IconWarning size={15} />} flush>
      <div class="px-5 pt-3">
        <p class="text-muted">Another radio nearby uses the name of your WiFi. Yours? Mark it. Not yours? Do not join it.</p>
        <More class="mt-1" label="What this means">
          <p>
            Often it is a neighbor who picked the same name, or a repeater or access point of yours that netui does not manage. A
            phone does not join a copy that has no password, or another password, by itself, though a person might pick it by
            hand; a copy that uses your password can be joined without anyone noticing.
          </p>
          <p>If it is not yours and it stays, change your WiFi name (and password, if you gave it out). netui checks each time you scan.</p>
          {unread > 0 && (
            <p>
              {unread === 1 ? 'One of your access points' : `${unread} of your access points`} could not be asked for its radios just
              now: a copy listed here may be one of them.
            </p>
          )}
        </More>
      </div>
      <ul class="mt-2 divide-y divide-line border-t border-line">
        {found.map((l) => (
          <li key={l.neighbor.bssid} class="flex flex-wrap items-center gap-3 px-5 py-2.5">
            <span class="min-w-0 flex-1">
              <span class="font-medium">{l.ssid}</span>{' '}
              <span class="font-mono text-xs text-muted">{l.neighbor.bssid}</span>
              <span class="mt-1 flex flex-wrap items-center gap-1.5">
                <Pill>{BAND_LABEL[l.neighbor.band]} · channel {l.neighbor.channel}</Pill>
                <Pill>{l.neighbor.signal} dBm</Pill>
                <Pill tone={l.weaker ? 'warn' : 'neutral'}>{l.neighbor.security === 'Open' ? 'No password' : l.neighbor.security}</Pill>
              </span>
            </span>
            {!getSession()?.readOnly && <Button onClick={() => dismiss(l.neighbor.bssid)}>This Is Mine</Button>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
