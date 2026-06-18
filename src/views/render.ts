import type { Event } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { renderPostBodies } from '../content/render';
import { buildEmojiLookup } from '../nostr/emoji';
import { nostr } from '../nostr/client';
import { jumbleUserUrl } from '../nostr/jumble-links';
import { nip05FromProfile } from '../nostr/profiles';
import { navigate } from '../router';
import { escapeHtml, formatTime, truncate } from '../types';
import {
  bindNewThreadForm,
  bindReplyForm,
  newThreadFormHtml,
  replyFormHtml,
} from './forms';

export async function renderHome(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    <header class="site-header">
      <h1><a href="#/">aitherboard</a></h1>
      <p class="tagline">decentralized imageboard · nostr kind 11</p>
    </header>
    <main>
      <section class="panel">
        <h2>Boards</h2>
        <p class="muted">Loading boards…</p>
      </section>
      <footer class="site-footer">
        <span id="cache-info"></span>
      </footer>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  const cacheInfo = root.querySelector('#cache-info')!;

  try {
    const boards = await nostr.discoverBoards();
    await eventCache.whenReady();
    cacheInfo.textContent = `${eventCache.size()} events cached`;

    const defaultBoards = ['b', 'nostr', 'g', 'tech'];
    const allBoards = [...new Set([...defaultBoards, ...boards])];

    panel.innerHTML = `
      <h2>Boards</h2>
      <table class="board-list">
        <thead><tr><th>Board</th><th>Description</th></tr></thead>
        <tbody>
          ${allBoards
            .map(
              (tag) => `
            <tr>
              <td><a href="#/board/${encodeURIComponent(tag)}">/${escapeHtml(tag)}/</a></td>
              <td class="muted">${boardDescription(tag)}</td>
            </tr>
          `,
            )
            .join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    panel.innerHTML = `<h2>Boards</h2><p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
  }
}

