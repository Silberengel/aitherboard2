import type { Event } from 'nostr-tools';
import { filterBoards, type BoardEntry } from '../board-search';
import { eventCache } from '../cache/event-cache';
import { bindUnreadDismissals, isUnread, markAllRead } from '../cache/read-state';
import { renderPostBodies } from '../content/render';
import { buildEmojiLookup } from '../nostr/emoji';
import { getCommentParentId } from '../nostr/comments';
import { nostr } from '../nostr/client';
import { jumbleUserUrl } from '../nostr/jumble-links';
import {
  loadQueryAge,
  queryAgeSelectHtml,
  saveQueryAge,
  sinceForAge,
  QUERY_AGE_OPTIONS,
  type QueryAge,
} from '../nostr/query-age';
import { getActivePubkey } from '../nostr/session-identity';
import { indexReactionsByTarget, voteScore } from '../nostr/votes';
import { navigate } from '../router';
import { escapeHtml, formatTime, KIND, shortId, threadTitle, truncate, type ReplySortMode } from '../types';
import {
  bindNewThreadForm,
  bindReplyForm,
  newThreadFormHtml,
  replyFormHtml,
  type ReplyTarget,
} from './forms';
import { bindThreadInteractions } from './thread-ui';
import { bindVoteButtons, boardScoreHtml, tallyForPost, voteButtonsHtml } from './vote-ui';

const PINNED_BOARDS = ['General', 'Nostr'];
const FORUM_AGE_KEY = 'aitherboard2_forum_age';

function orderBoardTags(discovered: string[]): string[] {
  const canonical = new Map<string, string>();
  for (const tag of discovered) {
    const key = tag.toLowerCase();
    const pinned = PINNED_BOARDS.find((p) => p.toLowerCase() === key);
    if (pinned) {
      canonical.set(key, pinned);
      continue;
    }
    if (!canonical.has(key)) canonical.set(key, tag);
  }

  const rest = [...canonical.values()]
    .filter((tag) => !PINNED_BOARDS.includes(tag))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return [...PINNED_BOARDS, ...rest];
}

function threadsSince(threads: Event[], since: number): Event[] {
  return threads.filter((t) => t.created_at >= since);
}

function profilesFromCache(pubkeys: string[]): Map<string, Event> {
  const needed = new Set(pubkeys);
  const fromCache = new Map<string, Event>();
  for (const e of eventCache.getByKind(KIND.METADATA)) {
    if (!needed.has(e.pubkey)) continue;
    const prev = fromCache.get(e.pubkey);
    if (!prev || e.created_at > prev.created_at) fromCache.set(e.pubkey, e);
  }
  return fromCache;
}

function boardThreadScores(
  threads: Event[],
  reactionsByTarget: Map<string, Event[]>,
  postIdSet: Set<string>,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const thread of threads.slice(0, 50)) {
    scores.set(
      thread.id,
      voteScore(tallyForPost(reactionsByTarget, thread.id, postIdSet, '')),
    );
  }
  return scores;
}

function cachedBoardVoteScores(threads: Event[]): Map<string, number> {
  const ids = threads.slice(0, 50).map((t) => t.id);
  const postIdSet = new Set(ids);
  const reactions = eventCache.getReactionsForTargets(postIdSet);
  return boardThreadScores(threads, indexReactionsByTarget(reactions, postIdSet), postIdSet);
}

function sortCommentsForDisplay(
  comments: Event[],
  mode: ReplySortMode,
  reactionsByTarget: Map<string, Event[]>,
  postIdSet: Set<string>,
): Event[] {
  if (mode === 'old') {
    return [...comments].sort((a, b) => a.created_at - b.created_at);
  }
  return [...comments].sort((a, b) => {
    const sa = voteScore(tallyForPost(reactionsByTarget, a.id, postIdSet, ''));
    const sb = voteScore(tallyForPost(reactionsByTarget, b.id, postIdSet, ''));
    if (sb !== sa) return sb - sa;
    return b.created_at - a.created_at;
  });
}

