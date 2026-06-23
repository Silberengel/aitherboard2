import type { Event } from 'nostr-tools';
import { encodeNevent } from './event-copy';
import { jumbleNoteUrl } from '../nostr/jumble-links';
import {
  cardKindLabel,
  extractDisplayFields,
  listNotificationSummary,
  repostedKindTag,
  zapAmountMsats,
} from '../nostr/notification-target';
import type { AllNotificationItem } from '../nostr/notifications';
import { normalizeVoteContent } from '../nostr/votes';
import { threadUrl } from '../router';
import { escapeHtml, formatTime, threadTitle, truncate } from '../types';
import { authorBadgeHtml, postIdButton } from './post-ui';
import { copyNeventButtonHtml } from './event-copy';

export const NOTIFICATION_QUOTE_MAX_CHARS = 250;

/** Plain-text hint for the post being responded to (not full rendered body). */
export function notificationQuotePreview(event: Event): string {
  const text = event.content.trim();
  if (text) return escapeHtml(truncate(text, NOTIFICATION_QUOTE_MAX_CHARS));
  return '<span class="muted">(no text)</span>';
}

export function respondingToHtml(parentId: string): string {
  let nevent: string;
  try {
    nevent = encodeNevent(parentId);
  } catch {
    nevent = parentId.slice(0, 16) + '…';
  }
  const href = jumbleNoteUrl(nevent);
  return `<p class="notification-responding-to muted">Responding to <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="mono">${escapeHtml(nevent)}</a></p>`;
}

function respondingToBanner(item: AllNotificationItem): string {
  return item.parentId ? respondingToHtml(item.parentId) : '';
}

function previewFieldsHtml(event: Event, maxContent = 280): string {
  const fields = extractDisplayFields(event);
  if (fields.length === 0) return '<p class="muted">(no preview)</p>';

  return fields
    .map((field) => {
      if (field.label === 'image') {
        const url = escapeHtml(field.value);
        return `<p class="notification-field"><span class="notification-field-label">${escapeHtml(field.label)}</span> <a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a></p>`;
      }
      const value =
        field.label === 'content' ? escapeHtml(truncate(field.value, maxContent)) : escapeHtml(field.value);
      return `<p class="notification-field"><span class="notification-field-label">${escapeHtml(field.label)}</span> ${value}</p>`;
    })
    .join('');
}

function jsonAccordionHtml(event: Event): string {
  const json = escapeHtml(JSON.stringify(event, null, 2));
  return `<details class="notification-json-details">
    <summary>Full event JSON</summary>
    <pre class="notification-json mono">${json}</pre>
  </details>`;
}

function cardHeadHtml(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  extraLabel?: string,
  showReply = false,
): string {
  const kindLabel = cardKindLabel(item.cardKind);
  return `<div class="notification-card-head">
    <span class="notification-kind">${escapeHtml(kindLabel)}${extraLabel ? ` · ${escapeHtml(extraLabel)}` : ''}</span>
    ${authorBadgeHtml(profiles.get(item.event.pubkey), item.event.pubkey)}
    <span class="mono">${formatTime(item.event.created_at)}</span>
    ${showReply ? postIdButton(item.event.id) : ''}
    ${copyNeventButtonHtml(item.event.id)}
  </div>`;
}

function renderReactionCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodyHtml?: string,
  showReply = false,
): string {
  const vote = normalizeVoteContent(item.event.content);
  const indicator = vote === '+' ? '▲' : vote === '-' ? '▼' : item.event.content.trim() || '♥';
  return `<article class="notification-card notification-card-reaction" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, undefined, showReply)}
    <p class="notification-card-body"><span class="vote-indicator mono">${escapeHtml(indicator)}</span> reacted</p>
    ${bodyHtml ? `<blockquote class="notification-target-preview">${bodyHtml}</blockquote>` : ''}
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderZapCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  showReply = false,
): string {
  const msats = zapAmountMsats(item.event);
  const amount =
    msats != null ? `${(msats / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 })} sats` : 'Zap';
  return `<article class="notification-card notification-card-zap" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, undefined, showReply)}
    <p class="notification-card-body">⚡ ${escapeHtml(amount)}</p>
    ${item.event.content.trim() ? `<p class="notification-field">${escapeHtml(truncate(item.event.content, 200))}</p>` : ''}
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderForumCommentCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodyHtml: string,
  threads: Map<string, Event>,
  showReply = false,
): string {
  const threadLink =
    item.threadId && item.cardKind === 'forum-comment-board'
      ? (() => {
          const thread = threads.get(item.threadId!);
          const label = thread ? truncate(threadTitle(thread), 50) : item.threadId!.slice(0, 12) + '…';
          return `<p class="notification-card-context muted"><a href="${escapeHtml(threadUrl(item.threadId!))}">${escapeHtml(label)}</a></p>`;
        })()
      : '';

  return `<article class="notification-card notification-card-comment" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, undefined, showReply)}
    ${threadLink}
    <div class="notification-card-body post-body">${bodyHtml}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderNoteCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodyHtml: string,
  showReply = false,
): string {
  return `<article class="notification-card notification-card-note" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, undefined, showReply)}
    <div class="notification-card-body post-body">${bodyHtml}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function repostPreviewHtml(event: Event): string {
  const raw = event.content.trim();
  if (!raw) return '<p class="muted">(empty repost)</p>';
  try {
    const embedded = JSON.parse(raw) as { content?: string };
    if (typeof embedded.content === 'string' && embedded.content.trim()) {
      return `<p class="notification-field">${escapeHtml(truncate(embedded.content, 280))}</p>`;
    }
  } catch {
    // content is plain text, not embedded JSON
  }
  return `<p class="notification-field">${escapeHtml(truncate(raw, 280))}</p>`;
}

function renderRepostCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  showReply = false,
): string {
  const repostedKind = repostedKindTag(item.event);
  const extra =
    item.cardKind === 'generic-repost' && repostedKind ? `reposted kind ${repostedKind}` : undefined;
  return `<article class="notification-card notification-card-repost" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, extra, showReply)}
    <div class="notification-card-body">${repostPreviewHtml(item.event)}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderListCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  summary: string,
  showReply = false,
): string {
  return `<article class="notification-card notification-card-list" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, undefined, showReply)}
    <p class="notification-card-body">${escapeHtml(summary)}</p>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderGenericCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  showReply = false,
): string {
  return `<article class="notification-card notification-card-generic" id="notification-${escapeHtml(item.id)}">
    ${respondingToBanner(item)}
    ${cardHeadHtml(item, profiles, `kind ${item.event.kind}`, showReply)}
    <div class="notification-card-body">${previewFieldsHtml(item.event)}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

export function renderAllNotificationCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodies: Map<string, string>,
  threads: Map<string, Event>,
  showReply = false,
  viewerPubkey = '',
  userPostIds: Set<string> = new Set(),
): string {
  const bodyHtml = bodies.get(item.event.id) ?? previewFieldsHtml(item.event);
  const parentPreview = item.parentEvent ? notificationQuotePreview(item.parentEvent) : undefined;

  switch (item.cardKind) {
    case 'reaction':
      return renderReactionCard(item, profiles, parentPreview, showReply);
    case 'zap':
      return renderZapCard(item, profiles, showReply);
    case 'repost':
    case 'generic-repost':
      return renderRepostCard(item, profiles, showReply);
    case 'forum-comment':
    case 'forum-comment-board':
      return renderForumCommentCard(item, profiles, bodyHtml, threads, showReply);
    case 'note-reply':
    case 'quote':
    case 'note':
      return renderNoteCard(item, profiles, bodyHtml, showReply);
    case 'follow-list':
    case 'mute-list':
    case 'bookmark-list':
    case 'pin-list':
    case 'relay-list':
    case 'blocked-relays-list':
      return renderListCard(
        item,
        profiles,
        listNotificationSummary(item.event, viewerPubkey, userPostIds),
        showReply,
      );
    default:
      return renderGenericCard(item, profiles, showReply);
  }
}

export function allInboxContentEvents(items: AllNotificationItem[]): Event[] {
  const out: Event[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!seen.has(item.event.id)) {
      seen.add(item.event.id);
      out.push(item.event);
    }
    if (item.parentEvent && !seen.has(item.parentEvent.id)) {
      seen.add(item.parentEvent.id);
      out.push(item.parentEvent);
    }
  }
  return out;
}