function boardDescription(tag: string): string {
  const descriptions: Record<string, string> = {
    b: 'Random',
    nostr: 'Nostr protocol discussion',
    g: 'Technology',
    tech: 'Technology',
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
  const nip05 = nip05FromProfile(profile);
  const nip05Html = nip05 ? `<span class="nip05">${escapeHtml(nip05)}</span>` : '';
  return `<a class="name" href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(npub)}">${escapeHtml(name)}</a>${nip05Html}`;
}

export async function renderBoard(root: HTMLElement, tag: string): Promise<void> {
  root.innerHTML = `
    <header class="site-header compact">
      <nav class="breadcrumb">${navTrail([`<a href="#/">aitherboard</a>`, boardLink(tag)])}</nav>
    </header>
    <main>
      <section class="panel">
        <div class="toolbar">
          <span>Sort:</span>
          <button type="button" data-sort="bump" class="active">Bump order</button>
          <button type="button" data-sort="new">Newest</button>
          <button type="button" id="new-thread-btn" class="btn">New thread</button>
        </div>
        <p class="muted">Loading threads…</p>
      </section>
    </main>
  `;

  const panel = root.querySelector('.panel')!;
  let sort: 'bump' | 'new' = 'bump';
  let showNewForm = false;
  let threads = await nostr.fetchBoardThreads(tag);
  let comments: Awaited<ReturnType<typeof nostr.fetchComments>> = [];

  // Batch-fetch comments for bump sorting (best-effort from cache + one relay pass)
  const allComments = await Promise.all(
    threads.slice(0, 50).map((t) => nostr.fetchComments(t.id)),
  );
  comments = allComments.flat();

  const stats = nostr.computeThreadStats(threads, comments);

  function renderList(): void {
    const sorted = [...threads].sort((a, b) => {
      if (sort === 'new') return b.created_at - a.created_at;
      const sa = stats.get(a.id)?.lastBump ?? a.created_at;
      const sb = stats.get(b.id)?.lastBump ?? b.created_at;
      return sb - sa;
    });

    panel.innerHTML = `
      <div class="toolbar">
        <span>Sort:</span>
        <button type="button" data-sort="bump" class="${sort === 'bump' ? 'active' : ''}">Bump order</button>
        <button type="button" data-sort="new" class="${sort === 'new' ? 'active' : ''}">Newest</button>
        <button type="button" id="new-thread-btn" class="btn">${showNewForm ? 'Hide form' : 'New thread'}</button>
      </div>
      ${showNewForm ? newThreadFormHtml(tag) : ''}
      ${
        sorted.length === 0
          ? '<p class="muted">No threads yet. Be the first.</p>'
          : `
        <table class="thread-list">
          <thead>
            <tr><th>Replies</th><th>Subject</th><th>Author</th><th>Bump</th></tr>
          </thead>
          <tbody>
            ${sorted
              .map((t) => {
                const s = stats.get(t.id);
                return `
                  <tr>
                    <td class="num">${s?.replyCount ?? 0}</td>
                    <td><a href="#/thread/${t.id}">${escapeHtml(truncate(threadTitle(t), 60))}</a></td>
                    <td class="mono">${escapeHtml(t.pubkey.slice(0, 8))}…</td>
                    <td class="mono">${formatTime(s?.lastBump ?? t.created_at)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `
      }
    `;

    panel.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sort = (btn as HTMLButtonElement).dataset.sort as 'bump' | 'new';
        renderList();
      });
    });

    panel.querySelector('#new-thread-btn')?.addEventListener('click', () => {
      showNewForm = !showNewForm;
      renderList();
    });

    if (showNewForm) {
      bindNewThreadForm(
        panel,
        tag,
        (threadId) => navigate({ page: 'thread', id: threadId }),
        () => {
          showNewForm = false;
          renderList();
        },
      );
    }
  }

  renderList();
}

export async function renderThread(root: HTMLElement, id: string): Promise<void> {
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

    const board = thread.tags.find((t) => t[0] === 't' && t[1])?.[1] ?? 'b';
    const comments = await nostr.fetchComments(id);
    const pubkeys = [thread.pubkey, ...comments.map((c) => c.pubkey)];
    const profiles = await nostr.fetchProfiles(pubkeys);

    const emoji = await buildEmojiLookup([thread, ...comments]);
    const bodies = await renderPostBodies([thread, ...comments], emoji);

    const header = root.querySelector('.site-header');
    if (header) {
      header.innerHTML = `<nav class="breadcrumb">${navTrail([
        `<a href="#/">aitherboard</a>`,
        boardLink(board),
        'thread',
      ])}</nav>`;
    }

    main.innerHTML = `
      <article class="post op">
        <div class="post-meta">
          ${authorBadgeHtml(profiles.get(thread.pubkey), thread.pubkey)}
          <span class="mono">${formatTime(thread.created_at)}</span>
          <span class="mono">No. ${escapeHtml(id.slice(0, 8))}</span>
        </div>
        <h2 class="post-title">${escapeHtml(threadTitle(thread))}</h2>
        <div class="post-body">${bodies.get(thread.id) ?? ''}</div>
      </article>

      <section class="panel replies">
        <div class="toolbar">
          <span>${comments.length} replies</span>
        </div>
        ${replyFormHtml()}
        ${comments
          .map(
            (c, i) => `
          <article class="post reply">
            <div class="post-meta">
              ${authorBadgeHtml(profiles.get(c.pubkey), c.pubkey)}
              <span class="mono">${formatTime(c.created_at)}</span>
              <span class="mono">No. ${i + 2}</span>
            </div>
            <div class="post-body">${bodies.get(c.id) ?? ''}</div>
          </article>
        `,
          )
          .join('')}
      </section>
    `;

    bindReplyForm(main, thread, () => {
      navigate({ page: 'thread', id });
    });
  } catch (err) {
    main.innerHTML = `<p class="error">Failed to load: ${escapeHtml(String(err))}</p>`;
  }
}

function threadTitle(event: { content: string; tags: string[][] }): string {
  const title =
    event.tags.find((t) => t[0] === 'title' && t[1])?.[1] ??
    event.tags.find((t) => t[0] === 'subject' && t[1])?.[1];
  if (title) return title;
  return event.content.trim().replace(/\s+/g, ' ').slice(0, 80) || '(no title)';
}
