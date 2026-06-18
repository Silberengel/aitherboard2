import type { Event, Filter } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { KIND } from '../types';
import { nostr } from './client';
import { normalizeVoteContent, reactionTargetId } from './votes';

export type NotificationKind = 'reply' | 'mention' | 'vote';

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  created_at: number;
  event: Event;
  threadId: string;
  targetEvent?: Event;
  targetId?: string;
}

const USER_POST_LIMIT = 200;
const INBOX_LIMIT = 300;

export type NotificationAge = '30d' | '90d' | '6mo' | '1y';

export const NOTIFICATION_AGE_OPTIONS: { value: NotificationAge; label: string; days: number }[] = [
  { value: '30d', label: '30 days', days: 30 },
  { value: '90d', label: '90 days', days: 90 },
  { value: '6mo', label: '6 months', days: 183 },
  { value: '1y', label: '1 year', days: 365 },
];

const NOTIFICATION_AGE_KEY = 'aitherboard2_notification_age';

export function loadNotificationAge(): NotificationAge {
  try {
    const raw = localStorage.getItem(NOTIFICATION_AGE_KEY);
    if (NOTIFICATION_AGE_OPTIONS.some((o) => o.value === raw)) return raw as NotificationAge;
  } catch {
    // ignore
  }
  return '30d';
}

export function saveNotificationAge(age: NotificationAge): void {
  try {
    localStorage.setItem(NOTIFICATION_AGE_KEY, age);
  } catch {
    // ignore
  }
}

export function notificationSinceForAge(age: NotificationAge): number {
  const days = NOTIFICATION_AGE_OPTIONS.find((o) => o.value === age)?.days ?? 30;
  return Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
}

function filterRecent(events: Event[], since: number): Event[] {
  return events.filter((e) => e.created_at >= since);
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function getRootThreadId(event: Event): string | null {
  return event.tags.find((t) => t[0] === 'E' && t[1])?.[1] ?? null;
}

function referencesEvent(event: Event, targetId: string): boolean {
  return event.tags.some((t) => (t[0] === 'e' || t[0] === 'E') && t[1] === targetId);
}

function hasPTag(event: Event, pubkey: string): boolean {
  return event.tags.some((t) => t[0] === 'p' && t[1] === pubkey);
}

function mergeById(...lists: Event[][]): Event[] {
  const byId = new Map<string, Event>();
  for (const list of lists) {
    for (const event of list) byId.set(event.id, event);
  }
  return [...byId.values()];
}

async function fetchByFilter(filter: Filter): Promise<Event[]> {
  let cached: Event[] = [];
  if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.THREAD) {
    cached = eventCache.getByKind(KIND.THREAD);
  } else if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.COMMENT) {
    cached = eventCache.getByKind(KIND.COMMENT);
  } else if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.REACTION) {
    cached = eventCache.getByKind(KIND.REACTION);
  }
  if (filter.since != null) cached = filterRecent(cached, filter.since);

  const fresh = await nostr.fetchEvents([filter]);
  return mergeById(cached, fresh);
}

async function fetchByFilters(filters: Filter[]): Promise<Event[]> {
  const lists: Event[][] = [];
  for (const filter of filters) {
    lists.push(await fetchByFilter(filter));
  }
  return mergeById(...lists);
}

async function ensureThreadKinds(threadIds: Iterable<string>, threadKindCache: Map<string, number>): Promise<void> {
  const missing: string[] = [];

  for (const threadId of threadIds) {
    if (threadKindCache.has(threadId)) continue;
    const fromCache = eventCache.peek(threadId);
    if (fromCache) {
      threadKindCache.set(threadId, fromCache.kind);
      continue;
    }
    missing.push(threadId);
  }

  if (missing.length === 0) return;

  for (const ids of chunk(missing, 50)) {
    const events = await nostr.fetchEvents([{ ids, limit: ids.length }]);
    const found = new Set<string>();
    for (const event of events) {
      threadKindCache.set(event.id, event.kind);
      found.add(event.id);
    }
    for (const id of ids) {
      if (!found.has(id)) threadKindCache.set(id, -1);
    }
  }
}

function isKind11Thread(threadId: string, threadKindCache: Map<string, number>): boolean {
  return threadKindCache.get(threadId) === KIND.THREAD;
}

function isBoardComment(event: Event, threadKindCache: Map<string, number>): boolean {
  const rootId = getRootThreadId(event);
  if (!rootId) return false;
  const kind = threadKindCache.get(rootId);
  return kind === KIND.THREAD;
}

