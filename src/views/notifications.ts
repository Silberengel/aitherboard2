import type { Event } from 'nostr-tools';
import { renderPostBodies } from '../content/render';
import { buildEmojiLookup, getEmojiResolver, type EmojiResolver } from '../nostr/emoji';
import { getCommentParentId } from '../nostr/comments';
import { nostr } from '../nostr/client';
import {
  fetchNotifications,
  isBoardScopedNotification,
  loadNotificationAge,
  loadNotificationScope,
  saveNotificationAge,
  saveNotificationScope,
  viewerCachedPostIds,
  type AllNotificationItem,
  type BoardNotificationItem,
  type NotificationAge,
  type NotificationItem,
  type NotificationScope,
} from '../nostr/notifications';
import { queryAgeSelectHtml, QUERY_AGE_OPTIONS } from '../nostr/query-age';
import {
  publishReply,
  buildReplyDraft,
  publishNote,
  buildNoteDraft,
} from '../nostr/publish';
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
import { bindCopyNeventButtons, copyNeventButtonHtml } from './event-copy';
import { bindMediaAttach, clearMediaAttach, isFormUploading, mediaAttachHtml } from './media-attach';
import { bindMentionAutocomplete } from './mention-autocomplete';
import { bindComposePreview, composePreviewButtonsHtml, type ComposeDraftResult } from './compose-preview';
import { bindReplyToDelegation } from './forms';
import { authorBadgeHtml, postIdButton, renderPostHeader } from './post-ui';
import {
  allInboxContentEvents,
  notificationQuotePreview,
  renderAllNotificationCard,
  respondingToHtml,
} from './notification-cards';

const NOTE_COMPOSE_ICON = `<svg class="icon-edit" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25ZM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82Z"/></svg>`;

function voteLabel(vote: Event): string {
  const v = normalizeVoteContent(vote.content);
  if (v === '+') return 'Upvoted';
  if (v === '-') return 'Downvoted';
  return 'Voted on';
}

