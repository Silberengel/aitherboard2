import type { Event } from 'nostr-tools';
import { nostr } from '../nostr/client';
import { jumbleUserUrl } from '../nostr/jumble-links';
import { threadUrl } from '../router';
import { escapeHtml, formatTime, shortId, truncate } from '../types';
import { copyNeventButtonHtml } from './event-copy';

export function authorBadgeHtml(profile: Event | undefined, pubkey: string): string {
  const name = nostr.displayName(profile, pubkey);
  const npub = nostr.npub(pubkey);
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(npub)}">${escapeHtml(name)}</a>`;
}

export function authorListHtml(profile: Event | undefined, pubkey: string, maxLen = 100): string {
  const name = nostr.displayName(profile, pubkey);
  const npub = nostr.npub(pubkey);
  const short = truncate(name, maxLen);
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(name)}">${escapeHtml(short)}</a>`;
}

export function postIdButton(eventId: string): string {
  return `<button type="button" class="post-id mono" data-reply-to="${escapeHtml(eventId)}" title="Reply to this event">${escapeHtml(shortId(eventId))}</button>`;
}

function parentRefAnchorHtml(parentId: string): string {
  return `<a class="parent-ref" href="#post-${escapeHtml(parentId)}" data-post-ref="${escapeHtml(parentId)}">&gt;&gt;${escapeHtml(shortId(parentId))}</a>`;
}

function parentRefThreadHtml(threadId: string, postId?: string | null): string {
  return `<a class="parent-ref" href="${escapeHtml(threadUrl(threadId, postId ?? undefined))}">&gt;&gt;thread</a>`;
}

export interface PostHeaderOptions {
  /** Parent post id (lowercase `e` tag), or scroll target in thread mode. */
  parentId?: string | null;
  /** 'anchor' for in-thread refs; 'thread' for notification thread links. */
  parentRefMode?: 'anchor' | 'thread';
  /** Required when parentRefMode is 'thread'. */
  threadId?: string;
  labelHtml?: string;
}

export function renderPostHeader(
  event: Event,
  profiles: Map<string, Event>,
  votesHtml: string,
  opts: PostHeaderOptions = {},
): string {
  const { parentId = null, parentRefMode = 'anchor', threadId, labelHtml } = opts;
  const parentRef =
    parentRefMode === 'thread'
      ? threadId && parentId
        ? parentRefThreadHtml(threadId, parentId)
        : ''
      : parentId == null
        ? ''
        : parentRefAnchorHtml(parentId);

  return `
    <div class="post-head">
      ${votesHtml}
      <div class="post-meta">
        ${labelHtml ? `<span class="notification-kind muted">${labelHtml}</span>` : ''}
        ${authorBadgeHtml(profiles.get(event.pubkey), event.pubkey)}
        <span class="mono">${formatTime(event.created_at)}</span>
        ${postIdButton(event.id)}
        ${copyNeventButtonHtml(event.id)}
        ${parentRef}
      </div>
    </div>
  `;
}
