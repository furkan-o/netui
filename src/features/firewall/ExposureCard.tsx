import { useMemo } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { useUci } from '../../api/queries';
import type { AccessContext, Path, Place } from '../../model/access';
import { internetExposure } from '../../model/exposure';
import { normalizeUpnp } from '../../model/upnp';
import { upnpPermissions } from '../../model/upnpPerm';
import { IconGlobe } from '../../components/icons';
import { Card, Empty, Pill } from '../../components/ui';

// "Open to the Internet": everything the internet can reach, from the Access
// Map's own paths (model/exposure.ts). A row focuses the map on it.

/** Where an opening is closed: the port forwards, the device's own requests (UPnP), or the rule that opens it. */
function closeAt(p: Path): { label: string; tab?: 'forwards' | 'rules'; href?: string }[] {
  const out: { label: string; tab?: 'forwards' | 'rules'; href?: string }[] = [];
  if (p.forwards.some((f) => !f.upnp)) out.push({ label: 'Close a port forward under Port Forwarding', tab: 'forwards' });
  if (p.forwards.some((f) => f.upnp)) out.push({ label: 'Opened by the device itself: see UPnP', href: '/settings/internet' });
  return out.length ? out : [{ label: 'Change it under Traffic Rules', tab: 'rules' }];
}

export function ExposureCard({
  ctx,
  onFocus,
  onTab,
  behindNat,
}: {
  ctx: AccessContext;
  onFocus: (p: Place) => void;
  onTab: (t: 'forwards' | 'rules') => void;
  behindNat?: boolean;
}) {
  const items = useMemo(() => internetExposure(ctx), [ctx]);
  const upnpd = useUci('upnpd').data;
  const upnp = upnpd ? normalizeUpnp(upnpd) : undefined;
  const anyoneOpens = !!upnp?.enabled && !!upnpd && upnpPermissions(upnpd).mode !== 'chosen';

  return (
    <Card title="Open to the Internet" icon={<IconGlobe size={15} />} flush>
      <p class="px-5 pt-3 text-muted">
        Everything on any of your networks that the internet can start a connection to. Read from the firewall’s settings and
        the ports devices opened for themselves; it is not a test from outside. Click a line to see it on the map.
      </p>
      {behindNat && (
        <p class="px-5 pt-3 text-xs text-muted">
          This router's internet address is shared or behind another router: what is listed here reaches only as far as that
          router lets it.
        </p>
      )}
      {items.length === 0 ? (
        <Empty>Nothing on your network can be reached from the internet. Replies to what your devices ask for still get back.</Empty>
      ) : (
        <ul class="divide-y divide-line">
          {items.map((i) => (
            <li key={i.title + i.what} class="pb-2">
              <button type="button" class="flex w-full items-start gap-3 px-5 pt-2.5 pb-1 text-left hover:bg-hover" onClick={() => onFocus(i.place)}>
                <span class="min-w-0 flex-1">
                  <span class="font-medium">{i.title}</span> <span class="text-xs text-muted">{i.what}</span>
                  <span class="block text-xs text-muted">{i.path.why[0]?.text}</span>
                </span>
                <span class="flex shrink-0 flex-wrap justify-end gap-1">
                  {i.path.risky.map((r) => (
                    <Pill key={r} tone="bad">
                      {r}
                    </Pill>
                  ))}
                  <Pill tone={i.path.level === 'all' ? 'bad' : 'warn'}>{i.path.label}</Pill>
                </span>
              </button>
              {i.place.kind !== 'router' && (
                <span class="flex flex-wrap gap-x-4 px-5">
                  {closeAt(i.path).map((c) =>
                    c.href ? (
                      <Link key={c.label} href={c.href} class="text-xs text-accent hover:underline">
                        {c.label}
                      </Link>
                    ) : (
                      <button key={c.label} type="button" class="text-xs text-accent hover:underline" onClick={() => onTab(c.tab!)}>
                        {c.label}
                      </button>
                    ),
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {anyoneOpens && (
        <p class="border-t border-line px-5 py-3 text-xs text-muted">
          UPnP is on: any device may ask the router to open more ports for it (listed here while they are open).{' '}
          <Link href="/settings/internet" class="text-accent hover:underline">
            Limit it to chosen devices
          </Link>
          .
        </p>
      )}
    </Card>
  );
}