function boardChipHtml(tag: string, pinned: boolean): string {
  const href = `#/board/${encodeURIComponent(tag)}`;
  const name = escapeHtml(tag);
  const desc = boardDescription(tag);
  const title = desc === '—' ? tag : desc;
  return `<a class="board-chip${pinned ? ' board-chip-pinned' : ''}" href="${href}" title="${escapeHtml(title)}"><span class="board-chip-slash">/</span><span class="board-chip-name">${name}</span></a>`;
}

function boardCountLabel(filtered: number, total: number, query: string, age: QueryAge): string {
  const period = QUERY_AGE_OPTIONS.find((o) => o.value === age)?.label ?? '30 days';
  const count =
    query.trim() && filtered !== total
      ? `${filtered} of ${total} boards`
      : `${total} board${total === 1 ? '' : 's'}`;
  return `${count} · last ${period.toLowerCase()}`;
}

let homeRenderGen = 0;
let boardRenderGen = 0;

export async function renderHome(root: HTMLElement): Promise<void> {
  const gen = ++homeRenderGen;
  let age = loadQueryAge(FORUM_AGE_KEY);

  root.innerHTML = `
    <header class="site-header">
      <div class="site-header-top">
        <div class="site-header-brand">
          <h1><a href="#/">aitherboard</a></h1>
          <p class="tagline">decentralized form · nostr kind 11/1111</p>
        </div>
        <div class="board-search">
          <label class="sr-only" for="board-search-input">Filter boards</label>
          <input
            type="search"
            id="board-search-input"
            class="board-search-input"
            placeholder="Filter boards…"
            autocomplete="off"
            spellcheck="false"
          />
        </div>
      </div>
    </header>
    <main>
      <section class="panel home-boards-panel">
        <div class="home-boards-header">
          <div class="home-boards-heading">
            <h2>Boards</h2>
            <p class="home-boards-meta muted" id="board-count"></p>
          </div>
          <div class="home-boards-controls">
            ${queryAgeSelectHtml(age, 'forum-age', 'Show', true)}
          </div>
        </div>
        <div id="board-list"><p class="muted">Loading boards…</p></div>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const listHost = panel.querySelector('#board-list')!;
  const countEl = panel.querySelector('#board-count')!;
  const searchInput = root.querySelector<HTMLInputElement>('#board-search-input')!;
  const ageSelect = panel.querySelector<HTMLSelectElement>('#forum-age')!;

  let boardEntries: BoardEntry[] = [];
  let searchQuery = '';

  function renderBoardList(): void {
    const filtered = filterBoards(boardEntries, searchQuery);
    countEl.textContent = boardCountLabel(filtered.length, boardEntries.length, searchQuery, age);

    if (filtered.length === 0) {
      listHost.innerHTML = '<p class="muted home-boards-empty">No boards match that filter.</p>';
      return;
    }

    const pinned = filtered.filter((e) => PINNED_BOARDS.includes(e.tag));
    const rest = filtered.filter((e) => !PINNED_BOARDS.includes(e.tag));

    listHost.innerHTML = `
      ${pinned.length ? `<div class="board-grid board-grid-pinned">${pinned.map((e) => boardChipHtml(e.tag, true)).join('')}</div>` : ''}
      ${rest.length ? `<div class="board-grid">${rest.map((e) => boardChipHtml(e.tag, false)).join('')}</div>` : ''}
    `;
  }

  async function loadBoards(nextAge: QueryAge): Promise<void> {
    age = nextAge;
    countEl.textContent = 'Loading…';
    listHost.innerHTML = '<p class="muted">Loading boards…</p>';

    try {
      await eventCache.whenReady();
      const since = sinceForAge(age);
      const boards = await nostr.discoverBoards(200, { since });
      if (gen !== homeRenderGen) return;

      boardEntries = orderBoardTags(boards).map((tag) => ({
        tag,
        description: boardDescription(tag),
      }));
      renderBoardList();
    } catch (err) {
      if (gen !== homeRenderGen) return;
      listHost.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
    }
  }

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderBoardList();
  });

  searchInput.title = 'Filter with AND, OR, !, or * — e.g. dev !test';

  ageSelect.addEventListener('change', () => {
    const next = ageSelect.value as QueryAge;
    if (!QUERY_AGE_OPTIONS.some((o) => o.value === next)) return;
    saveQueryAge(FORUM_AGE_KEY, next);
    void loadBoards(next);
  });

  await loadBoards(age);
}

function boardDescription(tag: string): string {
  const descriptions: Record<string, string> = {
    General: 'General discussion',
    Nostr: 'Nostr protocol discussion',
  };
  return descriptions[tag] ?? '—';
}

function boardLink(tag: string): string {
  return `<a href="#/board/${encodeURIComponent(tag)}">${escapeHtml(tag)}</a>`;
}

function navTrail(parts: string[]): string {
  return parts.join('<span class="nav-sep"> / </span>');
}

function authorBadgeHtml(profile: Event | undefined, pubkey: string): string {
  const name = nostr.displayName(profile, pubkey);
  const npub = nostr.npub(pubkey);
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(npub)}">${escapeHtml(name)}</a>`;
}

