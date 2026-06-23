import type { Event, Filter } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { logCacheRead, summarizeFilter } from '../log/io-log';
import { KIND, normalizeBoardTag, tagValues } from '../types';

function referencesAnyTag(event: Event, name: string, values: string[]): boolean {
  const onEvent =
    name === 't'
      ? new Set(tagValues(event, 't').map((v) => normalizeBoardTag(v)))
      : new Set(tagValues(event, name));
  const matchValues = name === 't' ? values.map((v) => normalizeBoardTag(v)) : values;
  return matchValues.some((v) => onEvent.has(v));
}

export function eventMatchesFilter(event: Event, filter: Filter): boolean {
  if (filter.ids?.length && !filter.ids.includes(event.id)) return false;
  if (filter.kinds?.length && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors?.length && !filter.authors.includes(event.pubkey)) return false;
  if (filter.since != null && event.created_at < filter.since) return false;
  if (filter.until != null && event.created_at > filter.until) return false;
  if (filter['#e']?.length && !referencesAnyTag(event, 'e', filter['#e'])) return false;
  if (filter['#E']?.length && !referencesAnyTag(event, 'E', filter['#E'])) return false;
  if (filter['#p']?.length && !referencesAnyTag(event, 'p', filter['#p'])) return false;
  if (filter['#P']?.length && !referencesAnyTag(event, 'P', filter['#P'])) return false;
  if (filter['#t']?.length && !referencesAnyTag(event, 't', filter['#t'])) return false;
  return true;
}

export function eventHasBoardTag(event: Event, board: string): boolean {
  const lower = normalizeBoardTag(board);
  return event.tags.some((t) => t[0] === 't' && t[1] && normalizeBoardTag(t[1]) === lower);
}

/** Relay `t` tag strings matching a board (includes legacy mixed-case tags). */
export function boardTagVariants(board: string): string[] {
  const lower = normalizeBoardTag(board);
  const tags = new Set<string>([lower]);
  for (const e of eventCache.getByKind(KIND.THREAD)) {
    for (const t of e.tags) {
      if (t[0] === 't' && t[1] && normalizeBoardTag(t[1]) === lower) tags.add(t[1]);
    }
  }
  return [...tags];
}

export function queryCacheForFilter(filter: Filter): Event[] {
  let pool: Event[];
  if (filter.ids?.length) {
    pool = eventCache.getMany(filter.ids);
  } else if (filter.kinds?.length === 1) {
    pool = eventCache.getByKind(filter.kinds[0]!);
  } else if (filter.kinds?.length) {
    pool = filter.kinds.flatMap((kind) => eventCache.getByKind(kind));
  } else {
    return [];
  }

  const matched = pool.filter((e) => eventMatchesFilter(e, filter));
  matched.sort((a, b) => b.created_at - a.created_at);
  const result = filter.limit != null ? matched.slice(0, filter.limit) : matched;
  logCacheRead('queryFilter', { filter: summarizeFilter(filter), pool: pool.length, matched: result.length });
  return result;
}

export function commentReferencesAny(event: Event, targetIds: Iterable<string>): boolean {
  const targets = new Set(targetIds);
  return event.tags.some(
    (t) => (t[0] === 'e' || t[0] === 'E') && t[1] && targets.has(t[1]),
  );
}

export function queryCachedCommentsForTargets(
  targetIds: Iterable<string>,
  since?: number,
): Event[] {
  const targets = new Set(targetIds);
  if (targets.size === 0) return [];

  return eventCache
    .getByKind(KIND.COMMENT)
    .filter((e) => {
      if (since != null && e.created_at < since) return false;
      return commentReferencesAny(e, targets);
    })
    .sort((a, b) => b.created_at - a.created_at);
}
