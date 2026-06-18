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

async function fetchByFilters(filters: Filter[]): Promise<Event[]> {
  const cachedMatches: Event[] = [];
  for (const filter of filters) {
    if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.THREAD) {
      cachedMatches.push(...eventCache.getByKind(KIND.THREAD));
    } else if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.COMMENT) {
      cachedMatches.push(...eventCache.getByKind(KIND.COMMENT));
    } else if (filter.kinds?.length === 1 && filter.kinds[0] === KIND.REACTION) {
      cachedMatches.push(...eventCache.getByKind(KIND.REACTION));
    }
  }

  const fresh = await nostr.fetchEvents(filters);
  return mergeById(cachedMatches, fresh);
}

async function loadThreadKind11(threadId: string, threadKindCache: Map<string, number>): Promise<boolean> {
  const cached = threadKindCache.get(threadId);
  if (cached !== undefined) return cached === KIND.THREAD;

  const fromCache = eventCache.peek(threadId);
  if (fromCache) {
    threadKindCache.set(threadId, fromCache.kind);
    return fromCache.kind === KIND.THREAD;
  }

  const events = await nostr.fetchEvents([{ ids: [threadId], limit: 1 }]);
  const thread = events[0];
  if (!thread) {
    threadKindCache.set(threadId, -1);
    return false;
  }
  threadKindCache.set(threadId, thread.kind);
  return thread.kind === KIND.THREAD;
}

function isBoardComment(event: Event, threadKindCache: Map<string, number>): boolean {
  const rootId = getRootThreadId(event);
  if (!rootId) return false;
  const kind = threadKindCache.get(rootId);
  return kind === KIND.THREAD;
}

export async function fetchNotifications(viewerPubkey: string): Promise<NotificationItem[]> {
  await eventCache.whenReady();

  const [userThreads, userCommentsRaw, mentionComments, mentionFromCache] = await Promise.all([
    fetchByFilters([{ kinds: [KIND.THREAD], authors: [viewerPubkey], limit: USER_POST_LIMIT }]),
    fetchByFilters([{ kinds: [KIND.COMMENT], authors: [viewerPubkey], limit: USER_POST_LIMIT }]),
    fetchByFilters([{ kinds: [KIND.COMMENT], '#p': [viewerPubkey], limit: INBOX_LIMIT }]),
    Promise.resolve(eventCache.getByKind(KIND.COMMENT).filter((e) => hasPTag(e, viewerPubkey))),
  ]);

  const threadKindCache = new Map<string, number>();
  for (const thread of userThreads) threadKindCache.set(thread.id, KIND.THREAD);

  const rootIds = new Set<string>([
    ...userThreads.map((t) => t.id),
    ...userCommentsRaw.map(getRootThreadId).filter((id): id is string => !!id),
  ]);

  await Promise.all([...rootIds].map((id) => loadThreadKind11(id, threadKindCache)));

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
    }));
    const fromRelay = await fetchByFilters(filters);
    const fromCache = eventCache.getByKind(KIND.COMMENT).filter((c) =>
      [...userPostIds].some((id) => referencesEvent(c, id)),
    );
    replyCandidates.push(...mergeById(fromRelay, fromCache));
  }

  const voteCandidates: Event[] = [];
  if (userPostIds.size > 0) {
    const idList = [...userPostIds];
    voteCandidates.push(...(await nostr.fetchReactionsForEvents(idList)));
  }

  const items: NotificationItem[] = [];
  const seen = new Set<string>();

  function add(item: NotificationItem): void {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  }

  for (const reply of replyCandidates) {
    if (reply.pubkey === viewerPubkey) continue;
    if (reply.kind !== KIND.COMMENT) continue;
    const threadId = getRootThreadId(reply);
    if (!threadId || !(await loadThreadKind11(threadId, threadKindCache))) continue;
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
    if (!threadId || !(await loadThreadKind11(threadId, threadKindCache))) continue;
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