function authorListHtml(profile: Event | undefined, pubkey: string): string {
  const name = nostr.displayName(profile, pubkey);
  const npub = nostr.npub(pubkey);
  const short = truncate(name, 100);
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(name)}">${escapeHtml(short)}</a>`;
}

function threadDatesHtml(createdAt: number, lastBump: number): string {
  return `
    <div class="thread-dates">
      <div class="thread-date-line mono" title="Created">${escapeHtml(formatTime(createdAt))}</div>
      <div class="thread-date-line mono" title="Bumped">${escapeHtml(formatTime(lastBump))}</div>
    </div>
  `;
}

function postIdButton(eventId: string): string {
  return `<button type="button" class="post-id mono" data-reply-to="${escapeHtml(eventId)}" title="Reply to this event">${escapeHtml(shortId(eventId))}</button>`;
}

function parentRefHtml(parentId: string): string {
  return `<a class="parent-ref" href="#post-${escapeHtml(parentId)}" data-post-ref="${escapeHtml(parentId)}">&gt;&gt;${escapeHtml(shortId(parentId))}</a>`;
}

function renderPostHeader(
  event: Event,
  profiles: Map<string, Event>,
  parentId: string | null,
  votesHtml: string,
): string {
  return `
    <div class="post-head">
      ${votesHtml}
      <div class="post-meta">
        ${authorBadgeHtml(profiles.get(event.pubkey), event.pubkey)}
        <span class="mono">${formatTime(event.created_at)}</span>
        ${postIdButton(event.id)}
        ${parentId ? parentRefHtml(parentId) : ''}
      </div>
    </div>
  `;
}

function renderCommentsFlatHtml(
  comments: Event[],
  threadId: string,
  profiles: Map<string, Event>,
  bodies: Map<string, string>,
  reactionsByTarget: Map<string, Event[]>,
  postIdSet: Set<string>,
  viewerPubkey: string,
): string {
  return comments
    .map(
      (c) => {
        const unread = isUnread(c.created_at);
        return `
        <article class="post reply${unread ? ' is-unread' : ''}" id="post-${escapeHtml(c.id)}"${unread ? ` data-activity-at="${c.created_at}"` : ''}>
          ${renderPostHeader(
            c,
            profiles,
            getCommentParentId(c, threadId),
            voteButtonsHtml(c.id, tallyForPost(reactionsByTarget, c.id, postIdSet, viewerPubkey)),
          )}
          <div class="post-body">${bodies.get(c.id) ?? ''}</div>
        </article>
      `;
      },
    )
    .join('');
}

