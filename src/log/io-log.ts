import type { Event, Filter } from 'nostr-tools';
import { KIND } from '../types';

const KIND_LABEL: Record<number, string> = {
  [KIND.METADATA]: 'profile',
  [KIND.CONTACT_LIST]: 'follow-list',
  [KIND.REACTION]: 'reaction',
  [KIND.THREAD]: 'thread',
  [KIND.COMMENT]: 'comment',
  [KIND.EVENT_DELETION]: 'deletion',
  [KIND.EMOJI_SET]: 'emoji-set',
  [KIND.EMOJI_PACK]: 'emoji-pack',
  [KIND.BOOKMARK_LIST]: 'bookmark-list',
  [KIND.HTTP_AUTH]: 'http-auth',
  [KIND.RELAY_LIST]: 'relay-list',
  [KIND.BLOCKED_RELAYS]: 'blocked-relays',
  [KIND.MUTE_LIST]: 'mute-list',
  [KIND.ZAP_RECEIPT]: 'zap',
  [KIND.NOTE]: 'note',
  [KIND.REPOST]: 'repost',
  [KIND.GENERIC_REPOST]: 'generic-repost',
};

export function kindLabel(kind: number): string {
  return KIND_LABEL[kind] ?? `kind-${kind}`;
}

export function summarizeFilter(filter: Filter): string {
  const parts: string[] = [];
  if (filter.ids?.length) parts.push(`ids=${filter.ids.length}`);
  if (filter.kinds?.length) {
    parts.push(`kinds=${filter.kinds.map((k) => kindLabel(k)).join('+')}`);
  }
  if (filter.authors?.length) parts.push(`authors=${filter.authors.length}`);
  if (filter['#t']?.length) parts.push(`#t=${filter['#t'].slice(0, 3).join(',')}${filter['#t'].length > 3 ? '…' : ''}`);
  if (filter['#E']?.length) parts.push(`#E=${filter['#E'].length}`);
  if (filter['#e']?.length) parts.push(`#e=${filter['#e'].length}`);
  if (filter['#p']?.length) parts.push(`#p=${filter['#p'].length}`);
  if (filter['#P']?.length) parts.push(`#P=${filter['#P'].length}`);
  if (filter['#a']?.length) parts.push(`#a=${filter['#a'].length}`);
  if (filter['#A']?.length) parts.push(`#A=${filter['#A'].length}`);
  if (filter['#k']?.length) parts.push(`#k=${filter['#k'].join(',')}`);
  if (filter.since != null) parts.push(`since=${filter.since}`);
  if (filter.until != null) parts.push(`until=${filter.until}`);
  if (filter.limit != null) parts.push(`limit=${filter.limit}`);
  return parts.length > 0 ? parts.join(' ') : '(empty filter)';
}

export function summarizeEvents(events: Event[]): string {
  if (events.length === 0) return '0 events';
  const byKind = new Map<number, number>();
  for (const e of events) byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1);
  const kinds = [...byKind.entries()]
    .map(([k, n]) => `${kindLabel(k)}×${n}`)
    .join(', ');
  return `${events.length} event${events.length === 1 ? '' : 's'} (${kinds})`;
}

export function summarizeKindCounts(events: Iterable<Event>): string {
  const byKind = new Map<number, number>();
  let total = 0;
  for (const e of events) {
    total++;
    byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1);
  }
  if (total === 0) return '0 events';
  const kinds = [...byKind.entries()]
    .map(([k, n]) => `${kindLabel(k)}×${n}`)
    .join(', ');
  return `${total} event${total === 1 ? '' : 's'} (${kinds})`;
}

export function logRelayRead(message: string, detail?: Record<string, unknown>): void {
  console.info(`[aitherboard relay read] ${message}`, detail ?? '');
}

export function logRelayWrite(message: string, detail?: Record<string, unknown>): void {
  console.info(`[aitherboard relay write] ${message}`, detail ?? '');
}

export function logCacheRead(operation: string, detail: Record<string, unknown>): void {
  console.info(`[aitherboard cache read] ${operation}`, detail);
}

export function logCacheWrite(operation: string, detail: Record<string, unknown>): void {
  console.info(`[aitherboard cache write] ${operation}`, detail);
}

export function logLocalRead(
  store: 'localStorage' | 'sessionStorage' | 'IndexedDB',
  key: string,
  summary: string,
): void {
  console.info(`[aitherboard ${store} read] ${key}: ${summary}`);
}

export function logLocalWrite(
  store: 'localStorage' | 'sessionStorage' | 'IndexedDB',
  key: string,
  summary: string,
): void {
  console.info(`[aitherboard ${store} write] ${key}: ${summary}`);
}
