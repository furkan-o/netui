// Look-alike WiFi: a neighboring network that broadcasts one of your WiFi
// names from a radio that is not yours. Phones join a known name by
// themselves, so a copy (an "evil twin") can collect what they send,
// especially an open one. Found in the WiFi scan (Insights); a network that
// is yours but that netui does not manage (a repeater, another router) can be
// marked as such.

import type { Neighbor } from './rf';
import type { Security } from './wifi';

export interface LookAlike {
  neighbor: Neighbor;
  ssid: string;
  /** Easier to join than yours: open, WEP or WPA1. */
  weaker: boolean;
}

const bytes = (mac: string) => mac.toLowerCase().split(':').map((b) => parseInt(b, 16));

/**
 * Radios run several networks with BSSIDs a few apart, and many set the
 * locally administered bit on the extra ones: a BSSID that differs from a
 * known one only there and in its last byte (by up to 16) is the same radio.
 */
export function sameRadio(a: string, b: string): boolean {
  const x = bytes(a);
  const y = bytes(b);
  if (x.length !== 6 || y.length !== 6 || x.some(Number.isNaN) || y.some(Number.isNaN)) return false;
  if ((x[0]! | 2) !== (y[0]! | 2)) return false;
  for (let i = 1; i < 5; i++) if (x[i] !== y[i]) return false;
  return Math.abs(x[5]! - y[5]!) <= 16;
}

const WEAK = /^(Open|WEP|WPA)$/;

export function lookAlikes(neighbors: Neighbor[], ours: { ssid: string; security: Security }[], known: string[], dismissed: string[] = []): LookAlike[] {
  const names = new Map(ours.filter((w) => w.ssid).map((w) => [w.ssid, w]));
  const out: LookAlike[] = [];
  const seen = new Set<string>();
  for (const n of neighbors) {
    // (Two of our radios can hear the same one.)
    if (seen.has(n.bssid.toLowerCase())) continue;
    const mine = n.ssid ? names.get(n.ssid) : undefined;
    if (!mine || n.mesh) continue;
    if (dismissed.includes(n.bssid.toLowerCase())) continue;
    if (known.some((k) => sameRadio(k, n.bssid))) continue;
    seen.add(n.bssid.toLowerCase());
    out.push({ neighbor: n, ssid: n.ssid!, weaker: WEAK.test(n.security) && mine.security !== 'none' });
  }
  return out.sort((a, b) => Number(b.weaker) - Number(a.weaker) || b.neighbor.signal - a.neighbor.signal);
}