export async function renderBoard(root: HTMLElement, tag: string): Promise<void> {
  const gen = ++boardRenderGen;
  let age = loadQueryAge(FORUM_AGE_KEY);

  root.innerHTML = `
    <header class="site-header compact">
      <nav class="breadcrumb">${navTrail([`<a href="#/">aitherboard</a>`, boardLink(tag)])}</nav>
    </header>
    <main>
      <section class="panel">
        <div class="toolbar board-toolbar">
          ${queryAgeSelectHtml(age, 'forum-age', 'Show', true)}
          <span class="toolbar-sep">|</span>
          <span>Sort:</span>
          <button type="button" data-sort="bump" class="active">Bump order</button>
          <button type="button" data-sort="new">Newest</button>
          <button type="button" data-sort="top">Top</button>
          <button type="button" id="mark-all-read-btn">Mark all read</button>
          <button type="button" id="new-thread-btn" class="btn">New thread</button>
        </div>
        <div id="board-list"><p class="muted">Loading threads…</p></div>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const listEl = panel.querySelector('#board-list')!;
  const ageSelect = panel.querySelector<HTMLSelectElement>('#forum-age')!;
  const bumpBtn = panel.querySelector<HTMLButtonElement>('[data-sort="bump"]')!;
  const newBtn = panel.querySelector<HTMLButtonElement>('[data-sort="new"]')!;
  const topBtn = panel.querySelector<HTMLButtonElement>('[data-sort="top"]')!;
  const newThreadBtn = panel.querySelector<HTMLButtonElement>('#new-thread-btn')!;
  const markAllReadBtn = panel.querySelector<HTMLButtonElement>('#mark-all-read-btn')!;

  let sort: 'bump' | 'new' | 'top' = 'bump';
  let showNewForm = false;
  let threads: Awaited<ReturnType<typeof nostr.fetchBoardThreads>> = [];
  let stats = new Map<string, { replyCount: number; lastBump: number }>();
  let voteScores = new Map<string, number>();
  let profiles = new Map<string, Event>();
  let bumpStatsLoaded = false;
  let voteScoresLoaded = false;

  async function refreshBumpStats(): Promise<void> {
    const ids = threads.slice(0, 50).map((t) => t.id);
    const [comments, reactions] = await Promise.all([
      nostr.fetchCommentsForThreads(ids),
      nostr.fetchReactionsForEvents(ids),
    ]);
    stats = nostr.computeThreadStats(threads, comments, reactions);
    bumpStatsLoaded = true;
    renderList();
  }

  function applyCachedBumpStats(): void {
    const ids = threads.slice(0, 50).map((t) => t.id);
    const postIdSet = new Set(ids);
    const cachedComments = threads
      .slice(0, 50)
      .flatMap((t) => eventCache.getCommentsForThread(t.id));
    const cachedReactions = eventCache.getReactionsForTargets(postIdSet);
    stats = nostr.computeThreadStats(threads, cachedComments, cachedReactions);
  }

  async function refreshVoteScores(): Promise<void> {
    const ids = threads.slice(0, 50).map((t) => t.id);
    const postIdSet = new Set(ids);
    const reactions = await nostr.fetchReactionsForEvents(ids);
    voteScores = boardThreadScores(threads, indexReactionsByTarget(reactions, postIdSet), postIdSet);
    voteScoresLoaded = true;
    renderList();
  }

  function applyCachedVoteScores(): void {
    voteScores = cachedBoardVoteScores(threads);
  }

  function applyCachedProfiles(): void {
    profiles = profilesFromCache(threads.map((t) => t.pubkey));
  }

  async function refreshProfiles(): Promise<void> {
    profiles = await nostr.fetchProfiles(threads.map((t) => t.pubkey));
    renderList();
  }

  function renderList(): void {
    bumpBtn.classList.toggle('active', sort === 'bump');
    newBtn.classList.toggle('active', sort === 'new');
    topBtn.classList.toggle('active', sort === 'top');
    newThreadBtn.textContent = showNewForm ? 'Hide form' : 'New thread';

    const scrollY = window.scrollY;
    const sorted = [...threads].sort((a, b) => {
      if (sort === 'new') return b.created_at - a.created_at;
      if (sort === 'top') {
        const sa = voteScores.get(a.id) ?? 0;
        const sb = voteScores.get(b.id) ?? 0;
        if (sb !== sa) return sb - sa;
        return b.created_at - a.created_at;
      }
      const sa = stats.get(a.id)?.lastBump ?? a.created_at;
      const sb = stats.get(b.id)?.lastBump ?? b.created_at;
      return sb - sa;
    });

    const showScores = voteScoresLoaded || voteScores.size > 0;

    listEl.innerHTML =
      (showNewForm ? newThreadFormHtml(tag) : '') +
      (sorted.length === 0
        ? '<p class="muted">No threads in this period. Be the first.</p>'
        : `
        <table class="thread-list">
          <thead>
            <tr><th>Replies</th>${showScores ? '<th>Score</th>' : ''}<th>Subject</th><th>Date</th></tr>
          </thead>
          <tbody>
            ${sorted
              .map((t) => {
                const s = stats.get(t.id);
                const activityAt = s?.lastBump ?? t.created_at;
                const unread = isUnread(activityAt);
                return `
                  <tr class="${unread ? 'is-unread' : ''}"${unread ? ` data-activity-at="${activityAt}"` : ''}>
                    <td class="num">${s?.replyCount ?? 0}</td>
                    ${showScores ? `<td class="num">${boardScoreHtml(voteScores.has(t.id) ? voteScores.get(t.id)! : null)}</td>` : ''}
                    <td class="col-subject">
                      <a href="#/thread/${t.id}">${escapeHtml(truncate(threadTitle(t), 60))}</a>
                      <div class="thread-author">${authorListHtml(profiles.get(t.pubkey), t.pubkey)}</div>
                    </td>
                    <td class="col-date">${threadDatesHtml(t.created_at, s?.lastBump ?? t.created_at)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `);

    if (showNewForm) {
      bindNewThreadForm(
        listEl,
        tag,
        (threadId) => navigate({ page: 'thread', id: threadId }),
        () => {
          showNewForm = false;
          renderList();
        },
      );
    }

    bindUnreadDismissals(listEl, 'tr.is-unread');
    window.scrollTo(0, scrollY);
  }

  markAllReadBtn.addEventListener('click', (e) => {
    e.preventDefault();
    markAllRead();
    renderList();
  });

  bumpBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (sort === 'bump') return;
    sort = 'bump';
    renderList();
    if (!bumpStatsLoaded) void refreshBumpStats();
  });

  newBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (sort === 'new') return;
    sort = 'new';
    renderList();
  });

  topBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (sort === 'top') return;
    sort = 'top';
    renderList();
    if (!voteScoresLoaded) void refreshVoteScores();
  });

  newThreadBtn.addEventListener('click', (e) => {
    e.preventDefault();
    showNewForm = !showNewForm;
    renderList();
  });

  async function loadThreads(nextAge: QueryAge): Promise<void> {
    age = nextAge;
    bumpStatsLoaded = false;
    voteScoresLoaded = false;
    const since = sinceForAge(age);
    listEl.innerHTML = '<p class="muted">Loading threads…</p>';

    await eventCache.whenReady();
    if (gen !== boardRenderGen) return;

    threads = threadsSince(nostr.getCachedBoardThreads(tag), since);
    if (threads.length > 0) {
      applyCachedBumpStats();
      applyCachedVoteScores();
      applyCachedProfiles();
      renderList();
      void refreshProfiles();
    }

    threads = await nostr.fetchBoardThreads(tag, 100, { since });
    if (gen !== boardRenderGen) return;

    applyCachedBumpStats();
    applyCachedVoteScores();
    applyCachedProfiles();
    renderList();
    void refreshProfiles();
    if (sort === 'bump') void refreshBumpStats();
  }

  ageSelect.addEventListener('change', () => {
    const next = ageSelect.value as QueryAge;
    if (!QUERY_AGE_OPTIONS.some((o) => o.value === next)) return;
    saveQueryAge(FORUM_AGE_KEY, next);
    void loadThreads(next);
  });

  await loadThreads(age);
}

