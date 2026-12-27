import { useState } from 'preact/hooks';
import { useQueries } from '@tanstack/react-query';
import { deviceKeys, fetchDeviceRadios, useManagedDevices, useUci } from '../../api/queries';
import { getSession } from '../../api/ubus';
import { lookAlikes, type LookAlike } from '../../model/lookalike';
import type { Neighbor } from '../../model/rf';
import { BAND_LABEL, normalizeWifi } from '../../model/wifi';
import { IconWarning } from '../../components/icons';
import { Button, Card } from '../../components/ui';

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

export function useLookAlikes(neighbors: Neighbor[], gatewayBssids: string[]): { found: LookAlike[]; dismiss: (bssid: string) => void } {
  const wireless = useUci('wireless').data;
  const ours = wireless ? normalizeWifi(wireless).wlans.map((w) => ({ ssid: w.ssid, security: w.security })) : [];
  const [mine, setMine] = useState(loadMine);
  const first = lookAlikes(neighbors, ours, gatewayBssids, mine);
  const aps = useManagedDevices(false).data ?? [];
  const radios = useQueries({
    queries: aps
      .filter((d) => d.online)
      .map((d) => ({ queryKey: deviceKeys.radios(d.mac), queryFn: () => fetchDeviceRadios(d.mac), enabled: first.length > 0, staleTime: 60_000, retry: false })),
  });
  const apBssids = radios.flatMap((q) => q.data?.map((r) => r.info.bssid).filter((b): b is string => !!b) ?? []);
  const found = first.length ? lookAlikes(neighbors, ours, [...gatewayBssids, ...apBssids], mine) : first;
  return {
    found,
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

export function LookAlikesCard({ found, dismiss }: { found: LookAlike[]; dismiss: (bssid: string) => void }) {
  if (!found.length) return null;
  return (
    <Card title="Look-Alike WiFi" icon={<IconWarning size={15} />} flush>
      <p class="px-5 pt-3 text-muted">
        Someone nearby broadcasts the name of your WiFi from a radio that is not this router's or one of your access
        points'. Phones join a name they know by themselves, so a copy can see what they send. If it is yours (a repeater or
        another router netui does not manage), mark it.
      </p>
      <ul class="mt-2 divide-y divide-line border-t border-line">
        {found.map((l) => (
          <li key={l.neighbor.bssid} class="flex flex-wrap items-center gap-3 px-5 py-2.5">
            <span class="min-w-0 flex-1">
              <span class="font-medium">{l.ssid}</span>{' '}
              <span class="font-mono text-xs text-muted">{l.neighbor.bssid}</span>
              <span class={`block text-xs ${l.weaker ? 'text-bad' : 'text-muted'}`}>
                {BAND_LABEL[l.neighbor.band]}, channel {l.neighbor.channel}, {l.neighbor.signal} dBm, {l.neighbor.security}
                {l.weaker && ': easier to join than yours. Do not use it; if it stays, change your WiFi name.'}
              </span>
            </span>
            {!getSession()?.readOnly && <Button onClick={() => dismiss(l.neighbor.bssid)}>It’s Mine</Button>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
