import { eventCache } from './event-cache';
import { addTombstones, allTombstoneIds } from './tombstones';

/** Record deleted event ids locally and purge them from cache. */
export function tombstoneEvents(ids: Iterable<string>): number {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length === 0) return 0;

  addTombstones(unique);
  let removed = 0;
  for (const id of unique) {
    if (eventCache.delete(id)) removed++;
  }
  return removed;
}

/** Drop any tombstoned events that are still in cache (e.g. after reload). */
export function purgeTombstonedFromCache(): number {
  let removed = 0;
  for (const id of allTombstoneIds()) {
    if (eventCache.delete(id)) removed++;
  }
  return removed;
}
