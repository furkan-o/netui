// What each network is for (Trusted, Guests, Smart home...), as chosen on the
// Access Map or set by Split Up My Network. Kept in this browser: it only
// picks which checks the Access Map runs, the router knows nothing of it.

import { PURPOSES, type Purpose } from './access';

const KEY = 'netui.networkPurposes';

export function loadPurposes(): Record<string, Purpose> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
    const known = new Set<string>(PURPOSES.map((p) => p.value));
    return Object.fromEntries(Object.entries(saved).filter(([, v]) => known.has(v))) as Record<string, Purpose>;
  } catch {
    return {};
  }
}

export function savePurposes(p: Record<string, Purpose>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
}
