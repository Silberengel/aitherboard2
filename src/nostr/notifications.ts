import type { Event, Filter } from 'nostr-tools';
import { readLocalStorage, writeLocalStorage } from '../cache/local-store';
import { eventCache } from '../cache/event-cache';
import { getCommentReplyTargetId } from './comments';
import {
  addressCoordinatesForPosts,
  buildCoordinateToEventId,
  CACHED_AUTHOR_KINDS,
  classifyAllCardKind,
  getNotificationParentId,
  hasPTag,
  listReferencesViewerCoordinate,
  listReferencesViewerPost,
  viewerInPubkeyList,
  type AllNotificationCardKind,
} from './notification-target';
import { KIND } from '../types';
import { nostr } from './client';
import {
  DEFAULT_QUERY_AGE,
  loadQueryAge,
  saveQueryAge,
  sinceForAge,
  type QueryAge,
} from './query-age';
import { normalizeVoteContent, reactionTargetId } from './votes';

export type NotificationScope = 'board' | 'all';

export type BoardNotificationKind = 'reply' | 'mention' | 'vote';

export interface BoardNotificationItem {
  scope: 'board';
  id: string;
  kind: BoardNotificationKind;
  created_at: number;
  event: Event;
  parentId: string;
  threadId: string;
  targetEvent?: Event;
  targetId?: string;
}

export interface AllNotificationItem {
  scope: 'all';
  id: string;
  cardKind: AllNotificationCardKind;
  created_at: number;
  event: Event;
  /** Resolved reply target; omitted for standalone #p mentions with no reply tags. */
  parentId?: string;
  parentEvent?: Event;
  threadId?: string;
}

export type NotificationItem = BoardNotificationItem | AllNotificationItem;

const INBOX_LIMIT = 300;
const VOTE_TARGET_LIMIT = 200;
const REPLY_CHUNK_SIZE = 40;
const ALL_REPLY_KINDS = [KIND.NOTE, KIND.REPOST, KIND.GENERIC_REPOST, KIND.COMMENT];

export type NotificationAge = QueryAge;

const NOTIFICATION_AGE_KEY = 'aitherboard2_notification_age';
const NOTIFICATION_SCOPE_KEY = 'aitherboard2_notification_scope';

export function loadNotificationAge(): NotificationAge {
  return loadQueryAge(NOTIFICATION_AGE_KEY);
}

export function saveNotificationAge(age: NotificationAge): void {
  saveQueryAge(NOTIFICATION_AGE_KEY, age);
}

export function loadNotificationScope(): NotificationScope {
  const raw = readLocalStorage(NOTIFICATION_SCOPE_KEY);
  return raw === 'all' ? 'all' : 'board';
}

