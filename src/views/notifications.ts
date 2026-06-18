import type { Event } from 'nostr-tools';
import { renderPostBodies } from '../content/render';
import { buildEmojiLookup } from '../nostr/emoji';
import { getCommentParentId } from '../nostr/comments';
import { nostr } from '../nostr/client';
import { jumbleUserUrl } from '../nostr/jumble-links';
import {
  fetchNotifications,
  loadNotificationAge,
  NOTIFICATION_AGE_OPTIONS,
  saveNotificationAge,
  type NotificationAge,
  type NotificationItem,
} from '../nostr/notifications';
import { publishComment } from '../nostr/publish';
import { getActivePubkey, resolveSigningIdentity } from '../nostr/session-identity';
import { indexReactionsByTarget, normalizeVoteContent } from '../nostr/votes';
import { threadUrl } from '../router';
import {
  escapeHtml,
  formatTime,
  loadClientTagPreference,
  saveClientTagPreference,
  shortId,
  threadTitle,
  truncate,
  CLIENT_TAG,
} from '../types';
import { bindVoteButtons, tallyForPost, voteButtonsHtml } from './vote-ui';
import { bindThreadInteractions } from './thread-ui';
import { bindMediaAttach, clearMediaAttach, isFormUploading, mediaAttachHtml } from './media-attach';
import { bindMentionAutocomplete } from './mention-autocomplete';

function authorBadgeHtml(profile: Event | undefined, pubkey: string): string {
  const name = nostr.displayName(profile, pubkey);
  const npub = nostr.npub(pubkey);
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(npub)}">${escapeHtml(name)}</a>`;
}

function postIdButton(eventId: string): string {
  return `<button type="button" class="post-id mono" data-reply-to="${escapeHtml(eventId)}" title="Reply to this event">${escapeHtml(shortId(eventId))}</button>`;
}

function renderPostHeader(
  event: Event,
  profiles: Map<string, Event>,
  parentId: string | null,
  votesHtml: string,
  labelHtml?: string,
): string {
  return `
    <div class="post-head">
      ${votesHtml}
      <div class="post-meta">
        ${labelHtml ? `<span class="notification-kind muted">${labelHtml}</span>` : ''}
        ${authorBadgeHtml(profiles.get(event.pubkey), event.pubkey)}
        <span class="mono">${formatTime(event.created_at)}</span>
        ${postIdButton(event.id)}
        ${parentId ? `<a class="parent-ref" href="${escapeHtml(threadUrl(parentId))}">&gt;&gt;thread</a>` : ''}
      </div>
    </div>
  `;
}

function voteLabel(vote: Event): string {
  const v = normalizeVoteContent(vote.content);
  if (v === '+') return 'Upvoted';
  if (v === '-') return 'Downvoted';
  return 'Voted on';
}

function renderVoteNotification(
  item: NotificationItem,
  profiles: Map<string, Event>,
  threads: Map<string, Event>,
  targetPreview: string,
): string {
  const target = item.targetEvent!;
  const thread = threads.get(item.threadId);
  const targetLabel = target.kind === 11 ? 'your thread' : 'your reply';
  const threadLabel = thread ? truncate(threadTitle(thread), 50) : shortId(item.threadId);

  return `
    <article class="notification notification-vote" id="notification-${escapeHtml(item.id)}">
      <div class="notification-vote-head">
        <span class="vote-indicator mono">${normalizeVoteContent(item.event.content) === '+' ? '▲' : '▼'}</span>
        ${authorBadgeHtml(profiles.get(item.event.pubkey), item.event.pubkey)}
        <span class="mono">${formatTime(item.event.created_at)}</span>
      </div>
      <p class="notification-vote-context muted">
        ${escapeHtml(voteLabel(item.event))} ${targetLabel} in
        <a href="${escapeHtml(threadUrl(item.threadId))}">${escapeHtml(threadLabel)}</a>
      </p>
      <blockquote class="notification-target-preview">${targetPreview}</blockquote>
      <p class="notification-actions">
        <a href="${escapeHtml(threadUrl(item.threadId, target.id))}">View in thread</a>
      </p>
    </article>
  `;
}

