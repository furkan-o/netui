// Shared fw4 evaluation helpers used across access, policy, health, and firewall models.

import type { UciConfig, UciSection } from '../api/types';
import { bool, list, sectionsOfType } from '../api/uci';

/** fw4 accepts any prefix of a target or policy name ("ACC", "rej"). */
export function fw4Verdict(v: string | undefined): 'accept' | 'block' | undefined {
  const t = (v ?? '').toUpperCase();
  if (!t) return undefined;
  if ('ACCEPT'.startsWith(t)) return 'accept';
  if ('REJECT'.startsWith(t) || 'DROP'.startsWith(t)) return 'block';
  return undefined;
}

/** Enabled fw4 firewall zones. */
export function enabledZones(fw: UciConfig): UciSection[] {
  return sectionsOfType(fw, 'zone').filter((z) => bool(z.enabled, true));
}

/** Parse a UCI `proto` option the way fw4's parse_protocol reads it (supports negation and numeric aliases). */
export function fw4Protocols(v: unknown): { tcpUdp: string[]; other: string[]; negated: boolean } {
  const included = new Set<string>();
  const excluded = new Set<string>();
  const other: string[] = [];
  let negated = false;
  const words = list(v).flatMap((w) => w.toLowerCase().split(/[\s,]+/)).filter(Boolean);
  for (let w of words.length ? words : ['tcp', 'udp']) {
    const isNot = w.startsWith('!');
    if (isNot) {
      negated = true;
      w = w.slice(1);
    }
    const target = isNot ? excluded : included;
    if (w === 'all' || w === 'any' || w === '*' || w === 'tcpudp') ['tcp', 'udp'].forEach((p) => target.add(p));
    else if (w === 'tcp' || w === '6') target.add('tcp');
    else if (w === 'udp' || w === '17') target.add('udp');
    else if (!isNot) other.push(w);
  }
  const tcpUdp =
    included.size > 0
      ? ['tcp', 'udp'].filter((p) => included.has(p) && !excluded.has(p))
      : negated
        ? ['tcp', 'udp'].filter((p) => !excluded.has(p))
        : [];
  return { tcpUdp, other, negated };
}

/** Subtract `covered` integer intervals from `base` intervals. */
export function subtractIntervals(base: [number, number][], covered: [number, number][]): [number, number][] {
  let left = base;
  for (const [a, b] of covered) {
    left = left.flatMap(([x, y]) => {
      if (b < x || a > y) return [[x, y] as [number, number]];
      const keep: [number, number][] = [];
      if (x < a) keep.push([x, a - 1]);
      if (y > b) keep.push([b + 1, y]);
      return keep;
    });
  }
  return left;
}
