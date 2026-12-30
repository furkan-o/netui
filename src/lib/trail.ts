// Recent samples of a value for this tab, for sparklines. Kept across page
// changes (module state), lost on reload; nothing is persisted.

const MAX_TRAILS = 256;
const trails = new Map<string, { at: number; values: number[] }>();

/**
 * Adds `value` once per `at` (a query's dataUpdatedAt) and returns the last
 * `n` samples, oldest first. Safe to call on every render.
 */
export function sample(key: string, value: number | undefined, at: number, n = 40): number[] {
  let t = trails.get(key);
  if (!t) {
    if (trails.size >= MAX_TRAILS) {
      let oldestKey: string | undefined;
      let oldestAt = Infinity;
      for (const [k, v] of trails) {
        if (v.at < oldestAt) {
          oldestAt = v.at;
          oldestKey = k;
        }
      }
      if (oldestKey !== undefined) trails.delete(oldestKey);
    }
    trails.set(key, (t = { at: 0, values: [] }));
  }
  if (value != null && Number.isFinite(value) && at > t.at) {
    t.at = at;
    t.values.push(value);
    if (t.values.length > n) t.values.shift();
  }
  return t.values;
}

export function clearTrails(): void {
  trails.clear();
}