function renderPostNotification(
  item: NotificationItem,
  profiles: Map<string, Event>,
  bodies: Map<string, string>,
  reactionsByTarget: Map<string, Event[]>,
  postIdSet: Set<string>,
  viewerPubkey: string,
  threads: Map<string, Event>,
): string {
  const event = item.event;
  const thread = threads.get(item.threadId);
  const threadLink = thread
    ? `<a href="${escapeHtml(threadUrl(item.threadId))}">${escapeHtml(truncate(threadTitle(thread), 50))}</a>`
    : `<a href="${escapeHtml(threadUrl(item.threadId))}">thread</a>`;
  const labelHtml =
    item.kind === 'reply'
      ? `Reply in ${threadLink}`
      : `Mention in ${threadLink}`;

  return `
    <article class="post reply notification-post" id="post-${escapeHtml(event.id)}" data-thread-id="${escapeHtml(item.threadId)}">
      ${renderPostHeader(
        event,
        profiles,
        getCommentParentId(event, item.threadId),
        voteButtonsHtml(event.id, tallyForPost(reactionsByTarget, event.id, postIdSet, viewerPubkey)),
        labelHtml,
      )}
      <div class="post-body">${bodies.get(event.id) ?? ''}</div>
    </article>
  `;
}

function replyFormHtml(): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="notifications-reply-form" hidden>
      <h3 id="notifications-reply-title">Post a reply</h3>
      <p class="reply-context" id="notifications-reply-context">
        Replying to <strong id="notifications-reply-label"></strong>
        <button type="button" class="reply-context-clear" data-action="clear-reply-target" title="Clear reply target">×</button>
      </p>
      <div class="form-row">
        <label for="notifications-reply-content">Comment</label>
        ${mediaAttachHtml()}
        <textarea id="notifications-reply-content" name="content" rows="6" required placeholder="Type @ to mention someone"></textarea>
      </div>
      <div class="form-row form-row-inline">
        <label class="checkbox-label">
          <input type="checkbox" name="includeClientTag" ${includeClient ? 'checked' : ''} />
          Include <span class="mono">client:${escapeHtml(CLIENT_TAG)}</span> tag
        </label>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn-primary" disabled>Post</button>
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
}

type ReplyTarget = { id: string; pubkey: string; kind: number; label: string; threadId: string };

function bindNotificationsReply(
  root: ParentNode,
  items: NotificationItem[],
  threads: Map<string, Event>,
  onSuccess: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#notifications-reply-form');
  if (!form) return;

  const targets = new Map<string, ReplyTarget>();
  for (const item of items) {
    if (item.kind === 'vote') continue;
    targets.set(item.event.id, {
      id: item.event.id,
      pubkey: item.event.pubkey,
      kind: item.event.kind,
      label: shortId(item.event.id),
      threadId: item.threadId,
    });
  }

  let replyTarget: ReplyTarget | null = null;
  const labelEl = form.querySelector('#notifications-reply-label')!;
  const statusEl = form.querySelector('.form-status')!;
  const submitBtn = form.querySelector<HTMLButtonElement>('.btn-primary')!;

  const setReplyTarget = (target: ReplyTarget | null): void => {
    replyTarget = target;
    form.hidden = !target;
    labelEl.textContent = target?.label ?? '';
    submitBtn.disabled = !target;
  };

  bindMediaAttach(form, '[name="content"]', (msg, isError) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  });
  bindMentionAutocomplete(form.querySelector('textarea')!);

  form.querySelector('[data-action="clear-reply-target"]')?.addEventListener('click', () => {
    setReplyTarget(null);
  });

  form.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    if (isFormUploading(form)) return;
    (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
    clearMediaAttach(form);
    statusEl.textContent = '';
  });

  root.querySelectorAll<HTMLButtonElement>('.post-id[data-reply-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.replyTo;
      if (!id) return;
      const target = targets.get(id);
      if (!target) return;
      setReplyTarget(target);
      form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      form.querySelector('textarea')?.focus();
    });
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void (async () => {
      if (isFormUploading(form)) {
        statusEl.textContent = 'Wait for uploads to finish';
        statusEl.classList.add('error');
        return;
      }

      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!content) return;
      if (!replyTarget) {
        statusEl.textContent = 'Select a post to reply to first';
        statusEl.classList.add('error');
        return;
      }

      const thread = threads.get(replyTarget.threadId);
      if (!thread) {
        statusEl.textContent = 'Thread not found';
        statusEl.classList.add('error');
        return;
      }

      const includeClientTag =
        (form.querySelector('[name="includeClientTag"]') as HTMLInputElement)?.checked ?? false;
      saveClientTagPreference(includeClientTag);

      const parent =
        replyTarget.id !== thread.id
          ? { id: replyTarget.id, pubkey: replyTarget.pubkey, kind: replyTarget.kind }
          : undefined;

      form.querySelectorAll('button, textarea').forEach((el) => {
        (el as HTMLButtonElement).disabled = true;
      });
      statusEl.textContent = 'Signing & publishing…';
      statusEl.classList.remove('error');

      try {
        await resolveSigningIdentity(true);
        await publishComment({ thread, parent, content, includeClientTag });
        (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
        clearMediaAttach(form);
        setReplyTarget(null);
        statusEl.textContent = 'Posted!';
        form.querySelectorAll('button, textarea').forEach((el) => {
          (el as HTMLButtonElement).disabled = false;
        });
        onSuccess();
      } catch (err) {
        statusEl.textContent = String(err);
        statusEl.classList.add('error');
        form.querySelectorAll('button, textarea').forEach((el) => {
          (el as HTMLButtonElement).disabled = false;
        });
      }
    })();
  });
}

