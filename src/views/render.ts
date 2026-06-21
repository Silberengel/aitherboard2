import type { Event } from 'nostr-tools';
import { filterBoards, type BoardEntry } from '../nostr/board-search';
import { eventCache } from '../cache/event-cache';
import { bindUnreadDismissals, isUnread, markAllRead, syncMarkAllReadButton } from '../cache/read-state';
import { renderPostBodies, renderPostBodyPreview } from '../content/render';
import { buildEmojiLookup } from '../nostr/emoji';
import { getCommentParentId } from '../nostr/comments';
import { nostr } from '../nostr/client';
import { RELAY_QUERY_TIMEOUT_MS } from '../nostr/relay-stream';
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
import { boardTag, escapeHtml, KIND, normalizeBoardTag, shortId, threadTitle, truncate, type ReplySortMode, type SortMode } from '../types';
import {
  bindNewThreadForm,
  bindReplyForm,
  newThreadFormHtml,
  newTopicThreadFormHtml,
  replyFormHtml,
  type ReplyTarget,
} from './forms';
import { bindThreadInteractions } from './thread-ui';
import { bindCopyNeventButtons } from './event-copy';
import { bindVoteButtons, boardScoreHtml, tallyForPost, voteButtonsHtml } from './vote-ui';
import { authorListHtml, renderPostHeader } from './post-ui';

const PINNED_BOARDS = ['general', 'nostr'];
const FORUM_AGE_KEY = 'aitherboard2_forum_age';

function orderBoardTags(discovered: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of discovered) {
    seen.add(normalizeBoardTag(raw));
  }
  const rest = [...seen]
    .filter((tag) => !PINNED_BOARDS.includes(tag))
    .sort((a, b) => a.localeCompare(b));
  return [...PINNED_BOARDS, ...rest];
}

function threadsSince(threads: Event[], since: number): Event[] {
  return threads.filter((t) => t.created_at >= since);
}

function profilesFromCache(pubkeys: string[]): Map<string, Event> {
  return eventCache.getLatestByAuthors(KIND.METADATA, pubkeys);
}

function mergeProfilesFromCache(pubkeys: Iterable<string>, into: Map<string, Event>): void {
  for (const [pk, profile] of profilesFromCache([...new Set(pubkeys)])) {
    into.set(pk, profile);
  }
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
  const norm = normalizeBoardTag(tag);
  const href = `#/board/${encodeURIComponent(norm)}`;
  const name = escapeHtml(norm);
  const desc = boardDescription(norm);
  const title = desc === '—' ? tag : desc;
  return `<a class="board-chip${pinned ? ' board-chip-pinned' : ''}" href="${href}" title="${escapeHtml(title)}"><span class="board-chip-slash">/</span><span class="board-chip-name">${name}</span></a>`;
}

function boardCountLabel(filtered: number, total: number, query: string): string {
  if (query.trim() && filtered !== total) {
    return `${filtered} of ${total} boards`;
  }
  return `${total} board${total === 1 ? '' : 's'}`;
}

let homeRenderGen = 0;
let boardRenderGen = 0;
let threadRenderGen = 0;

