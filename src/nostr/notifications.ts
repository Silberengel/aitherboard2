import type { Event, Filter } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { getCommentReplyTargetId } from './comments';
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

const INBOX_LIMIT = 300;
const VOTE_TARGET_LIMIT = 200;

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

function loadCachedUserPosts(viewerPubkey: string, into: Map<string, Event>): void {
  for (const kind of [KIND.THREAD, KIND.COMMENT] as const) {
    for (const id of eventCache.idsByAuthorKind(viewerPubkey, kind)) {
      if (into.has(id)) continue;
      const cached = eventCache.peek(id);
      if (cached) into.set(id, cached);
    }
  }
}

function buildNotificationItems(
  viewerPubkey: string,
  userPosts: Map<string, Event>,
  mentionComments: Event[],
  replyComments: Event[],
  voteCandidates: Event[],
  threadKindCache: Map<string, number>,
  since: number,
): NotificationItem[] {
  const userPostIds = new Set(userPosts.keys());
  const items: NotificationItem[] = [];
  const seen = new Set<string>();

  function add(item: NotificationItem): void {
    if (seen.has(item.id)) return;
    if (item.created_at < since) return;
    seen.add(item.id);
    items.push(item);
  }

  for (const reply of replyComments) {
    if (reply.pubkey === viewerPubkey) continue;
    if (reply.kind !== KIND.COMMENT) continue;
    const threadId = getRootThreadId(reply);
    if (!threadId || !isKind11Thread(threadId, threadKindCache)) continue;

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

    add({
      id: mention.id,
      kind: 'mention',
      created_at: mention.created_at,
      event: mention,
      threadId,
    });
  }

  for (const vote of voteCandidates) {
    if (vote.pubkey === viewerPubkey) continue;
    if (!normalizeVoteContent(vote.content)) continue;
    const targetId = reactionTargetId(vote, userPostIds);
    if (!targetId) continue;
    const targetEvent = userPosts.get(targetId);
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

  const inboxFilters: Filter[] = [
    { kinds: [KIND.COMMENT], '#p': [viewerPubkey], limit: INBOX_LIMIT, since },
    { kinds: [KIND.COMMENT], '#P': [viewerPubkey], limit: INBOX_LIMIT, since },
  ];

  const inboxEvents = await nostr.fetchEvents(inboxFilters, true, fetchOpts);

  const inboxById = new Map<string, Event>();
  for (const event of inboxEvents) {
    if (event.kind !== KIND.COMMENT) continue;
    if (event.pubkey === viewerPubkey) continue;
    if (event.created_at < since) continue;
    inboxById.set(event.id, event);
  }
  const inboxComments = [...inboxById.values()];

  const threadKindCache = new Map<string, number>();
  const threadIdsToVerify = new Set<string>();
  for (const comment of inboxComments) {
    const threadId = getRootThreadId(comment);
    if (threadId) threadIdsToVerify.add(threadId);
  }
  await ensureThreadKinds(threadIdsToVerify, threadKindCache);

  const boardInbox = inboxComments.filter((comment) => {
    const threadId = getRootThreadId(comment);
    return threadId != null && isKind11Thread(threadId, threadKindCache);
  });

  const targetIds = new Set<string>();
  for (const comment of boardInbox) {
    const threadId = getRootThreadId(comment)!;
    targetIds.add(getCommentReplyTargetId(comment, threadId));
  }

  const userPosts = new Map<string, Event>();
  if (targetIds.size > 0) {
    const parents = await nostr.fetchEvents(
      [{ ids: [...targetIds], limit: targetIds.size }],
      true,
      fetchOpts,
    );
    for (const event of parents) {
      if (event.pubkey === viewerPubkey) userPosts.set(event.id, event);
    }
  }

  loadCachedUserPosts(viewerPubkey, userPosts);

  const replyComments: Event[] = [];
  for (const comment of boardInbox) {
    const threadId = getRootThreadId(comment)!;
    const targetId = getCommentReplyTargetId(comment, threadId);
    if (userPosts.has(targetId)) replyComments.push(comment);
  }

  const replyIds = new Set(replyComments.map((c) => c.id));
  const mentionComments = boardInbox.filter(
    (comment) => !replyIds.has(comment.id) && hasPTag(comment, viewerPubkey),
  );

  const voteTargetIds = [...userPosts.keys()].sort(
    (a, b) => (userPosts.get(b)?.created_at ?? 0) - (userPosts.get(a)?.created_at ?? 0),
  );
  const voteCandidates =
    voteTargetIds.length > 0
      ? await nostr.fetchReactionsForEvents(voteTargetIds, {
          since,
          forceRelay: fetchOpts.forceRelay,
          maxTargets: VOTE_TARGET_LIMIT,
        })
      : [];

  return buildNotificationItems(
    viewerPubkey,
    userPosts,
    mentionComments,
    replyComments,
    voteCandidates,
    threadKindCache,
    since,
  );
}