let notificationsRenderGen = 0;

function notificationAgeSelectHtml(selected: NotificationAge): string {
  return `
    <div class="toolbar notification-toolbar">
      <label for="notification-age">Show</label>
      <select id="notification-age" class="notification-age-select">
        ${NOTIFICATION_AGE_OPTIONS.map(
          (opt) =>
            `<option value="${escapeHtml(opt.value)}"${opt.value === selected ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`,
        ).join('')}
      </select>
    </div>
  `;
}

export async function renderNotifications(root: HTMLElement): Promise<void> {
  const gen = ++notificationsRenderGen;
  let age = loadNotificationAge();

  root.innerHTML = `
    <header class="site-header compact">
      <nav class="breadcrumb"><a href="#/">aitherboard</a><span class="nav-sep"> / </span>notifications</nav>
    </header>
    <main>
      <section class="panel">
        <h2>Notifications</h2>
        ${notificationAgeSelectHtml(age)}
        <div id="notification-list"><p class="muted">Loading…</p></div>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const listEl = panel.querySelector('#notification-list')!;
  const ageSelect = panel.querySelector<HTMLSelectElement>('#notification-age')!;
  const viewerPubkey = getActivePubkey();

  async function loadList(nextAge: NotificationAge): Promise<void> {
    age = nextAge;
    listEl.innerHTML = '<p class="muted">Loading…</p>';

    try {
      const items = await fetchNotifications(viewerPubkey, age);
      if (gen !== notificationsRenderGen) return;

      const threadIds = [...new Set(items.map((i) => i.threadId))];
      const threadEvents = await Promise.all(threadIds.map((id) => nostr.fetchThread(id)));
      if (gen !== notificationsRenderGen) return;
      const threads = new Map(threadEvents.filter((t): t is Event => !!t).map((t) => [t.id, t]));

      const postItems = items.filter((i) => i.kind !== 'vote');
      const postEvents = postItems.map((i) => i.event);
      const targetEvents = items.filter((i) => i.kind === 'vote').map((i) => i.targetEvent!);
      const allContentEvents = [...postEvents, ...targetEvents];
      const postIds = postEvents.map((e) => e.id);

      const pubkeys = [
        ...new Set([
          ...items.map((i) => i.event.pubkey),
          ...postEvents.map((e) => e.pubkey),
          ...targetEvents.map((e) => e.pubkey),
        ]),
      ];

      const [reactions, profiles, emoji] = await Promise.all([
        nostr.fetchReactionsForEvents(postIds),
        nostr.fetchProfiles(pubkeys),
        buildEmojiLookup(allContentEvents),
      ]);
      if (gen !== notificationsRenderGen) return;

      const postIdSet = new Set(postIds);
      const reactionsByTarget = indexReactionsByTarget(reactions, postIdSet);
      const bodies = await renderPostBodies(allContentEvents, emoji);
      const voteTargets = new Map(postEvents.map((e) => [e.id, e]));

      const replyForm = panel.querySelector('#notifications-reply-form');
      if (!replyForm) {
        listEl.insertAdjacentHTML('beforebegin', replyFormHtml());
      }

      listEl.innerHTML =
        items.length === 0
          ? '<p class="muted">Nothing in this period — replies, mentions, and votes on your posts will show up here.</p>'
          : items
              .map((item) =>
                item.kind === 'vote'
                  ? renderVoteNotification(
                      item,
                      profiles,
                      threads,
                      bodies.get(item.targetEvent!.id) ??
                        escapeHtml(truncate(item.targetEvent!.content, 120)),
                    )
                  : renderPostNotification(
                      item,
                      profiles,
                      bodies,
                      reactionsByTarget,
                      postIdSet,
                      viewerPubkey,
                      threads,
                    ),
              )
              .join('');

      bindVoteButtons(panel, voteTargets, reactionsByTarget, postIdSet);
      bindThreadInteractions(panel);
      bindNotificationsReply(panel, items, threads, () => {
        void loadList(age);
      });
    } catch (err) {
      if (gen !== notificationsRenderGen) return;
      listEl.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
    }
  }

  ageSelect.addEventListener('change', () => {
    const next = ageSelect.value as NotificationAge;
    if (!NOTIFICATION_AGE_OPTIONS.some((o) => o.value === next)) return;
    saveNotificationAge(next);
    void loadList(next);
  });

  await loadList(age);
}