export async function renderHome(root: HTMLElement): Promise<void> {
  const gen = ++homeRenderGen;
  let age = loadQueryAge(FORUM_AGE_KEY);

  root.innerHTML = `
    <header class="site-header">
      <div class="site-header-top">
        <div class="site-header-brand">
          <h1><a href="#/">aitherboard</a></h1>
          <p class="tagline">decentralized forum · nostr kind 11/1111</p>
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
        <footer class="home-boards-footer">
          <button type="button" id="new-topic-btn" class="btn-subtle">new topic…</button>
        </footer>
        <div id="new-topic-host" hidden></div>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const listHost = panel.querySelector('#board-list')!;
  const countEl = panel.querySelector('#board-count')!;
  const searchInput = root.querySelector<HTMLInputElement>('#board-search-input')!;
  const ageSelect = panel.querySelector<HTMLSelectElement>('#forum-age')!;
  const newTopicBtn = panel.querySelector<HTMLButtonElement>('#new-topic-btn')!;
  const newTopicHost = panel.querySelector<HTMLDivElement>('#new-topic-host')!;

  let boardEntries: BoardEntry[] = [];
  let searchQuery = '';
  let showNewTopicForm = false;

  function updateNewTopicUi(): void {
    if (showNewTopicForm) {
      newTopicBtn.hidden = true;
      newTopicHost.hidden = false;
      newTopicHost.innerHTML = newTopicThreadFormHtml();
      bindNewThreadForm(
        newTopicHost,
        '',
        (threadId) => navigate({ page: 'thread', id: threadId }),
        () => {
          showNewTopicForm = false;
          updateNewTopicUi();
        },
      );
      newTopicHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      newTopicBtn.hidden = false;
      newTopicHost.hidden = true;
      newTopicHost.innerHTML = '';
    }
  }

  newTopicBtn.addEventListener('click', () => {
    showNewTopicForm = true;
    updateNewTopicUi();
  });

  function renderBoardList(): void {
    const filtered = filterBoards(boardEntries, searchQuery);
    countEl.textContent = boardCountLabel(filtered.length, boardEntries.length, searchQuery);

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
    const since = sinceForAge(age);

    await eventCache.whenReady();
    if (gen !== homeRenderGen) return;

    const cachedTags = nostr.getCachedBoardTags(200, since);
    if (cachedTags.length > 0) {
      boardEntries = orderBoardTags(cachedTags).map((tag) => ({
        tag,
        description: boardDescription(tag),
      }));
      renderBoardList();
    } else {
      countEl.textContent = 'Loading…';
      listHost.innerHTML = '<p class="muted">Loading boards…</p>';
    }

    try {
      await nostr.streamDiscoverBoards(
        (tags) => {
          if (gen !== homeRenderGen) return;
          boardEntries = orderBoardTags(tags).map((tag) => ({
            tag,
            description: boardDescription(tag),
          }));
          renderBoardList();
        },
        200,
        { since },
      );
    } catch (err) {
      if (gen !== homeRenderGen) return;
      if (boardEntries.length === 0) {
        listHost.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
      }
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
    general: 'General discussion',
    nostr: 'Nostr protocol discussion',
  };
  return descriptions[normalizeBoardTag(tag)] ?? '—';
}

function boardLink(tag: string): string {
  const norm = normalizeBoardTag(tag);
  return `<a href="#/board/${encodeURIComponent(norm)}">${escapeHtml(norm)}</a>`;
}

function navTrail(parts: string[]): string {
  return parts.join('<span class="nav-sep"> / </span>');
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
            voteButtonsHtml(c.id, tallyForPost(reactionsByTarget, c.id, postIdSet, viewerPubkey)),
            { parentId: getCommentParentId(c, threadId) },
          )}
          <div class="post-body">${bodies.get(c.id) ?? ''}</div>
        </article>
      `;
      },
    )
    .join('');
}

