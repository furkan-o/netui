import { Link } from 'wouter-preact';
import { useUci } from '../../api/queries';
import { placeKey, type Path, type Place } from '../../model/access';
import { exposureReason, type ExposureItem } from '../../model/exposure';
import { normalizeUpnp } from '../../model/upnp';
import { upnpPermissions } from '../../model/upnpPerm';
import { IconGlobe, IconNetwork, IconRouter, IconServer } from '../../components/icons';
import { More } from '../../components/Reach';
import { Card, Empty, Pill } from '../../components/ui';

// "Open to the Internet" (its own tab): everything the internet can reach, from
// the Access Map's own paths (model/exposure.ts). A row opens the map on it.

/** Where an opening is closed: the port forwards, the device's own requests (UPnP), or the rule that opens it. */
function closeAt(p: Path): { label: string; tab?: 'forwards' | 'rules' | 'policies'; href?: string }[] {
  const out: { label: string; tab?: 'forwards' | 'rules' | 'policies'; href?: string }[] = [];
  if (p.forwards.some((f) => !f.upnp)) out.push({ label: 'Close a port forward under Port Forwarding', tab: 'forwards' });
  if (p.forwards.some((f) => f.upnp)) out.push({ label: 'Opened by the device itself: see UPnP', href: '/settings/internet' });
  if (out.length) return out;
  // Open by the zones' policy, not by a rule: there is nothing about it under Traffic Rules.
  return p.decided === 'policy' && p.base === 'allow' ? [{ label: 'Change it under Policies', tab: 'policies' }] : [{ label: 'Change it under Traffic Rules', tab: 'rules' }];
}

function icon(i: ExposureItem) {
  return i.place.kind === 'router' ? <IconRouter size={16} /> : i.place.kind === 'device' ? <IconServer size={16} /> : <IconNetwork size={16} />;
}

export function ExposureCard({
  items,
  onFocus,
  onTab,
  behindNat,
}: {
  items: ExposureItem[];
  onFocus: (p: Place) => void;
  onTab: (t: 'forwards' | 'rules' | 'policies') => void;
  behindNat?: boolean;
}) {
  const upnpd = useUci('upnpd').data;
  const upnp = upnpd ? normalizeUpnp(upnpd) : undefined;
  const anyoneOpens = !!upnp?.enabled && !!upnpd && upnpPermissions(upnpd).everyone;

  return (
    <Card title="Open to the Internet" icon={<IconGlobe size={15} />} flush>
      <div class="px-5 pt-3">
        <More label="How this list is made">
          <p>
            Everything on any of your networks that the internet can start a connection to, read from the firewall’s settings and
            the ports devices opened for themselves. It is not a test from outside.
          </p>
          {behindNat && (
            <p>
              This router’s internet address is shared or behind another router: what is listed here reaches only as far as that
              router lets it.
            </p>
          )}
        </More>
      </div>
      {items.length === 0 ? (
        <Empty>Nothing on your network can be reached from the internet. Replies to what your devices ask for still get back.</Empty>
      ) : (
        <ul class="divide-y divide-line">
          {items.map((i) => (
            <li key={placeKey(i.place)} class="pb-2">
              <button type="button" class="flex w-full items-start gap-3 px-5 pt-2.5 pb-1 text-left hover:bg-hover" onClick={() => onFocus(i.place)}>
                <span class="mt-0.5 shrink-0 text-muted">{icon(i)}</span>
                <span class="min-w-0 flex-1">
                  <span class="font-medium">{i.title}</span> <span class="text-xs text-muted">{i.what}</span>
                  <span class="block truncate text-xs text-muted" title={exposureReason(i.path)}>
                    {exposureReason(i.path)}
                  </span>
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
