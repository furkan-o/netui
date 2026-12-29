import { useMemo } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import type { UciConfig } from '../../api/types';
import { placeKey } from '../../model/access';
import { useAccessContext } from '../../model/accessHooks';
import type { Client } from '../../model/clients';
import { internetExposure } from '../../model/exposure';
import type { Subnet } from '../../model/network';
import { AccessNotices, NotOnMap, type AccessTabLink } from './AccessMapTab';
import { ExposureCard } from './ExposureCard';

/**
 * Everything the internet can reach on this router and behind it, for the
 * whole router at once: a page of its own, next to the Access Map (which is
 * about one network or device). A line opens that device on the map.
 */
export function InternetTab({
  fw,
  subnets,
  clients,
  uiZone,
  onTab,
}: {
  fw: UciConfig;
  subnets: Subnet[];
  clients: Client[];
  uiZone?: string;
  onTab: (t: AccessTabLink) => void;
}) {
  const [, navigate] = useLocation();
  const { ctx, staged, exposure, accessPoint } = useAccessContext({ fw, subnets, clients, uiZone });
  const open = useMemo(() => internetExposure(ctx), [ctx]);
  return (
    <div class="space-y-4">
      <AccessNotices staged={staged} accessPoint={accessPoint} />
      <ExposureCard
        items={open}
        onFocus={(p) => (p.kind === 'router' ? onTab('policies') : navigate(`/settings/security/access/${encodeURIComponent(placeKey(p))}`))}
        onTab={onTab}
        behindNat={!!exposure && exposure.scope !== 'public'}
      />
      <NotOnMap ctx={ctx} what="list" />
    </div>
  );
}