export function saveNotificationScope(scope: NotificationScope): void {
  writeLocalStorage(NOTIFICATION_SCOPE_KEY, scope);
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

function loadCachedBoardPosts(viewerPubkey: string, into: Map<string, Event>): void {
  for (const kind of [KIND.THREAD, KIND.COMMENT] as const) {
    for (const id of eventCache.idsByAuthorKind(viewerPubkey, kind)) {
      if (into.has(id)) continue;
      const cached = eventCache.peek(id);
      if (cached) into.set(id, cached);
    }
  }
}

function loadAllCachedUserPosts(viewerPubkey: string): Map<string, Event> {
  const map = new Map<string, Event>();
  for (const kind of CACHED_AUTHOR_KINDS) {
    for (const id of eventCache.idsByAuthorKind(viewerPubkey, kind)) {
      if (map.has(id)) continue;
      const cached = eventCache.peek(id);
      if (cached) map.set(id, cached);
    }
  }
  return map;
}

export function viewerCachedPostIds(viewerPubkey: string): Set<string> {
  return new Set(loadAllCachedUserPosts(viewerPubkey).keys());
}

async function fetchEventsByIds(
  ids: Iterable<string>,
  fetchOpts: { forceRelay?: boolean; cacheFirst?: boolean },
): Promise<Map<string, Event>> {
  const unique = [...new Set(ids)];
  const map = new Map<string, Event>();
  if (unique.length === 0) return map;

  for (const batch of chunk(unique, 50)) {
    const events = await nostr.fetchEvents([{ ids: batch, limit: batch.length }], true, fetchOpts);
    for (const event of events) map.set(event.id, event);
  }
  return map;
}

function boardReplyTargetId(
  comment: Event,
  threadId: string,
  coordToId: Map<string, string>,
): string {
  return getNotificationParentId(comment, coordToId) ?? getCommentReplyTargetId(comment, threadId);
}

function buildBoardNotificationItems(
  viewerPubkey: string,
  userPosts: Map<string, Event>,
  mentionComments: Event[],
  replyComments: Event[],
  voteCandidates: Event[],
  threadKindCache: Map<string, number>,
  coordToId: Map<string, string>,
  since: number,
): BoardNotificationItem[] {
  const userPostIds = new Set(userPosts.keys());
  const items: BoardNotificationItem[] = [];
  const seen = new Set<string>();

  function add(item: BoardNotificationItem): void {
    if (seen.has(item.id)) return;
    if (item.created_at < since) return;
    seen.add(item.id);
    items.push(item);
  }

  for (const reply of replyComments) {
    if (reply.pubkey === viewerPubkey) continue;
    const threadId = getRootThreadId(reply);
    if (!threadId || !isKind11Thread(threadId, threadKindCache)) continue;
    const parentId = boardReplyTargetId(reply, threadId, coordToId);
    if (!userPosts.has(parentId)) continue;

    add({
      scope: 'board',
      id: reply.id,
      kind: 'reply',
      created_at: reply.created_at,
      event: reply,
      parentId,
      threadId,
    });
  }

  for (const mention of mentionComments) {
    if (mention.pubkey === viewerPubkey) continue;
    const threadId = getRootThreadId(mention);
    if (!threadId || !isKind11Thread(threadId, threadKindCache)) continue;
    if (!hasPTag(mention, viewerPubkey)) continue;
    const parentId = getNotificationParentId(mention, coordToId) ?? threadId;

    add({
      scope: 'board',
      id: mention.id,
      kind: 'mention',
      created_at: mention.created_at,
      event: mention,
      parentId,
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
      scope: 'board',
      id: vote.id,
      kind: 'vote',
      created_at: vote.created_at,
      event: vote,
      parentId: targetId,
      threadId,
      targetEvent,
      targetId,
    });
  }

  return items.sort((a, b) => b.created_at - a.created_at);
}

function shouldIncludeAllInbox(
  event: Event,
  viewerPubkey: string,
  userPostIds: Set<string>,
  parentId: string | null,
): boolean {
  if (event.pubkey === viewerPubkey) return false;
  if (event.kind === KIND.METADATA || event.kind === KIND.EVENT_DELETION) return false;
  if (event.kind === KIND.CONTACT_LIST) return viewerInPubkeyList(event, viewerPubkey);
  if (event.kind === KIND.MUTE_LIST) {
    return hasPTag(event, viewerPubkey) || listReferencesViewerPost(event, userPostIds);
  }
  if (event.kind === KIND.BOOKMARK_LIST) {
    return (
      hasPTag(event, viewerPubkey) ||
      listReferencesViewerPost(event, userPostIds) ||
      listReferencesViewerCoordinate(event, viewerPubkey)
    );
  }
  if (event.kind === KIND.PIN_LIST) {
    return hasPTag(event, viewerPubkey) || listReferencesViewerPost(event, userPostIds);
  }
  if (event.kind === KIND.REACTION && parentId && userPostIds.has(parentId)) return true;
  if (event.kind === KIND.ZAP_RECEIPT && hasPTag(event, viewerPubkey)) return true;
  if (parentId && userPostIds.has(parentId)) return true;
  if (hasPTag(event, viewerPubkey)) return true;
  return false;
}

function buildAllNotificationItems(
  candidates: Event[],
  parentEvents: Map<string, Event>,
  threadKindCache: Map<string, number>,
  viewerPubkey: string,
  userPostIds: Set<string>,
  coordToId: Map<string, string>,
  since: number,
): AllNotificationItem[] {
  const items: AllNotificationItem[] = [];
  const seen = new Set<string>();

  for (const event of candidates) {
    if (seen.has(event.id)) continue;
    if (event.created_at < since) continue;

    const parentId = getNotificationParentId(event, coordToId);
    if (!shouldIncludeAllInbox(event, viewerPubkey, userPostIds, parentId)) continue;

    const threadId = getRootThreadId(event) ?? undefined;
    const threadIsKind11 = threadId != null && isKind11Thread(threadId, threadKindCache);

    seen.add(event.id);
    items.push({
      scope: 'all',
      id: event.id,
      cardKind: classifyAllCardKind(event, threadIsKind11),
      created_at: event.created_at,
      event,
      ...(parentId ? { parentId, parentEvent: parentEvents.get(parentId) } : {}),
      threadId: threadIsKind11 ? threadId : undefined,
    });
  }

  return items.sort((a, b) => b.created_at - a.created_at);
}

type ExpandedNotificationData = {
  since: number;
  fetchOpts: { forceRelay: boolean; cacheFirst: boolean };
  userPosts: Map<string, Event>;
  userPostIds: Set<string>;
  coordToId: Map<string, string>;
  parentEvents: Map<string, Event>;
  candidatesById: Map<string, Event>;
  threadKindCache: Map<string, number>;
};

async function fetchExpandedNotificationData(
  viewerPubkey: string,
  age: NotificationAge,
  opts?: { forceRelay?: boolean; cacheFirst?: boolean },
): Promise<ExpandedNotificationData> {
  const since = notificationSinceForAge(age);
  const fetchOpts = {
    forceRelay: opts?.forceRelay ?? false,
    cacheFirst: opts?.cacheFirst ?? false,
  };

  const userPosts = loadAllCachedUserPosts(viewerPubkey);
  const userPostIds = new Set(userPosts.keys());
  const initialPostIds = new Set(userPostIds);
  let coordToId = buildCoordinateToEventId(userPosts.values());
  const addressCoordinates = addressCoordinatesForPosts(userPosts.values());

  const [pInbox, zaps, eReplies, reactions] = await Promise.all([
    nostr.fetchEvents(
      [
        { '#p': [viewerPubkey], limit: INBOX_LIMIT, since },
        { '#P': [viewerPubkey], limit: INBOX_LIMIT, since },
      ] as Filter[],
      true,
      fetchOpts,
    ),
    nostr.fetchEvents(
      [{ kinds: [KIND.ZAP_RECEIPT], '#p': [viewerPubkey], limit: INBOX_LIMIT, since }],
      true,
      fetchOpts,
    ),
    userPostIds.size > 0 || addressCoordinates.length > 0
      ? nostr.fetchRepliesToPosts([...userPostIds], {
          since,
          forceRelay: fetchOpts.forceRelay,
          cacheFirst: fetchOpts.cacheFirst,
          limit: INBOX_LIMIT,
          chunkSize: REPLY_CHUNK_SIZE,
          kinds: ALL_REPLY_KINDS,
          addressCoordinates,
        })
      : Promise.resolve([]),
    userPostIds.size > 0
      ? nostr.fetchReactionsForEvents([...userPostIds], {
          since,
          forceRelay: fetchOpts.forceRelay,
          cacheFirst: fetchOpts.cacheFirst,
          maxTargets: VOTE_TARGET_LIMIT,
        })
      : Promise.resolve([]),
  ]);

  const candidatesById = new Map<string, Event>();
  for (const event of [...pInbox, ...zaps, ...eReplies, ...reactions]) {
    if (event.pubkey === viewerPubkey) continue;
    if (event.created_at < since) continue;
    candidatesById.set(event.id, event);
  }

  const parentIds = new Set<string>();
  for (const event of candidatesById.values()) {
    const parentId = getNotificationParentId(event, coordToId);
    if (parentId) parentIds.add(parentId);
  }

  const parentEvents = await fetchEventsByIds(parentIds, fetchOpts);
  for (const [id, event] of parentEvents) {
    if (event.pubkey === viewerPubkey) userPosts.set(id, event);
  }
  userPostIds.clear();
  for (const id of userPosts.keys()) userPostIds.add(id);
  coordToId = buildCoordinateToEventId(userPosts.values());

  const discoveredPostIds = [...userPosts.keys()].filter((id) => !initialPostIds.has(id));
  if (discoveredPostIds.length > 0) {
    const discoveredCoords = addressCoordinatesForPosts(
      discoveredPostIds.map((id) => userPosts.get(id)!),
    );
    const [moreReplies, moreReactions] = await Promise.all([
      nostr.fetchRepliesToPosts(discoveredPostIds, {
        since,
        forceRelay: fetchOpts.forceRelay,
        cacheFirst: fetchOpts.cacheFirst,
        limit: INBOX_LIMIT,
        chunkSize: REPLY_CHUNK_SIZE,
        kinds: ALL_REPLY_KINDS,
        addressCoordinates: discoveredCoords,
      }),
      nostr.fetchReactionsForEvents(discoveredPostIds, {
        since,
        forceRelay: fetchOpts.forceRelay,
        cacheFirst: fetchOpts.cacheFirst,
        maxTargets: VOTE_TARGET_LIMIT,
      }),
    ]);
    for (const event of [...moreReplies, ...moreReactions]) {
      if (event.pubkey === viewerPubkey) continue;
      if (event.created_at < since) continue;
      candidatesById.set(event.id, event);
    }

    const extraParentIds = new Set<string>();
    for (const event of candidatesById.values()) {
      const parentId = getNotificationParentId(event, coordToId);
      if (parentId && !parentEvents.has(parentId)) extraParentIds.add(parentId);
    }
    if (extraParentIds.size > 0) {
      const moreParents = await fetchEventsByIds(extraParentIds, fetchOpts);
      for (const [id, event] of moreParents) {
        parentEvents.set(id, event);
        if (event.pubkey === viewerPubkey) userPosts.set(id, event);
      }
      userPostIds.clear();
      for (const id of userPosts.keys()) userPostIds.add(id);
      coordToId = buildCoordinateToEventId(userPosts.values());
    }
  }

  const threadKindCache = new Map<string, number>();
  const threadIds = new Set<string>();
  for (const event of candidatesById.values()) {
    const threadId = getRootThreadId(event);
    if (threadId) threadIds.add(threadId);
  }
  await ensureThreadKinds(threadIds, threadKindCache);

  return {
    since,
    fetchOpts,
    userPosts,
    userPostIds,
    coordToId,
    parentEvents,
    candidatesById,
    threadKindCache,
  };
}

function buildBoardNotificationsFromExpandedData(
  data: ExpandedNotificationData,
  viewerPubkey: string,
): BoardNotificationItem[] {
  const userPosts = new Map<string, Event>();
  loadCachedBoardPosts(viewerPubkey, userPosts);
  for (const [id, event] of data.userPosts) {
    if (event.pubkey !== viewerPubkey) continue;
    if (event.kind === KIND.THREAD || event.kind === KIND.COMMENT) userPosts.set(id, event);
  }

  const commentById = new Map<string, Event>();
  for (const event of data.candidatesById.values()) {
    if (event.kind !== KIND.COMMENT) continue;
    if (event.pubkey === viewerPubkey) continue;
    if (event.created_at < data.since) continue;
    commentById.set(event.id, event);
  }
  const inboxComments = [...commentById.values()];

  const boardInbox = inboxComments.filter((comment) => {
    const threadId = getRootThreadId(comment);
    return threadId != null && isKind11Thread(threadId, data.threadKindCache);
  });

  const coordToId = buildCoordinateToEventId(userPosts.values());

  const replyComments: Event[] = [];
  for (const comment of boardInbox) {
    const threadId = getRootThreadId(comment)!;
    const targetId = boardReplyTargetId(comment, threadId, coordToId);
    if (userPosts.has(targetId)) replyComments.push(comment);
  }

  const replyIds = new Set(replyComments.map((c) => c.id));
  const mentionComments = boardInbox.filter(
    (comment) => !replyIds.has(comment.id) && hasPTag(comment, viewerPubkey),
  );

  const userPostIdSet = new Set(userPosts.keys());
  const voteCandidates = [...data.candidatesById.values()].filter((event) => {
    if (event.kind !== KIND.REACTION) return false;
    if (event.pubkey === viewerPubkey) return false;
    if (!normalizeVoteContent(event.content)) return false;
    return reactionTargetId(event, userPostIdSet) != null;
  });

  return buildBoardNotificationItems(
    viewerPubkey,
    userPosts,
    mentionComments,
    replyComments,
    voteCandidates,
    data.threadKindCache,
    coordToId,
    data.since,
  );
}

export async function fetchBoardNotifications(
  viewerPubkey: string,
  age: NotificationAge = DEFAULT_QUERY_AGE,
  opts?: { forceRelay?: boolean; cacheFirst?: boolean },
): Promise<BoardNotificationItem[]> {
  await eventCache.whenReady();
  const since = notificationSinceForAge(age);
  const fetchOpts = {
    forceRelay: opts?.forceRelay ?? false,
    cacheFirst: opts?.cacheFirst ?? false,
  };

  const userPosts = new Map<string, Event>();
  loadCachedBoardPosts(viewerPubkey, userPosts);
  const addressCoordinates = addressCoordinatesForPosts(userPosts.values());

  const [inboxEvents, eReplyComments] = await Promise.all([
    nostr.fetchEvents(
      [
        { kinds: [KIND.COMMENT], '#p': [viewerPubkey], limit: INBOX_LIMIT, since },
        { kinds: [KIND.COMMENT], '#P': [viewerPubkey], limit: INBOX_LIMIT, since },
      ] as Filter[],
      true,
      fetchOpts,
    ),
    userPosts.size > 0 || addressCoordinates.length > 0
      ? nostr.fetchRepliesToPosts([...userPosts.keys()], {
          since,
          forceRelay: fetchOpts.forceRelay,
          limit: INBOX_LIMIT,
          chunkSize: REPLY_CHUNK_SIZE,
          kinds: [KIND.COMMENT],
          addressCoordinates,
        })
      : Promise.resolve([]),
  ]);

  const commentById = new Map<string, Event>();
  for (const event of [...inboxEvents, ...eReplyComments]) {
    if (event.kind !== KIND.COMMENT) continue;
    if (event.pubkey === viewerPubkey) continue;
    if (event.created_at < since) continue;
    commentById.set(event.id, event);
  }
  const inboxComments = [...commentById.values()];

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

  let coordToId = buildCoordinateToEventId(userPosts.values());

  const targetIds = new Set<string>();
  for (const comment of boardInbox) {
    const threadId = getRootThreadId(comment)!;
    targetIds.add(boardReplyTargetId(comment, threadId, coordToId));
  }

  if (targetIds.size > 0) {
    const parents = await fetchEventsByIds(targetIds, fetchOpts);
    for (const [id, event] of parents) {
      if (event.pubkey === viewerPubkey) userPosts.set(id, event);
    }
  }

  coordToId = buildCoordinateToEventId(userPosts.values());

  const replyComments: Event[] = [];
  for (const comment of boardInbox) {
    const threadId = getRootThreadId(comment)!;
    const targetId = boardReplyTargetId(comment, threadId, coordToId);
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

  return buildBoardNotificationItems(
    viewerPubkey,
    userPosts,
    mentionComments,
    replyComments,
    voteCandidates,
    threadKindCache,
    coordToId,
    since,
  );
}

export async function fetchAllNotifications(
  viewerPubkey: string,
  age: NotificationAge = DEFAULT_QUERY_AGE,
  opts?: { forceRelay?: boolean; cacheFirst?: boolean },
): Promise<AllNotificationItem[]> {
  await eventCache.whenReady();
  const data = await fetchExpandedNotificationData(viewerPubkey, age, opts);
  return buildAllNotificationItems(
    [...data.candidatesById.values()],
    data.parentEvents,
    data.threadKindCache,
    viewerPubkey,
    data.userPostIds,
    data.coordToId,
    data.since,
  );
}

export async function fetchNotifications(
  viewerPubkey: string,
  age: NotificationAge = DEFAULT_QUERY_AGE,
  opts?: { forceRelay?: boolean; cacheFirst?: boolean; scope?: NotificationScope },
): Promise<NotificationItem[]> {
  const scope = opts?.scope ?? 'board';
  if (scope === 'board') {
    return fetchBoardNotifications(viewerPubkey, age, opts);
  }

  await eventCache.whenReady();
  const data = await fetchExpandedNotificationData(viewerPubkey, age, opts);
  const board = buildBoardNotificationsFromExpandedData(data, viewerPubkey);
  const all = buildAllNotificationItems(
    [...data.candidatesById.values()],
    data.parentEvents,
    data.threadKindCache,
    viewerPubkey,
    data.userPostIds,
    data.coordToId,
    data.since,
  );
  const boardEventIds = new Set(board.map((item) => item.event.id));
  const extra = all.filter((item) => !boardEventIds.has(item.event.id));
  return [...board, ...extra].sort((a, b) => b.created_at - a.created_at);
}

/** Board-only: kind 11 threads and kind 1111 comments whose root is kind 11. */
export function isBoardScopedNotification(item: NotificationItem): item is BoardNotificationItem {
  return item.scope === 'board';
}
