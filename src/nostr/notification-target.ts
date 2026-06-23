import type { Event } from 'nostr-tools';
import { getCommentReplyTargetId } from './comments';
import { KIND, tagValues } from '../types';

/** Kinds we scan in cache when looking for the viewer's prior posts. */
export const CACHED_AUTHOR_KINDS = [
  KIND.NOTE,
  KIND.REPOST,
  KIND.THREAD,
  KIND.COMMENT,
  30023,
  9802,
] as const;

export type AllNotificationCardKind =
  | 'reaction'
  | 'repost'
  | 'generic-repost'
  | 'forum-comment'
  | 'forum-comment-board'
  | 'note-reply'
  | 'quote'
  | 'note'
  | 'zap'
  | 'follow-list'
  | 'mute-list'
  | 'bookmark-list'
  | 'pin-list'
  | 'relay-list'
  | 'blocked-relays-list'
  | 'generic';

/** NIP-33-style `a` coordinates and informal variants some clients use for kind 1. */
export function addressCoordinatesForEvent(event: Event): string[] {
  const out = new Set<string>();
  const d = tagValues(event, 'd')[0]?.trim();
  if (d) out.add(`${event.kind}:${event.pubkey}:${d}`);
  if (event.kind === KIND.NOTE || event.kind === KIND.THREAD || event.kind === KIND.COMMENT) {
    out.add(`${event.kind}:${event.pubkey}:${event.id}`);
    out.add(`${event.kind}:${event.pubkey}:`);
  }
  return [...out];
}

export function addressCoordinatesForPosts(posts: Iterable<Event>): string[] {
  const out = new Set<string>();
  for (const post of posts) {
    for (const coord of addressCoordinatesForEvent(post)) out.add(coord);
  }
  return [...out];
}

export function buildCoordinateToEventId(posts: Iterable<Event>): Map<string, string> {
  const map = new Map<string, string>();
  for (const post of posts) {
    for (const coord of addressCoordinatesForEvent(post)) {
      if (!map.has(coord)) map.set(coord, post.id);
    }
  }
  return map;
}

export function addressTagValues(event: Event): string[] {
  const out: string[] = [];
  for (const tag of event.tags) {
    if ((tag[0] === 'a' || tag[0] === 'A') && tag[1]) out.push(tag[1]);
  }
  return out;
}

export function getNotificationParentId(
  event: Event,
  coordToId: Map<string, string> = new Map(),
): string | null {
  if (
    event.kind === KIND.REACTION ||
    event.kind === KIND.ZAP_RECEIPT ||
    event.kind === KIND.REPOST ||
    event.kind === KIND.GENERIC_REPOST
  ) {
    const tag = event.tags.find((t) => t[0] === 'e' && t[1]);
    if (tag?.[1]) return tag[1];
    for (const coord of addressTagValues(event)) {
      const id = coordToId.get(coord);
      if (id) return id;
    }
  }

  const quote = event.tags.find((t) => t[0] === 'q' && t[1]);
  if (quote?.[1]) return quote[1];

  for (const coord of addressTagValues(event)) {
    const id = coordToId.get(coord);
    if (id) return id;
  }

  const reply = event.tags.find((t) => t[0] === 'e' && t[1] && t[1] !== event.id);
  if (reply?.[1]) return reply[1];

  if (event.kind === KIND.COMMENT) {
    const threadId = event.tags.find((t) => t[0] === 'E' && t[1])?.[1];
    if (threadId) return getCommentReplyTargetId(event, threadId);
  }

  const root = event.tags.find((t) => t[0] === 'E' && t[1]);
  if (root?.[1]) return root[1];

  return null;
}

export function hasPTag(event: Event, pubkey: string): boolean {
  return event.tags.some((t) => t[0] === 'p' && t[1] === pubkey);
}

/** True when a pubkey appears in legacy kind-3 JSON content or in `p` tags. */
export function viewerInPubkeyList(event: Event, pubkey: string): boolean {
  if (hasPTag(event, pubkey)) return true;
  if (event.kind !== KIND.CONTACT_LIST) return false;
  const raw = event.content.trim();
  if (!raw.startsWith('[')) return false;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.some((entry) => entry === pubkey);
  } catch {
    return false;
  }
}

/** True when a list event tags one of the viewer's cached posts. */
export function listReferencesViewerPost(event: Event, userPostIds: Set<string>): boolean {
  if (userPostIds.size === 0) return false;
  for (const tag of event.tags) {
    if ((tag[0] === 'e' || tag[0] === 'E') && tag[1] && userPostIds.has(tag[1])) return true;
  }
  return false;
}

/** True when a list `a` tag points at content authored by the viewer. */
export function listReferencesViewerCoordinate(event: Event, viewerPubkey: string): boolean {
  const needle = `:${viewerPubkey}:`;
  return event.tags.some(
    (tag) => (tag[0] === 'a' || tag[0] === 'A') && tag[1]?.includes(needle),
  );
}