export async function renderThread(root: HTMLElement, id: string, scrollToPostId?: string): Promise<void> {
  root.innerHTML = `
    <header class="site-header compact">
      <h1><a href="#/">aitherboard</a></h1>
    </header>
    <main><p class="muted">Loading thread…</p></main>
  `;

  const main = root.querySelector('main')!;

  try {
    const thread = await nostr.fetchThread(id);
    if (!thread) {
      main.innerHTML = '<p class="error">Thread not found.</p>';
      return;
    }

    const board = thread.tags.find((t) => t[0] === 't' && t[1])?.[1] ?? 'General';
    const comments = await nostr.fetchComments(id);
    const postIds = [thread.id, ...comments.map((c) => c.id)];
    const postIdSet = new Set(postIds);
    const viewerPubkey = getActivePubkey();
    const pubkeys = [thread.pubkey, ...comments.map((c) => c.pubkey)];

    const [reactions, profiles, emoji] = await Promise.all([
      nostr.fetchReactionsForEvents(postIds),
      nostr.fetchProfiles(pubkeys),
      buildEmojiLookup([thread, ...comments]),
    ]);
    const reactionsByTarget = indexReactionsByTarget(reactions, postIdSet);
    const bodies = await renderPostBodies([thread, ...comments], emoji);

    const replyTargets: ReplyTarget[] = [
      {
        id: thread.id,
        pubkey: thread.pubkey,
        kind: thread.kind,
        label: shortId(thread.id),
      },
      ...comments.map((c) => ({
        id: c.id,
        pubkey: c.pubkey,
        kind: c.kind,
        label: shortId(c.id),
      })),
    ];

    const header = root.querySelector('.site-header');
    if (header) {
      header.innerHTML = `<nav class="breadcrumb">${navTrail([
        `<a href="#/">aitherboard</a>`,
        boardLink(board),
        'thread',
      ])}</nav>`;
    }

    main.innerHTML = `
      <article class="post op" id="post-${escapeHtml(thread.id)}">
        ${renderPostHeader(
          thread,
          profiles,
          null,
          voteButtonsHtml(
            thread.id,
            tallyForPost(reactionsByTarget, thread.id, postIdSet, viewerPubkey),
          ),
        )}
        <h2 class="post-title">${escapeHtml(threadTitle(thread))}</h2>
        <div class="post-body">${bodies.get(thread.id) ?? ''}</div>
      </article>

      <section class="panel replies">
        <div class="toolbar">
          <span>${comments.length} ${comments.length === 1 ? 'reply' : 'replies'}</span>
          <span class="toolbar-sep">·</span>
          <span>Sort:</span>
          <button type="button" data-reply-sort="old" class="active">Old</button>
          <button type="button" data-reply-sort="top">Top</button>
          <button type="button" id="mark-all-read-btn">Mark all read</button>
        </div>
        ${replyFormHtml()}
        <div id="reply-list"></div>
      </section>
    `;

    const voteTargets = new Map<string, Event>([[thread.id, thread]]);
    for (const comment of comments) voteTargets.set(comment.id, comment);

    let replySort: ReplySortMode = 'old';
    const oldReplyBtn = main.querySelector<HTMLButtonElement>('[data-reply-sort="old"]')!;
    const topReplyBtn = main.querySelector<HTMLButtonElement>('[data-reply-sort="top"]')!;
    const markAllReadBtn = main.querySelector<HTMLButtonElement>('#mark-all-read-btn')!;
    const replyListEl = main.querySelector('#reply-list')!;

    function renderReplyList(): void {
      oldReplyBtn.classList.toggle('active', replySort === 'old');
      topReplyBtn.classList.toggle('active', replySort === 'top');
      const sorted = sortCommentsForDisplay(comments, replySort, reactionsByTarget, postIdSet);
      replyListEl.innerHTML = renderCommentsFlatHtml(
        sorted,
        id,
        profiles,
        bodies,
        reactionsByTarget,
        postIdSet,
        viewerPubkey,
      );
      bindVoteButtons(main, voteTargets, reactionsByTarget, postIdSet);
      bindThreadInteractions(main);
      bindUnreadDismissals(replyListEl, 'article.is-unread');
    }

    markAllReadBtn.addEventListener('click', (e) => {
      e.preventDefault();
      markAllRead();
      renderReplyList();
    });

    oldReplyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (replySort === 'old') return;
      replySort = 'old';
      renderReplyList();
    });

    topReplyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (replySort === 'top') return;
      replySort = 'top';
      renderReplyList();
    });

    renderReplyList();
    bindVoteButtons(main, voteTargets, reactionsByTarget, postIdSet);

    bindReplyForm(main, thread, replyTargets, () => {
      navigate({ page: 'thread', id });
    });
    bindThreadInteractions(main);

    if (scrollToPostId) {
      requestAnimationFrame(() => {
        const el = main.querySelector<HTMLElement>(`#post-${CSS.escape(scrollToPostId)}`);
        if (!el) return;
        el.classList.add('post-highlight');
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        window.setTimeout(() => el.classList.remove('post-highlight'), 2500);
      });
    }
  } catch (err) {
    main.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
  }
}
