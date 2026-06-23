import type { Event } from 'nostr-tools';
import { encodeNevent } from './event-copy';
import { jumbleNoteUrl } from '../nostr/jumble-links';
import {
  cardKindLabel,
  extractDisplayFields,
  repostedKindTag,
  zapAmountMsats,
} from '../nostr/notification-target';
import type { AllNotificationItem } from '../nostr/notifications';
import { normalizeVoteContent } from '../nostr/votes';
import { threadUrl } from '../router';
import { escapeHtml, formatTime, threadTitle, truncate } from '../types';
import { authorBadgeHtml } from './post-ui';
import { copyNeventButtonHtml } from './event-copy';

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
): string {
  const kindLabel = cardKindLabel(item.cardKind);
  return `<div class="notification-card-head">
    <span class="notification-kind">${escapeHtml(kindLabel)}${extraLabel ? ` · ${escapeHtml(extraLabel)}` : ''}</span>
    ${authorBadgeHtml(profiles.get(item.event.pubkey), item.event.pubkey)}
    <span class="mono">${formatTime(item.event.created_at)}</span>
    ${copyNeventButtonHtml(item.event.id)}
  </div>`;
}

function renderReactionCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodyHtml?: string,
): string {
  const vote = normalizeVoteContent(item.event.content);
  const indicator = vote === '+' ? '▲' : vote === '-' ? '▼' : item.event.content.trim() || '♥';
  return `<article class="notification-card notification-card-reaction" id="notification-${escapeHtml(item.id)}">
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles)}
    <p class="notification-card-body"><span class="vote-indicator mono">${escapeHtml(indicator)}</span> reacted</p>
    ${bodyHtml ? `<blockquote class="notification-target-preview">${bodyHtml}</blockquote>` : ''}
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderZapCard(item: AllNotificationItem, profiles: Map<string, Event>): string {
  const msats = zapAmountMsats(item.event);
  const amount =
    msats != null ? `${(msats / 1000).toLocaleString(undefined, { maximumFractionDigits: 0 })} sats` : 'Zap';
  return `<article class="notification-card notification-card-zap" id="notification-${escapeHtml(item.id)}">
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles)}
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
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles)}
    ${threadLink}
    <div class="notification-card-body post-body">${bodyHtml}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderNoteCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodyHtml: string,
): string {
  return `<article class="notification-card notification-card-note" id="notification-${escapeHtml(item.id)}">
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles)}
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

function renderRepostCard(item: AllNotificationItem, profiles: Map<string, Event>): string {
  const repostedKind = repostedKindTag(item.event);
  const extra =
    item.cardKind === 'generic-repost' && repostedKind ? `reposted kind ${repostedKind}` : undefined;
  return `<article class="notification-card notification-card-repost" id="notification-${escapeHtml(item.id)}">
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles, extra)}
    <div class="notification-card-body">${repostPreviewHtml(item.event)}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

function renderGenericCard(item: AllNotificationItem, profiles: Map<string, Event>): string {
  return `<article class="notification-card notification-card-generic" id="notification-${escapeHtml(item.id)}">
    ${respondingToHtml(item.parentId)}
    ${cardHeadHtml(item, profiles, `kind ${item.event.kind}`)}
    <div class="notification-card-body">${previewFieldsHtml(item.event)}</div>
    ${jsonAccordionHtml(item.event)}
  </article>`;
}

export function renderAllNotificationCard(
  item: AllNotificationItem,
  profiles: Map<string, Event>,
  bodies: Map<string, string>,
  threads: Map<string, Event>,
): string {
  const bodyHtml = bodies.get(item.event.id) ?? previewFieldsHtml(item.event);
  const parentPreview = item.parentEvent
    ? bodies.get(item.parentEvent.id) ?? escapeHtml(truncate(item.parentEvent.content, 120))
    : undefined;

  switch (item.cardKind) {
    case 'reaction':
      return renderReactionCard(item, profiles, parentPreview);
    case 'zap':
      return renderZapCard(item, profiles);
    case 'repost':
    case 'generic-repost':
      return renderRepostCard(item, profiles);
    case 'forum-comment':
    case 'forum-comment-board':
      return renderForumCommentCard(item, profiles, bodyHtml, threads);
    case 'note-reply':
    case 'quote':
    case 'note':
      return renderNoteCard(item, profiles, bodyHtml);
    default:
      return renderGenericCard(item, profiles);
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