export async function renderBoard(root: HTMLElement, tag: string): Promise<void> {
  tag = normalizeBoardTag(tag);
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
          <button type="button" id="mark-all-read-btn" hidden>Mark all read</button>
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

  let sort: SortMode = 'bump';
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
    mergeProfilesFromCache(threads.map((t) => t.pubkey), profiles);
  }

  async function refreshProfiles(): Promise<void> {
    profiles = await nostr.fetchProfiles(threads.map((t) => t.pubkey));
    renderList();
  }

  function renderList(): void {
    for (const t of threads) nostr.rememberThread(t);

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
        <div class="table-wrap">
        <table class="thread-list">
          <colgroup>
            <col class="col-num" />
            ${showScores ? '<col class="col-num" />' : ''}
            <col class="col-subject" />
          </colgroup>
          <thead>
            <tr><th class="num">Replies</th>${showScores ? '<th class="num">Score</th>' : ''}<th>Subject</th></tr>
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
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
        </div>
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

    bindUnreadDismissals(listEl, 'tr.is-unread', markAllReadBtn);
    syncMarkAllReadButton(markAllReadBtn, listEl, 'tr.is-unread');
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

    await eventCache.whenReady();
    if (gen !== boardRenderGen) return;

    threads = threadsSince(nostr.getCachedBoardThreads(tag), since);
    if (threads.length > 0) {
      applyCachedBumpStats();
      applyCachedVoteScores();
      applyCachedProfiles();
      renderList();
      void refreshProfiles();
    } else {
      listEl.innerHTML = '<p class="muted">Loading threads…</p>';
    }

    const byId = new Map<string, Event>();
    for (const t of threads) byId.set(t.id, t);

    try {
      await nostr.streamBoardThreads(
        tag,
        (event) => {
          if (gen !== boardRenderGen) return;
          byId.set(event.id, event);
          threads = threadsSince([...byId.values()], since).sort((a, b) => b.created_at - a.created_at);
          applyCachedBumpStats();
          applyCachedVoteScores();
          applyCachedProfiles();
          renderList();
        },
        100,
        { since },
      );
      if (gen !== boardRenderGen) return;
      void refreshProfiles();
      if (sort === 'bump') void refreshBumpStats();
    } catch (err) {
      if (gen !== boardRenderGen) return;
      if (threads.length === 0) {
        listEl.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
      }
    }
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
  const gen = ++threadRenderGen;
  root.innerHTML = `
    <header class="site-header compact">
      <h1><a href="#/">aitherboard</a></h1>
    </header>
    <main><p class="muted">Loading thread…</p></main>
  `;

  const main = root.querySelector('main')!;

  try {
    await eventCache.whenReady();
    if (gen !== threadRenderGen) return;

    let thread = nostr.getCachedThread(id);
    if (thread) {
      nostr.refreshThreadInBackground(id);
    } else {
      thread = await nostr.fetchThread(id);
    }
    if (gen !== threadRenderGen) return;
    if (!thread) {
      main.innerHTML = '<p class="error">Thread not found.</p>';
      return;
    }

    const threadEvent = thread;
    const board = boardTag(threadEvent);
    const viewerPubkey = getActivePubkey();

    const header = root.querySelector('.site-header');
    if (header) {
      header.innerHTML = `<nav class="breadcrumb">${navTrail([
        `<a href="#/">aitherboard</a>`,
        boardLink(board),
        'thread',
      ])}</nav>`;
    }

    const cachedCommentAuthors = eventCache.getCommentsForThread(id).map((c) => c.pubkey);
    let profiles = new Map<string, Event>();
    mergeProfilesFromCache([threadEvent.pubkey, ...cachedCommentAuthors], profiles);
    const comments: Event[] = [];
    const commentIds = new Set<string>();
    const bodies = new Map<string, string>();
    const bodiesPending = new Set<string>();
    const bodiesEnriched = new Set<string>();
    let reactionsByTarget = new Map<string, Event[]>();
    let replySort: ReplySortMode = 'old';
    let streamDone = false;
    let renderQueued = false;

    const opBodyPreview = renderPostBodyPreview(threadEvent.content);

    main.innerHTML = `
      <article class="post op" id="post-${escapeHtml(threadEvent.id)}">
        ${renderPostHeader(threadEvent, profiles, voteButtonsHtml(threadEvent.id, { upvotes: 0, downvotes: 0, userVote: null, userReactionId: null }))}
        <h2 class="post-title">${escapeHtml(threadTitle(threadEvent))}</h2>
        <div class="post-body">${opBodyPreview}</div>
      </article>

      <section class="panel replies">
        <div class="toolbar">
          <span id="reply-count" class="muted">Loading replies…</span>
          <span class="toolbar-sep">·</span>
          <span>Sort:</span>
          <button type="button" data-reply-sort="old" class="active">Old</button>
          <button type="button" data-reply-sort="top">Top</button>
          <button type="button" id="mark-all-read-btn" hidden>Mark all read</button>
        </div>
        <div id="reply-form-host"></div>
        <div id="reply-list"></div>
      </section>
    `;

    const replyCountEl = main.querySelector('#reply-count')!;
    const oldReplyBtn = main.querySelector<HTMLButtonElement>('[data-reply-sort="old"]')!;
    const topReplyBtn = main.querySelector<HTMLButtonElement>('[data-reply-sort="top"]')!;
    const markAllReadBtn = main.querySelector<HTMLButtonElement>('#mark-all-read-btn')!;
    const replyListEl = main.querySelector('#reply-list')!;
    const replyFormHost = main.querySelector('#reply-form-host')!;

    const voteTargets = new Map<string, Event>([[threadEvent.id, threadEvent]]);

    function postIdSet(): Set<string> {
      return new Set([threadEvent.id, ...comments.map((c) => c.id)]);
    }

    function updateReplyCount(): void {
      const n = comments.length;
      const suffix = streamDone ? '' : ' · loading…';
      replyCountEl.textContent =
        n === 0 && !streamDone
          ? `Loading replies…${suffix}`
          : `${n} ${n === 1 ? 'reply' : 'replies'}${suffix}`;
      replyCountEl.classList.toggle('muted', n === 0 && !streamDone);
    }

    function renderReplyList(): void {
      if (gen !== threadRenderGen) return;
      oldReplyBtn.classList.toggle('active', replySort === 'old');
      topReplyBtn.classList.toggle('active', replySort === 'top');
      updateReplyCount();

      const ids = postIdSet();
      const sorted = sortCommentsForDisplay(comments, replySort, reactionsByTarget, ids);
      replyListEl.innerHTML =
        sorted.length === 0 && !streamDone
          ? '<p class="muted">Loading replies…</p>'
          : sorted.length === 0
            ? '<p class="muted">No replies yet.</p>'
            : renderCommentsFlatHtml(sorted, id, profiles, bodies, reactionsByTarget, ids, viewerPubkey);

      bindVoteButtons(main, voteTargets, reactionsByTarget, ids);
      bindThreadInteractions(main);
      bindUnreadDismissals(replyListEl, 'article.is-unread', markAllReadBtn);
      syncMarkAllReadButton(markAllReadBtn, replyListEl, 'article.is-unread');
    }

    function queueRender(): void {
      if (renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        void flushNewComments().catch(showThreadError);
      });
    }

    function paintCommentPreviews(): void {
      for (const c of comments) {
        if (!bodies.has(c.id)) {
          bodies.set(c.id, renderPostBodyPreview(c.content));
        }
      }
    }

    async function flushNewComments(): Promise<void> {
      if (gen !== threadRenderGen) return;

      paintCommentPreviews();
      renderReplyList();

      const needBodies = comments.filter(
        (c) => !bodiesEnriched.has(c.id) && !bodiesPending.has(c.id),
      );
      if (needBodies.length > 0) {
        for (const c of needBodies) bodiesPending.add(c.id);
        const emoji = await buildEmojiLookup(needBodies);
        const rendered = await renderPostBodies(needBodies, emoji, { cacheOnlyMentions: true });
        if (gen !== threadRenderGen) return;
        for (const c of needBodies) {
          bodiesPending.delete(c.id);
          bodiesEnriched.add(c.id);
          const html = rendered.get(c.id);
          if (html) bodies.set(c.id, html);
        }
        renderReplyList();
      }

      const needProfiles = [...new Set(comments.map((c) => c.pubkey))].filter((pk) => !profiles.has(pk));
      if (needProfiles.length > 0) {
        const fetchedProfiles = await nostr.fetchProfiles(needProfiles);
        if (gen !== threadRenderGen) return;
        for (const [pk, profile] of fetchedProfiles) profiles.set(pk, profile);
        renderReplyList();
      }
    }

    function addComment(comment: Event): void {
      if (gen !== threadRenderGen) return;
      if (commentIds.has(comment.id)) return;
      commentIds.add(comment.id);
      comments.push(comment);
      voteTargets.set(comment.id, comment);
      queueRender();
    }

    function showThreadError(err: unknown): void {
      if (gen !== threadRenderGen) return;
      main.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
    }

    async function loadThreadOp(): Promise<void> {
      const pubkeys = [...new Set([threadEvent.pubkey, ...comments.map((c) => c.pubkey)])];
      const missing = pubkeys.filter((pk) => !profiles.has(pk));
      const [threadProfiles, threadBodies] = await Promise.all([
        missing.length > 0 ? nostr.fetchProfiles(missing) : Promise.resolve(new Map<string, Event>()),
        (async () => {
          const emoji = await buildEmojiLookup([threadEvent]);
          return renderPostBodies([threadEvent], emoji, { cacheOnlyMentions: true });
        })(),
      ]);
      if (gen !== threadRenderGen) return;

      for (const [pk, profile] of threadProfiles) profiles.set(pk, profile);
      bodiesEnriched.add(threadEvent.id);
      const opHtml = threadBodies.get(threadEvent.id);
      if (opHtml) bodies.set(threadEvent.id, opHtml);

      const opArticle = main.querySelector('.post.op');
      if (opArticle) {
        opArticle.querySelector('.post-body')!.innerHTML = opHtml ?? renderPostBodyPreview(threadEvent.content);
        const head = opArticle.querySelector('.post-head');
        if (head) {
          head.outerHTML = renderPostHeader(
            threadEvent,
            profiles,
            voteButtonsHtml(threadEvent.id, { upvotes: 0, downvotes: 0, userVote: null, userReactionId: null }),
          );
        }
      }
    }

    let replyFormReady = false;

    function buildReplyTargets(): ReplyTarget[] {
      return [
        {
          id: threadEvent.id,
          pubkey: threadEvent.pubkey,
          kind: threadEvent.kind,
          label: shortId(threadEvent.id),
        },
        ...comments.map((c) => ({
          id: c.id,
          pubkey: c.pubkey,
          kind: c.kind,
          label: shortId(c.id),
        })),
      ];
    }

    function setupReplyForm(): void {
      if (replyFormReady) return;
      replyFormReady = true;

      replyFormHost.innerHTML = replyFormHtml();
      bindReplyForm(main, threadEvent, buildReplyTargets, () => {
        navigate({ page: 'thread', id });
      });
      bindCopyNeventButtons(main);
    }

    async function finalizeReactions(): Promise<void> {
      const postIds = [threadEvent.id, ...comments.map((c) => c.id)];
      const ids = postIdSet();
      const reactions = await nostr.fetchReactionsForEvents(postIds);
      if (gen !== threadRenderGen) return;

      reactionsByTarget = indexReactionsByTarget(reactions, ids);
      updateReplyCount();

      const opArticle = main.querySelector('.post.op');
      if (opArticle) {
        const head = opArticle.querySelector('.post-head');
        if (head) {
          head.outerHTML = renderPostHeader(
            threadEvent,
            profiles,
            voteButtonsHtml(
              threadEvent.id,
              tallyForPost(reactionsByTarget, threadEvent.id, ids, viewerPubkey),
            ),
          );
        }
      }

      renderReplyList();
      bindVoteButtons(main, voteTargets, reactionsByTarget, ids);
    }

    async function loadRepliesAndFinalize(): Promise<void> {
      nostr.primeCachedComments([id], addComment);
      mergeProfilesFromCache(
        [threadEvent.pubkey, ...comments.map((c) => c.pubkey)],
        profiles,
      );
      paintCommentPreviews();
      renderReplyList();
      setupReplyForm();

      void flushNewComments();
      void loadThreadOp();
      void finalizeReactions();

      const streamCap = window.setTimeout(() => {
        if (gen !== threadRenderGen || streamDone) return;
        streamDone = true;
        renderReplyList();
      }, RELAY_QUERY_TIMEOUT_MS + 2_000);

      void nostr
        .streamCommentsForThreads([id], addComment)
        .then(async () => {
          if (gen !== threadRenderGen) return;
          comments.sort((a, b) => a.created_at - b.created_at);
          await flushNewComments();
          await finalizeReactions();
          if (gen !== threadRenderGen) return;
          if (scrollToPostId) {
            requestAnimationFrame(() => {
              const el = main.querySelector<HTMLElement>(`#post-${CSS.escape(scrollToPostId)}`);
              if (!el) return;
              el.classList.add('post-highlight');
              el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              window.setTimeout(() => el.classList.remove('post-highlight'), 2500);
            });
          }
        })
        .catch(showThreadError)
        .finally(() => {
          window.clearTimeout(streamCap);
          if (gen !== threadRenderGen) return;
          streamDone = true;
          renderReplyList();
        });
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

    void loadThreadOp().catch(showThreadError);
    void loadRepliesAndFinalize().catch(showThreadError);
  } catch (err) {
    if (gen !== threadRenderGen) return;
    main.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
  }
}