export async function fetchNotifications(
  viewerPubkey: string,
  age: NotificationAge = '30d',
): Promise<NotificationItem[]> {
  await eventCache.whenReady();
  const since = notificationSinceForAge(age);

  const userThreads = await fetchByFilters([
    { kinds: [KIND.THREAD], authors: [viewerPubkey], limit: USER_POST_LIMIT },
  ]);
  const userCommentsRaw = await fetchByFilters([
    { kinds: [KIND.COMMENT], authors: [viewerPubkey], limit: USER_POST_LIMIT },
  ]);
  const mentionComments = await fetchByFilters([
    { kinds: [KIND.COMMENT], '#p': [viewerPubkey], limit: INBOX_LIMIT, since },
  ]);
  const mentionFromCache = filterRecent(
    eventCache.getByKind(KIND.COMMENT).filter((e) => hasPTag(e, viewerPubkey)),
    since,
  );

  const threadKindCache = new Map<string, number>();
  for (const thread of userThreads) threadKindCache.set(thread.id, KIND.THREAD);

  const rootIds = new Set<string>([
    ...userThreads.map((t) => t.id),
    ...userCommentsRaw.map(getRootThreadId).filter((id): id is string => !!id),
  ]);

  await ensureThreadKinds(rootIds, threadKindCache);

  const userComments = userCommentsRaw.filter((c) => isBoardComment(c, threadKindCache));
  const userPostIds = new Set<string>([
    ...userThreads.map((t) => t.id),
    ...userComments.map((c) => c.id),
  ]);
  const postById = new Map<string, Event>();
  for (const post of [...userThreads, ...userComments]) postById.set(post.id, post);

  const replyCandidates: Event[] = [];
  if (userPostIds.size > 0) {
    const idList = [...userPostIds];
    const filters = chunk(idList, 15).map((ids) => ({
      kinds: [KIND.COMMENT],
      '#e': ids,
      limit: INBOX_LIMIT,
      since,
    }));
    const fromRelay = await fetchByFilters(filters);
    const fromCache = filterRecent(
      eventCache.getByKind(KIND.COMMENT).filter((c) =>
        [...userPostIds].some((id) => referencesEvent(c, id)),
      ),
      since,
    );
    replyCandidates.push(...mergeById(fromRelay, fromCache));
  }

  const voteCandidates: Event[] = [];
  if (userPostIds.size > 0) {
    const idList = [...userPostIds];
    voteCandidates.push(...(await nostr.fetchReactionsForEvents(idList, { since })));
  }

  const items: NotificationItem[] = [];
  const seen = new Set<string>();

  function add(item: NotificationItem): void {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  }

  const threadIdsToVerify = new Set<string>();
  for (const reply of replyCandidates) {
    const threadId = getRootThreadId(reply);
    if (threadId) threadIdsToVerify.add(threadId);
  }
  for (const mention of mergeById(mentionComments, mentionFromCache)) {
    const threadId = getRootThreadId(mention);
    if (threadId) threadIdsToVerify.add(threadId);
  }
  await ensureThreadKinds(threadIdsToVerify, threadKindCache);

  for (const reply of replyCandidates) {
    if (reply.pubkey === viewerPubkey) continue;
    if (reply.kind !== KIND.COMMENT) continue;
    const threadId = getRootThreadId(reply);
    if (!threadId || !isKind11Thread(threadId, threadKindCache)) continue;
    if (![...userPostIds].some((id) => referencesEvent(reply, id))) continue;

    add({
      id: reply.id,
      kind: 'reply',
      created_at: reply.created_at,
      event: reply,
      threadId,
    });
  }

  for (const mention of mergeById(mentionComments, mentionFromCache)) {
    if (mention.pubkey === viewerPubkey) continue;
    if (mention.kind !== KIND.COMMENT) continue;
    const threadId = getRootThreadId(mention);
    if (!threadId || !isKind11Thread(threadId, threadKindCache)) continue;
    if (!hasPTag(mention, viewerPubkey)) continue;
    if ([...userPostIds].some((id) => referencesEvent(mention, id))) continue;

    add({
      id: mention.id,
      kind: 'mention',
      created_at: mention.created_at,
      event: mention,
      threadId,
    });
  }

  const postIdSet = new Set(userPostIds);
  for (const vote of voteCandidates) {
    if (vote.pubkey === viewerPubkey) continue;
    if (!normalizeVoteContent(vote.content)) continue;
    const targetId = reactionTargetId(vote, postIdSet);
    if (!targetId) continue;
    const targetEvent = postById.get(targetId);
    if (!targetEvent) continue;

    const threadId =
      targetEvent.kind === KIND.THREAD ? targetEvent.id : getRootThreadId(targetEvent);
    if (!threadId) continue;

    add({
      id: vote.id,
      kind: 'vote',
      created_at: vote.created_at,
      event: vote,
      threadId,
      targetEvent,
      targetId,
    });
  }

  return items.sort((a, b) => b.created_at - a.created_at);
}