function renderVoteNotification(
  item: BoardNotificationItem,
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
      ${respondingToHtml(item.parentId)}
      <div class="notification-vote-head">
        <span class="vote-indicator mono">${normalizeVoteContent(item.event.content) === '+' ? '▲' : '▼'}</span>
        ${authorBadgeHtml(profiles.get(item.event.pubkey), item.event.pubkey)}
        <span class="mono">${formatTime(item.event.created_at)}</span>
        ${postIdButton(item.event.id)}
        ${copyNeventButtonHtml(item.event.id)}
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
  item: BoardNotificationItem,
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
      ${respondingToHtml(item.parentId)}
      ${renderPostHeader(
        event,
        profiles,
        voteButtonsHtml(event.id, tallyForPost(reactionsByTarget, event.id, postIdSet, viewerPubkey)),
        {
          parentId: getCommentParentId(event, item.threadId),
          parentRefMode: 'thread',
          threadId: item.threadId,
          labelHtml,
        },
      )}
      <div class="post-body">${bodies.get(event.id) ?? ''}</div>
    </article>
  `;
}

function noteFormHtml(): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="notifications-note-form" hidden>
      <h3>Post a note</h3>
      <div class="form-row">
        <label for="notifications-note-content">Note</label>
        ${mediaAttachHtml()}
        <textarea id="notifications-note-content" name="content" rows="6" required placeholder="Type @ to mention someone"></textarea>
      </div>
      <div class="form-row form-row-inline">
        <label class="checkbox-label">
          <input type="checkbox" name="includeClientTag" ${includeClient ? 'checked' : ''} />
          Include <span class="mono">client:${escapeHtml(CLIENT_TAG)}</span> tag
        </label>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn-primary">Post note</button>
        ${composePreviewButtonsHtml()}
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <button type="button" class="btn-cancel" data-action="cancel">Cancel</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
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
        ${composePreviewButtonsHtml()}
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
}

type ReplyTarget = {
  id: string;
  pubkey: string;
  kind: number;
  label: string;
  thread: { id: string; pubkey: string; kind: number };
};

function readStoredReplyTarget(form: HTMLFormElement): ReplyTarget | null {
  const raw = form.dataset.replyTarget;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ReplyTarget;
  } catch {
    return null;
  }
}

function storeReplyTarget(form: HTMLFormElement, target: ReplyTarget | null): void {
  if (target) {
    form.dataset.replyTarget = JSON.stringify(target);
    form.dataset.replyTo = target.id;
  } else {
    delete form.dataset.replyTarget;
    delete form.dataset.replyTo;
  }
}

function syncReplyTargetUi(
  form: HTMLFormElement,
  target: ReplyTarget | null,
  labelEl: HTMLElement,
  submitBtn: HTMLButtonElement,
): void {
  storeReplyTarget(form, target);
  form.hidden = !target;
  labelEl.textContent = target?.label ?? '';
  submitBtn.disabled = !target;
}

function notificationReplyContext(replyTarget: ReplyTarget): {
  thread: { id: string; pubkey: string; kind: number };
  parent?: { id: string; pubkey: string; kind: number };
} {
  const thread = replyTarget.thread;
  const parent =
    replyTarget.id !== thread.id
      ? { id: replyTarget.id, pubkey: replyTarget.pubkey, kind: replyTarget.kind }
      : undefined;
  return { thread, parent };
}

function replyThreadForItem(
  item: NotificationItem,
  threads: Map<string, Event>,
): { id: string; pubkey: string; kind: number } | null {
  if (isBoardScopedNotification(item)) {
    const thread = threads.get(item.threadId);
    return thread ? { id: thread.id, pubkey: thread.pubkey, kind: thread.kind } : null;
  }

  if (item.threadId) {
    const thread = threads.get(item.threadId);
    if (thread) return { id: thread.id, pubkey: thread.pubkey, kind: thread.kind };
  }

  if (item.parentEvent) {
    const parent = item.parentEvent;
    return { id: parent.id, pubkey: parent.pubkey, kind: parent.kind };
  }

  const event = item.event;
  return { id: event.id, pubkey: event.pubkey, kind: event.kind };
}

function buildReplyTargets(
  items: NotificationItem[],
  threads: Map<string, Event>,
): ReplyTarget[] {
  const out: ReplyTarget[] = [];
  for (const item of items) {
    const thread = replyThreadForItem(item, threads);
    if (!thread) continue;
    out.push({
      id: item.event.id,
      pubkey: item.event.pubkey,
      kind: item.event.kind,
      label: shortId(item.event.id),
      thread,
    });
  }
  return out;
}

function bindNotificationsReply(
  root: ParentNode,
  items: NotificationItem[],
  threads: Map<string, Event>,
  onSuccess: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#notifications-reply-form');
  if (!form) return;

  const getReplyTargets = (): ReplyTarget[] => buildReplyTargets(items, threads);

  const labelEl = form.querySelector('#notifications-reply-label') as HTMLElement;
  const statusEl = form.querySelector('.form-status')!;
  const submitBtn = form.querySelector<HTMLButtonElement>('.btn-primary')!;

  const setReplyTarget = (target: ReplyTarget | null): void => {
    syncReplyTargetUi(form, target, labelEl, submitBtn);
  };

  bindReplyToDelegation(
    root,
    () => root.querySelector('#notifications-reply-form'),
    getReplyTargets,
    (target, replyForm) => {
      setReplyTarget(target);
      replyForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
      replyForm.querySelector('textarea')?.focus();
    },
  );

  if (form.dataset.notificationsReplyBound === '1') {
    const stored = readStoredReplyTarget(form);
    if (stored) syncReplyTargetUi(form, stored, labelEl, submitBtn);
    return;
  }
  form.dataset.notificationsReplyBound = '1';

  bindMediaAttach(form, '[name="content"]', (msg, isError) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  });
  bindMentionAutocomplete(form.querySelector('textarea')!);

  const setStatus = (message: string, isError = false): void => {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
  };

  bindComposePreview(
    form,
    async (): Promise<ComposeDraftResult> => {
      if (isFormUploading(form)) {
        return { ok: false, message: 'Wait for uploads to finish' };
      }

      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!content) return { ok: false, message: 'Enter a comment' };
      const replyTarget = readStoredReplyTarget(form);
      if (!replyTarget) return { ok: false, message: 'Select a post to reply to first' };

      const includeClientTag =
        (form.querySelector('[name="includeClientTag"]') as HTMLInputElement)?.checked ?? false;
      saveClientTagPreference(includeClientTag);

      const template = await buildReplyDraft({
        ...notificationReplyContext(replyTarget),
        content,
        includeClientTag,
      });
      return { ok: true, template };
    },
    setStatus,
  );

  form.querySelector('[data-action="clear-reply-target"]')?.addEventListener('click', () => {
    setReplyTarget(null);
  });

  form.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    if (isFormUploading(form)) return;
    (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
    clearMediaAttach(form);
    setReplyTarget(null);
    statusEl.textContent = '';
    statusEl.classList.remove('error');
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
      const replyTarget = readStoredReplyTarget(form);
      if (!replyTarget) {
        statusEl.textContent = 'Select a post to reply to first';
        statusEl.classList.add('error');
        return;
      }

      const includeClientTag =
        (form.querySelector('[name="includeClientTag"]') as HTMLInputElement)?.checked ?? false;
      saveClientTagPreference(includeClientTag);

      form.querySelectorAll('button, textarea').forEach((el) => {
        (el as HTMLButtonElement).disabled = true;
      });
      statusEl.textContent = 'Signing & publishing…';
      statusEl.classList.remove('error');

      try {
        await resolveSigningIdentity(true);
        await publishReply({ ...notificationReplyContext(replyTarget), content, includeClientTag });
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

function bindNotificationsNoteCompose(
  root: ParentNode,
  onSuccess: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#notifications-note-form');
  const composeBtn = root.querySelector<HTMLButtonElement>('#notification-compose-btn');
  if (!form || !composeBtn) return;
  if (form.dataset.notificationsNoteBound === '1') return;
  form.dataset.notificationsNoteBound = '1';

  const statusEl = form.querySelector('.form-status')!;

  const setOpen = (open: boolean): void => {
    form.hidden = !open;
    composeBtn.classList.toggle('active', open);
    composeBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
      form.querySelector('textarea')?.focus();
    }
  };

  composeBtn.addEventListener('click', () => {
    setOpen(form.hidden);
  });

  bindMediaAttach(form, '[name="content"]', (msg, isError) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle('error', isError);
  });
  bindMentionAutocomplete(form.querySelector('textarea')!);

  const setStatus = (message: string, isError = false): void => {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
  };

  bindComposePreview(
    form,
    async (): Promise<ComposeDraftResult> => {
      if (isFormUploading(form)) {
        return { ok: false, message: 'Wait for uploads to finish' };
      }

      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!content) return { ok: false, message: 'Enter a note' };

      const includeClientTag =
        (form.querySelector('[name="includeClientTag"]') as HTMLInputElement)?.checked ?? false;
      saveClientTagPreference(includeClientTag);

      const template = await buildNoteDraft({ content, includeClientTag });
      return { ok: true, template };
    },
    setStatus,
  );

  form.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    if (isFormUploading(form)) return;
    (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
    clearMediaAttach(form);
    setStatus('');
    form.querySelector('textarea')?.focus();
  });

  form.querySelector('[data-action="cancel"]')?.addEventListener('click', () => {
    if (isFormUploading(form)) return;
    (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
    clearMediaAttach(form);
    setStatus('');
    setOpen(false);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void (async () => {
      if (isFormUploading(form)) {
        setStatus('Wait for uploads to finish', true);
        return;
      }

      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!content) return;

      const includeClientTag =
        (form.querySelector('[name="includeClientTag"]') as HTMLInputElement)?.checked ?? false;
      saveClientTagPreference(includeClientTag);

      form.querySelectorAll('button, textarea').forEach((el) => {
        (el as HTMLButtonElement).disabled = true;
      });
      setStatus('Signing & publishing…');

      try {
        await resolveSigningIdentity(true);
        await publishNote({ content, includeClientTag });
        (form.querySelector('textarea') as HTMLTextAreaElement).value = '';
        clearMediaAttach(form);
        setOpen(false);
        setStatus('Posted!');
        form.querySelectorAll('button, textarea').forEach((el) => {
          (el as HTMLButtonElement).disabled = false;
        });
        onSuccess();
      } catch (err) {
        setStatus(String(err), true);
        form.querySelectorAll('button, textarea').forEach((el) => {
          (el as HTMLButtonElement).disabled = false;
        });
      }
    })();
  });
}

let notificationsRenderGen = 0;

const notificationSnapshots = new Map<string, NotificationItem[]>();

function notificationSnapshotKey(
  pubkey: string,
  age: NotificationAge,
  scope: NotificationScope,
): string {
  return `${pubkey}:${age}:${scope}`;
}

function notificationItemsMatch(a: NotificationItem[], b: NotificationItem[]): boolean {
  return a.length === b.length && a.every((item, i) => item.id === b[i]?.id);
}

function emptyMessage(scope: NotificationScope): string {
  if (scope === 'all') {
    return 'Nothing in this period — board activity plus reactions, zaps, notes, and other replies will show here.';
  }
  return 'Nothing in this period — replies, mentions, and votes on your board posts will show up here.';
}

export async function renderNotifications(root: HTMLElement): Promise<void> {
  const gen = ++notificationsRenderGen;
  let age = loadNotificationAge();
  let scope = loadNotificationScope();

  root.innerHTML = `
    <header class="site-header compact">
      <nav class="breadcrumb"><a href="#/">aitherboard</a><span class="nav-sep"> / </span>notifications</nav>
    </header>
    <main>
      <section class="panel">
        <div class="notification-toolbar">
          <div class="notification-toolbar-head">
            <h2>Notifications</h2>
            <button
              type="button"
              id="notification-compose-btn"
              class="btn-icon"
              title="Post a note"
              aria-label="Post a note"
              aria-expanded="false"
            >${NOTE_COMPOSE_ICON}</button>
          </div>
          <div class="notification-toolbar-actions">
            ${queryAgeSelectHtml(age, 'notification-age')}
            <button type="button" id="notification-scope-btn" class="btn-subtle"></button>
          </div>
        </div>
        ${noteFormHtml()}
        <p class="notification-scope-hint muted" id="notification-scope-hint"></p>
        <p class="notification-load-status muted" id="notification-load-status" hidden></p>
        <div id="notification-list"><p class="muted">Preparing notifications…</p></div>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const listEl = panel.querySelector('#notification-list')!;
  const ageSelect = panel.querySelector<HTMLSelectElement>('#notification-age')!;
  const scopeBtn = panel.querySelector<HTMLButtonElement>('#notification-scope-btn')!;
  const scopeHint = panel.querySelector('#notification-scope-hint')!;
  const loadStatusEl = panel.querySelector<HTMLElement>('#notification-load-status')!;
  const viewerPubkey = getActivePubkey();

  function setLoadStatus(message: string | null): void {
    if (!message) {
      loadStatusEl.hidden = true;
      loadStatusEl.textContent = '';
      return;
    }
    loadStatusEl.textContent = message;
    loadStatusEl.hidden = false;
  }

  function isStale(loadGen: number): boolean {
    return gen !== notificationsRenderGen || loadGen !== listLoadGen;
  }

  function updateScopeUi(): void {
    if (scope === 'board') {
      scopeBtn.textContent = 'See all notifications';
      scopeHint.textContent = 'Board threads and replies on your kind 11 posts.';
    } else {
      scopeBtn.textContent = 'Board only';
      scopeHint.textContent =
        'Expanded view: board notifications plus reactions, zaps, notes, and other activity.';
    }
  }

  async function paintBoardItems(items: BoardNotificationItem[], loadGen: number): Promise<void> {
    const threadIds = [...new Set(items.map((i) => i.threadId))];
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

    async function renderBoard(data: {
      threads: Map<string, Event>;
      reactions: Event[];
      profiles: Map<string, Event>;
      emoji: EmojiResolver;
    }): Promise<void> {
      if (isStale(loadGen)) return;

      const postIdSet = new Set(postIds);
      const reactionsByTarget = indexReactionsByTarget(data.reactions, postIdSet);
      const bodies = await renderPostBodies(allContentEvents, data.emoji);
      if (isStale(loadGen)) return;

      const voteTargets = new Map(postEvents.map((e) => [e.id, e]));

      const replyForm = panel.querySelector('#notifications-reply-form');
      if (!replyForm) {
        listEl.insertAdjacentHTML('beforebegin', replyFormHtml());
      }

      listEl.innerHTML =
        items.length === 0
          ? `<p class="muted">${emptyMessage('board')}</p>`
          : items
              .map((item) =>
                item.kind === 'vote'
                  ? renderVoteNotification(
                      item,
                      data.profiles,
                      data.threads,
                      notificationQuotePreview(item.targetEvent!),
                    )
                  : renderPostNotification(
                      item,
                      data.profiles,
                      bodies,
                      reactionsByTarget,
                      postIdSet,
                      viewerPubkey,
                      data.threads,
                    ),
              )
              .join('');

      bindVoteButtons(panel, voteTargets, reactionsByTarget, postIdSet);
      bindThreadInteractions(panel);
      bindCopyNeventButtons(panel);
      bindNotificationsReply(panel, items, data.threads, () => {
        void loadList(age);
      });
    }

    await renderBoard({
      threads: nostr.fetchThreadsFromCache(threadIds),
      reactions: nostr.fetchReactionsFromCache(postIds),
      profiles: nostr.fetchProfilesFromCache(pubkeys),
      emoji: getEmojiResolver(allContentEvents),
    });
    if (!isStale(loadGen)) setLoadStatus(null);

    void (async () => {
      try {
        const [threads, reactions, profiles, emoji] = await Promise.all([
          nostr.fetchThreads(threadIds),
          nostr.fetchReactionsForEvents(postIds),
          nostr.fetchProfiles(pubkeys),
          buildEmojiLookup(allContentEvents),
        ]);
        await renderBoard({ threads, reactions, profiles, emoji });
      } catch {
        // keep cache render
      }
    })();
  }

  async function paintExpandedItems(items: NotificationItem[], loadGen: number): Promise<void> {
    const boardItems = items.filter(isBoardScopedNotification);
    const extraItems = items.filter((item): item is AllNotificationItem => !isBoardScopedNotification(item));
    const sorted = [...items].sort((a, b) => b.created_at - a.created_at);

    const threadIds = [
      ...new Set([
        ...boardItems.map((i) => i.threadId),
        ...extraItems.map((i) => i.threadId).filter((id): id is string => !!id),
      ]),
    ];
    const postItems = boardItems.filter((i) => i.kind !== 'vote');
    const postEvents = postItems.map((i) => i.event);
    const targetEvents = boardItems.filter((i) => i.kind === 'vote').map((i) => i.targetEvent!);
    const extraContentEvents = allInboxContentEvents(extraItems);
    const contentEvents = [...postEvents, ...targetEvents, ...extraContentEvents];
    const seenContent = new Set<string>();
    const uniqueContentEvents = contentEvents.filter((event) => {
      if (seenContent.has(event.id)) return false;
      seenContent.add(event.id);
      return true;
    });
    const postIds = postEvents.map((e) => e.id);

    const pubkeys = [
      ...new Set([
        ...items.map((i) => i.event.pubkey),
        ...uniqueContentEvents.map((e) => e.pubkey),
      ]),
    ];

    async function renderExpanded(data: {
      threads: Map<string, Event>;
      reactions: Event[];
      profiles: Map<string, Event>;
      emoji: EmojiResolver;
    }): Promise<void> {
      if (isStale(loadGen)) return;

      const postIdSet = new Set(postIds);
      const reactionsByTarget = indexReactionsByTarget(data.reactions, postIdSet);
      const bodies = await renderPostBodies(uniqueContentEvents, data.emoji);
      if (isStale(loadGen)) return;

      const voteTargets = new Map(postEvents.map((e) => [e.id, e]));

      const replyForm = panel.querySelector('#notifications-reply-form');
      if (!replyForm) {
        listEl.insertAdjacentHTML('beforebegin', replyFormHtml());
      }

      const userPostIds = viewerCachedPostIds(viewerPubkey);

      listEl.innerHTML =
        sorted.length === 0
          ? `<p class="muted">${emptyMessage('all')}</p>`
          : sorted
              .map((item) => {
                if (isBoardScopedNotification(item)) {
                  return item.kind === 'vote'
                    ? renderVoteNotification(
                        item,
                        data.profiles,
                        data.threads,
                        notificationQuotePreview(item.targetEvent!),
                      )
                    : renderPostNotification(
                        item,
                        data.profiles,
                        bodies,
                        reactionsByTarget,
                        postIdSet,
                        viewerPubkey,
                        data.threads,
                      );
                }
                return renderAllNotificationCard(
                  item,
                  data.profiles,
                  bodies,
                  data.threads,
                  true,
                  viewerPubkey,
                  userPostIds,
                );
              })
              .join('');

      bindVoteButtons(panel, voteTargets, reactionsByTarget, postIdSet);
      bindThreadInteractions(panel);
      bindCopyNeventButtons(panel);
      bindNotificationsReply(panel, sorted, data.threads, () => {
        void loadList(age);
      });
    }

    await renderExpanded({
      threads: nostr.fetchThreadsFromCache(threadIds),
      reactions: nostr.fetchReactionsFromCache(postIds),
      profiles: nostr.fetchProfilesFromCache(pubkeys),
      emoji: getEmojiResolver(uniqueContentEvents),
    });
    if (!isStale(loadGen)) setLoadStatus(null);

    void (async () => {
      try {
        const [threads, reactions, profiles, emoji] = await Promise.all([
          nostr.fetchThreads(threadIds),
          nostr.fetchReactionsForEvents(postIds),
          nostr.fetchProfiles(pubkeys),
          buildEmojiLookup(uniqueContentEvents),
        ]);
        await renderExpanded({ threads, reactions, profiles, emoji });
      } catch {
        // keep cache render
      }
    })();
  }

  async function paintItems(
    items: NotificationItem[],
    paintScope: NotificationScope,
    loadGen: number,
  ): Promise<void> {
    if (items.length > 0) {
      setLoadStatus(
        `Loading profiles and formatting ${items.length} cached notification${items.length === 1 ? '' : 's'}…`,
      );
    }
    if (paintScope === 'all') {
      await paintExpandedItems(items, loadGen);
    } else {
      await paintBoardItems(items.filter(isBoardScopedNotification), loadGen);
    }
  }

  let listLoadGen = 0;

  async function loadList(nextAge: NotificationAge, forceRelay = false): Promise<void> {
    age = nextAge;
    const loadGen = ++listLoadGen;
    const fetchScope = scope;
    const snapshotKey = notificationSnapshotKey(viewerPubkey, age, fetchScope);
    const snapshot = notificationSnapshots.get(snapshotKey);

    const fetchOpts = { forceRelay, cacheFirst: false as boolean | undefined, scope: fetchScope };

    const applyItems = async (items: NotificationItem[]): Promise<boolean> => {
      const previous = notificationSnapshots.get(snapshotKey);
      notificationSnapshots.set(snapshotKey, items);
      if (gen !== notificationsRenderGen || loadGen !== listLoadGen) return false;
      if (!previous || !notificationItemsMatch(previous, items)) {
        await paintItems(items, fetchScope, loadGen);
      }
      return true;
    };

    const refreshInBackground = (onDone?: () => void): void => {
      setLoadStatus('Checking relays for new notifications…');
      void (async () => {
        try {
          const fresh = await fetchNotifications(viewerPubkey, age, {
            ...fetchOpts,
            forceRelay: false,
            cacheFirst: false,
          });
          if (isStale(loadGen)) return;
          await applyItems(fresh);
        } catch {
          // keep showing cached list on background refresh failure
        } finally {
          if (!isStale(loadGen)) onDone?.();
        }
      })();
    };

    if (snapshot) {
      await paintItems(snapshot, fetchScope, loadGen);
      if (isStale(loadGen)) return;
      refreshInBackground(() => setLoadStatus(null));
      return;
    }

    setLoadStatus('Reading notifications from local cache…');

    try {
      if (!forceRelay) {
        const cached = await fetchNotifications(viewerPubkey, age, { ...fetchOpts, cacheFirst: true });
        if (isStale(loadGen)) return;
        if (cached.length > 0) {
          await applyItems(cached);
          if (isStale(loadGen)) return;
          refreshInBackground(() => setLoadStatus(null));
          return;
        }
        listEl.innerHTML =
          '<p class="muted">Nothing in cache for this period yet. Asking relays…</p>';
        setLoadStatus('No cached notifications in this period — asking relays…');
      } else {
        listEl.innerHTML = '<p class="muted">Asking relays…</p>';
        setLoadStatus('Asking relays for notifications…');
      }

      const items = await fetchNotifications(viewerPubkey, age, fetchOpts);
      if (isStale(loadGen)) return;
      await applyItems(items);
      setLoadStatus(null);
    } catch (err) {
      if (isStale(loadGen)) return;
      setLoadStatus(null);
      listEl.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
    }
  }

  scopeBtn.addEventListener('click', () => {
    scope = scope === 'board' ? 'all' : 'board';
    saveNotificationScope(scope);
    updateScopeUi();
    void loadList(age, false);
  });

  ageSelect.addEventListener('change', () => {
    const next = ageSelect.value as NotificationAge;
    if (!QUERY_AGE_OPTIONS.some((o) => o.value === next)) return;
    saveNotificationAge(next);
    void loadList(next, false);
  });

  updateScopeUi();
  bindNotificationsNoteCompose(panel, () => {
    void loadList(age, true);
  });
  await loadList(age, false);
}
