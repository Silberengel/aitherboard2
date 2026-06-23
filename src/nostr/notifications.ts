import type { Event } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { KIND } from '../types';
import { nostr } from './client';
import {
  loadQueryAge,
  saveQueryAge,
  sinceForAge,
  type QueryAge,
} from './query-age';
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
/** Larger chunks for inbox reply scans — fewer serial relay round-trips. */
const REPLY_CHUNK_SIZE = 40;

export type NotificationAge = QueryAge;

const NOTIFICATION_AGE_KEY = 'aitherboard2_notification_age';

export function loadNotificationAge(): NotificationAge {
  return loadQueryAge(NOTIFICATION_AGE_KEY);
}

export function saveNotificationAge(age: NotificationAge): void {
  saveQueryAge(NOTIFICATION_AGE_KEY, age);
}

export function notificationSinceForAge(age: NotificationAge): number {
  return sinceForAge(age);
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
    const events = await nostr.fetchEvents([{ ids, limit: ids.length }], true, { cacheFirst: true });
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

function buildNotificationItems(
  viewerPubkey: string,
  userThreads: Event[],
  userCommentsRaw: Event[],
  mentionComments: Event[],
  replyCandidates: Event[],
  voteCandidates: Event[],
  threadKindCache: Map<string, number>,
): NotificationItem[] {
  const userComments = userCommentsRaw.filter((c) => isBoardComment(c, threadKindCache));
  const userPostIds = new Set<string>([
    ...userThreads.map((t) => t.id),
    ...userComments.map((c) => c.id),
  ]);
  const postById = new Map<string, Event>();
  for (const post of [...userThreads, ...userComments]) postById.set(post.id, post);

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

  for (const mention of mentionComments) {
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

export async function fetchNotifications(
  viewerPubkey: string,
  age: NotificationAge = '30d',
  opts?: { forceRelay?: boolean; cacheFirst?: boolean },
): Promise<NotificationItem[]> {
  await eventCache.whenReady();
  const since = notificationSinceForAge(age);
  const fetchOpts = {
    forceRelay: opts?.forceRelay ?? false,
    cacheFirst: opts?.cacheFirst ?? false,
  };

  const inboxEvents = await nostr.fetchEvents(
    [
      { kinds: [KIND.THREAD], authors: [viewerPubkey], limit: USER_POST_LIMIT },
      { kinds: [KIND.COMMENT], authors: [viewerPubkey], limit: USER_POST_LIMIT },
      { kinds: [KIND.COMMENT], '#p': [viewerPubkey], limit: INBOX_LIMIT, since },
    ],
    true,
    fetchOpts,
  );

  const userThreads = inboxEvents
    .filter((e) => e.kind === KIND.THREAD && e.pubkey === viewerPubkey)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, USER_POST_LIMIT);
  const userCommentsRaw = inboxEvents
    .filter((e) => e.kind === KIND.COMMENT && e.pubkey === viewerPubkey)
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, USER_POST_LIMIT);
  const mentionComments = inboxEvents
    .filter(
      (e) =>
        e.kind === KIND.COMMENT &&
        e.pubkey !== viewerPubkey &&
        hasPTag(e, viewerPubkey) &&
        e.created_at >= since,
    )
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, INBOX_LIMIT);

  const threadKindCache = new Map<string, number>();
  for (const thread of userThreads) threadKindCache.set(thread.id, KIND.THREAD);

  const rootIds = new Set<string>([
    ...userThreads.map((t) => t.id),
    ...userCommentsRaw.map(getRootThreadId).filter((id): id is string => !!id),
  ]);

  await ensureThreadKinds(rootIds, threadKindCache);

  const userComments = userCommentsRaw.filter((c) => isBoardComment(c, threadKindCache));
  const userPostIds = [
    ...userThreads.map((t) => t.id),
    ...userComments.map((c) => c.id),
  ];

  const [replyCandidates, voteCandidates] =
    userPostIds.length > 0
      ? await Promise.all([
          nostr.fetchRepliesToPosts(userPostIds, {
            since,
            forceRelay: fetchOpts.forceRelay,
            limit: INBOX_LIMIT,
            chunkSize: REPLY_CHUNK_SIZE,
          }),
          nostr.fetchReactionsForEvents(userPostIds, {
            since,
            forceRelay: fetchOpts.forceRelay,
          }),
        ])
      : [[], []];

  const threadIdsToVerify = new Set<string>();
  for (const reply of replyCandidates) {
    const threadId = getRootThreadId(reply);
    if (threadId) threadIdsToVerify.add(threadId);
  }
  for (const mention of mentionComments) {
    const threadId = getRootThreadId(mention);
    if (threadId) threadIdsToVerify.add(threadId);
  }
  await ensureThreadKinds(threadIdsToVerify, threadKindCache);

  return buildNotificationItems(
    viewerPubkey,
    userThreads,
    userCommentsRaw,
    mentionComments,
    replyCandidates,
    voteCandidates,
    threadKindCache,
  );
}