export function listNotificationSummary(
  event: Event,
  viewerPubkey: string,
  userPostIds: Set<string> = new Set(),
): string {
  switch (event.kind) {
    case KIND.CONTACT_LIST:
      return viewerInPubkeyList(event, viewerPubkey)
        ? 'Added you to their follow list'
        : 'Updated their follow list';
    case KIND.MUTE_LIST:
      if (hasPTag(event, viewerPubkey)) return 'Added you to their mute list';
      if (listReferencesViewerPost(event, userPostIds)) return 'Muted your post';
      return 'Updated their mute list';
    case KIND.BOOKMARK_LIST:
      if (listReferencesViewerPost(event, userPostIds)) return 'Bookmarked your post';
      if (listReferencesViewerCoordinate(event, viewerPubkey)) return 'Bookmarked your post';
      if (hasPTag(event, viewerPubkey)) return 'Bookmarked one of your posts';
      return 'Updated their bookmark list';
    case KIND.PIN_LIST:
      if (listReferencesViewerPost(event, userPostIds)) return 'Pinned your post';
      return 'Updated their pin list';
    case KIND.RELAY_LIST:
      return 'Updated their relay list';
    case KIND.BLOCKED_RELAYS:
      return 'Updated their blocked relay list';
    default:
      return 'Updated their list';
  }
}

export function referencesEventId(event: Event, targetId: string): boolean {
  return event.tags.some((t) => (t[0] === 'e' || t[0] === 'E' || t[0] === 'q') && t[1] === targetId);
}

export function referencesUserPost(
  event: Event,
  userPostIds: Set<string>,
  coordToId: Map<string, string>,
): boolean {
  for (const id of userPostIds) {
    if (referencesEventId(event, id)) return true;
  }
  for (const coord of addressTagValues(event)) {
    if (coordToId.has(coord)) return true;
  }
  return false;
}

export function classifyAllCardKind(
  event: Event,
  threadIsKind11: boolean,
): AllNotificationCardKind {
  if (event.kind === KIND.REACTION) return 'reaction';
  if (event.kind === KIND.ZAP_RECEIPT) return 'zap';
  if (event.kind === KIND.REPOST) return 'repost';
  if (event.kind === KIND.GENERIC_REPOST) return 'generic-repost';
  if (event.kind === KIND.COMMENT) {
    return threadIsKind11 ? 'forum-comment-board' : 'forum-comment';
  }
  if (event.kind === KIND.NOTE) {
    if (event.tags.some((t) => t[0] === 'q' && t[1])) return 'quote';
    if (
      event.tags.some((t) => (t[0] === 'e' || t[0] === 'a' || t[0] === 'A') && t[1])
    ) {
      return 'note-reply';
    }
    return 'note';
  }
  if (event.kind === KIND.CONTACT_LIST) return 'follow-list';
  if (event.kind === KIND.MUTE_LIST) return 'mute-list';
  if (event.kind === KIND.BOOKMARK_LIST) return 'bookmark-list';
  if (event.kind === KIND.PIN_LIST) return 'pin-list';
  if (event.kind === KIND.RELAY_LIST) return 'relay-list';
  if (event.kind === KIND.BLOCKED_RELAYS) return 'blocked-relays-list';
  return 'generic';
}

export function cardKindLabel(kind: AllNotificationCardKind): string {
  switch (kind) {
    case 'reaction':
      return 'Reaction';
    case 'zap':
      return 'Zap';
    case 'repost':
      return 'Repost';
    case 'generic-repost':
      return 'Generic repost';
    case 'forum-comment-board':
      return 'Board comment';
    case 'forum-comment':
      return 'Comment';
    case 'note-reply':
      return 'Reply';
    case 'quote':
      return 'Quote';
    case 'note':
      return 'Note';
    case 'follow-list':
      return 'Follow list';
    case 'mute-list':
      return 'Mute list';
    case 'bookmark-list':
      return 'Bookmarks';
    case 'pin-list':
      return 'Pin list';
    case 'relay-list':
      return 'Relay list';
    case 'blocked-relays-list':
      return 'Blocked relays';
    default:
      return 'Event';
  }
}

export function extractDisplayFields(event: Event): Array<{ label: string; value: string }> {
  const fields: Array<{ label: string; value: string }> = [];
  for (const name of ['title', 'subject', 'description', 'summary'] as const) {
    const value = tagValues(event, name)[0];
    if (value?.trim()) fields.push({ label: name, value: value.trim() });
  }

  const image =
    tagValues(event, 'image')[0] ??
    event.tags.find((t) => t[0] === 'imeta' && t[1]?.startsWith('url '))?.[1]?.slice(4);
  if (image?.trim()) fields.push({ label: 'image', value: image.trim() });

  const content = event.content.trim();
  if (content) fields.push({ label: 'content', value: content });

  return fields;
}

export function repostedKindTag(event: Event): string | null {
  const raw = event.tags.find((t) => t[0] === 'k' && t[1])?.[1];
  return raw?.trim() || null;
}

export function zapAmountMsats(event: Event): number | null {
  const raw = tagValues(event, 'amount')[0];
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}
