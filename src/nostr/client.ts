import {
  type Event,
  type Filter,
  SimplePool,
  nip19,
} from 'nostr-tools';
import { displayNameFromProfile } from './profiles';
import { anonDisplayName, isAnonSessionPubkey, onIdentityChange } from './session-identity';
import { ensureMuteList, filterMutedEvents, type MuteList } from './mute-list';
import { boardTagVariants, eventHasBoardTag, queryCacheForFilter, queryCachedEventsForTargets } from './filter-match';
import { relayQueryQueue } from './relay-queue';
import { getReadRelays } from './relays';
import {
  queryDeadline,
  RELAY_QUERY_TIMEOUT_MS,
  streamRelayQuery,
  syncRelayQuery,
} from './relay-stream';
import { eventCache } from '../cache/event-cache';
import { KIND, loadSettings, normalizeBoardTag, type ThreadStats } from '../types';
import { normalizeVoteContent, reactionTargetId } from './votes';

const COMMENT_CHUNK = 15;
const REACTION_CHUNK = 15;
/** When cache already has data, only wait this long for fresh relay results. */
const CACHE_RELAY_REFRESH_MS = 3_000;

export interface FetchOpts {
  /** When true, always query relays even if cache has matches. */
  forceRelay?: boolean;
  /** When true, return cache hits without waiting for relays (caller must re-fetch for completeness). */
  cacheFirst?: boolean;
}

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/** Threads recently shown in lists — survives until eventCache is consulted. */
const recentThreads = new Map<string, Event>();

type CommentStreamInflight = {
  promise: Promise<Event[]>;
  listeners: Set<(event: Event) => void>;
  emitted: Map<string, Event>;
};

class NostrClient {
  private pool = new SimplePool();
  private inflightQueries = new Map<string, Promise<Event[]>>();
  private inflightCommentStreams = new Map<string, CommentStreamInflight>();
  private muteListCache: MuteList | null = null;
  private muteInFlight: Promise<MuteList> | null = null;
  private profileCoalesceKeys = new Set<string>();
  private profileCoalesceWaiters: Array<{
    wanted: string[];
    resolve: (profiles: Map<string, Event>) => void;
  }> = [];
  private profileCoalesceFlush: Promise<void> | null = null;

  get relays(): string[] {
    return loadSettings().relays;
  }

  /** Cached board threads for instant first paint. */
  getCachedBoardThreads(board: string, limit = 100): Event[] {
    const tag = normalizeBoardTag(board);
    return eventCache
      .getByKind(KIND.THREAD)
      .filter((e) => eventHasBoardTag(e, tag))
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }

  /** Remember a thread shown in a list so navigation can open it without a relay round-trip. */
  rememberThread(event: Event): void {
    if (event.kind !== KIND.THREAD) return;
    recentThreads.set(event.id, event);
    const existing = eventCache.peek(event.id);
    if (existing && existing.created_at >= event.created_at) return;
    eventCache.put(event);
  }

  /** Synchronous cache lookup — eventCache plus recently listed threads. */
  getCachedThread(threadId: string): Event | null {
    const cached = eventCache.peek(threadId);
    if (cached?.kind === KIND.THREAD) return cached;
    const recent = recentThreads.get(threadId);
    if (recent?.kind === KIND.THREAD) {
      eventCache.put(recent);
      return recent;
    }
    return null;
  }

  /** Emit cached comments immediately (no relay wait). Returns count emitted. */
  primeCachedComments(
    threadIds: string[],
    onEvent: (event: Event) => void,
    opts?: { since?: number },
  ): number {
    const ids = [...new Set(threadIds)].slice(0, 50);
    let count = 0;
    for (const id of ids) {
      for (const c of eventCache.getCommentsForThread(id)) {
        if (opts?.since != null && c.created_at < opts.since) continue;
        onEvent(c);
        count++;
      }
    }
    return count;
  }

  refreshThreadInBackground(threadId: string): void {
    void this.refreshThreadFromRelays(threadId, CACHE_RELAY_REFRESH_MS);
  }

  private async getMuteList(): Promise<MuteList> {
    if (this.muteListCache) return this.muteListCache;
    if (!this.muteInFlight) {
      this.muteInFlight = ensureMuteList().then((list: MuteList) => {
        this.muteListCache = list;
        this.muteInFlight = null;
        return list;
      });
    }
    return this.muteInFlight;
  }

  invalidateMuteListCache(): void {
    this.muteListCache = null;
    this.muteInFlight = null;
  }

  async fetchEvents(
    filters: Filter[],
    useCache = true,
    opts?: FetchOpts,
  ): Promise<Event[]> {
    await eventCache.whenReady();
    const forceRelay = opts?.forceRelay ?? false;
    const cacheFirst = opts?.cacheFirst ?? false;
    const byId = new Map<string, Event>();
    const needRelay: Filter[] = [];

    for (const filter of filters) {
      const cached = useCache ? queryCacheForFilter(filter) : [];
      for (const event of cached) byId.set(event.id, event);

      if (filter.ids?.length) {
        const missing = filter.ids.filter((id) => !byId.has(id));
        if (missing.length === 0) {
          if (!forceRelay) {
            this.refreshFilterInBackground(filter);
            continue;
          }
        }
        needRelay.push({ ...filter, ids: missing.length > 0 ? missing : filter.ids });
        continue;
      }

      const skipRelay = !forceRelay && cacheFirst && cached.length > 0;

      if (skipRelay) {
        this.refreshFilterInBackground(filter);
        continue;
      }

      needRelay.push(filter);
    }

    if (needRelay.length > 0) {
      const fresh = await this.fetchFromRelays(needRelay);
      for (const event of fresh) byId.set(event.id, event);
    }

    const events = [...byId.values()];
    if (events.length > 0) eventCache.putMany(events);
    const mutes = await this.getMuteList();
    return filterMutedEvents(events, mutes);
  }

  private refreshFilterInBackground(filter: Filter): void {
    void this.fetchFromRelays([filter]).then((events) => {
      if (events.length > 0) eventCache.putMany(events);
    });
  }

  private async querySingleFilter(filter: Filter): Promise<Event[]> {
    const key = JSON.stringify(filter);
    const inflight = this.inflightQueries.get(key);
    if (inflight) return inflight;

    // Resolve relays before acquiring the queue — getReadRelays may need the queue too.
    const work = (async () => {
      const relays = await getReadRelays();
      return relayQueryQueue.run(() =>
        syncRelayQuery(this.pool, filter, { relays, label: 'querySingleFilter' }),
      );
    })();

    this.inflightQueries.set(key, work);
    try {
      return await work;
    } finally {
      this.inflightQueries.delete(key);
    }
  }

  private async queryRelays(filters: Filter[]): Promise<Event[]> {
    const byId = new Map<string, Event>();
    for (const filter of filters) {
      const batch = await this.querySingleFilter(filter);
      for (const event of batch) byId.set(event.id, event);
    }
    return [...byId.values()];
  }

  private async fetchFromRelays(filters: Filter[]): Promise<Event[]> {
    if (filters.length <= 1) return this.queryRelays(filters);
    return this.fetchFromRelaysBatch(filters);
  }

  /** Run multiple filters in one queue slot (parallel relay fan-out). */
  private async fetchFromRelaysBatch(filters: Filter[]): Promise<Event[]> {
    if (filters.length === 0) return [];
    const relays = await getReadRelays();
    return relayQueryQueue.run(async () => {
      const batches = await Promise.all(
        filters.map((filter) =>
          syncRelayQuery(this.pool, filter, { relays, label: 'batch-filters' }),
        ),
      );
      const byId = new Map<string, Event>();
      for (const batch of batches) {
        for (const event of batch) byId.set(event.id, event);
      }
      return [...byId.values()];
    });
  }

  private async applyMuteFilter(events: Event[]): Promise<Event[]> {
    const mutes = await this.getMuteList();
    return filterMutedEvents(events, mutes);
  }

  async fetchThreads(threadIds: string[]): Promise<Map<string, Event>> {
    await eventCache.whenReady();
    const unique = [...new Set(threadIds)];
    const map = new Map<string, Event>();

    for (const id of unique) {
      const cached = eventCache.peek(id);
      if (cached?.kind === KIND.THREAD) map.set(id, cached);
    }

    const missing = unique.filter((id) => !map.has(id));
    for (const ids of chunkIds(missing, 50)) {
      let batch = await this.fetchFromRelays([
        { ids, kinds: [KIND.THREAD], limit: ids.length },
      ]);
      const found = new Set(batch.map((e) => e.id));
      const stillMissing = ids.filter((id) => !found.has(id));
      if (stillMissing.length > 0) {
        batch = [
          ...batch,
          ...(await this.fetchFromRelays([{ ids: stillMissing, limit: stillMissing.length }])),
        ];
      }
      for (const event of batch) {
        if (event.kind === KIND.THREAD) map.set(event.id, event);
      }
    }

    const threads = [...map.values()];
    if (threads.length > 0) eventCache.putMany(threads);
    return map;
  }

  /** Fetch a thread by id for direct navigation (skips mute filter). */
  async fetchThread(threadId: string): Promise<Event | null> {
    await eventCache.whenReady();

    const cachedThread = this.getCachedThread(threadId);
    if (cachedThread) {
      this.refreshThreadInBackground(threadId);
      return cachedThread;
    }
    return this.refreshThreadFromRelays(threadId);
  }

  private async refreshThreadFromRelays(
    threadId: string,
    timeoutMs = RELAY_QUERY_TIMEOUT_MS,
  ): Promise<Event | null> {
    const relays = await getReadRelays();
    let batch = await relayQueryQueue.run(() =>
      syncRelayQuery(
        this.pool,
        { ids: [threadId], kinds: [KIND.THREAD], limit: 1 },
        { relays, timeoutMs, label: 'thread-refresh' },
      ),
    );
    if (batch.length === 0) {
      batch = await relayQueryQueue.run(() =>
        syncRelayQuery(
          this.pool,
          { ids: [threadId], limit: 1 },
          { relays, timeoutMs, label: 'thread-refresh' },
        ),
      );
    }

    const event = batch[0] ?? null;
    if (!event || event.kind !== KIND.THREAD) return null;

    eventCache.put(event);
    return event;
  }

  async fetchBoardThreads(
    board: string,
    limit = 100,
    opts?: { since?: number },
  ): Promise<Event[]> {
    return this.streamBoardThreads(board, undefined, limit, opts);
  }

  /** Stream board threads as they arrive from relays. */
  async streamBoardThreads(
    board: string,
    onEvent?: (event: Event) => void,
    limit = 100,
    opts?: { since?: number },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const boardNorm = normalizeBoardTag(board);
    const tags = boardTagVariants(boardNorm);
    const byId = new Map<string, Event>();
    const mutes = await this.getMuteList();
    const deadline = queryDeadline();

    const emit = (event: Event): void => {
      if (!eventHasBoardTag(event, boardNorm)) return;
      if (opts?.since != null && event.created_at < opts.since) return;
      if (filterMutedEvents([event], mutes).length === 0) return;
      if (byId.has(event.id)) return;
      byId.set(event.id, event);
      onEvent?.(event);
    };

    for (const e of this.getCachedBoardThreads(boardNorm, limit)) {
      if (opts?.since != null && e.created_at < opts.since) continue;
      emit(e);
    }

    const hadCache = byId.size > 0;
    if (!deadline.expired()) {
      const filter: Filter = {
        kinds: [KIND.THREAD],
        '#t': tags,
        limit,
        ...(opts?.since != null ? { since: opts.since } : {}),
      };
      const relayTimeout = hadCache
        ? Math.min(CACHE_RELAY_REFRESH_MS, deadline.remaining())
        : deadline.remaining();
      if (relayTimeout > 0) {
        await streamRelayQuery(this.pool, filter, (event) => emit(event), {
          timeoutMs: relayTimeout,
          label: 'board-threads',
        });
      }
    }

    eventCache.putMany([...byId.values()]);

    return [...byId.values()]
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }

  async fetchComments(threadId: string): Promise<Event[]> {
    return this.streamCommentsForThreads([threadId]);
  }

  /** Stream comments as they arrive; resolves when relays finish or the global timeout elapses. */
  async streamCommentsForThreads(
    threadIds: string[],
    onEvent?: (event: Event) => void,
    opts?: { since?: number },
  ): Promise<Event[]> {
    const ids = [...new Set(threadIds)].slice(0, 50);
    if (ids.length === 0) return [];

    const key = ids.slice().sort().join(',');
    const existing = this.inflightCommentStreams.get(key);
    if (existing) {
      if (onEvent) {
        for (const event of existing.emitted.values()) onEvent(event);
        existing.listeners.add(onEvent);
      }
      return existing.promise;
    }

    const listeners = new Set<(event: Event) => void>();
    if (onEvent) listeners.add(onEvent);
    const emitted = new Map<string, Event>();

    const notify = (event: Event): void => {
      if (emitted.has(event.id)) return;
      emitted.set(event.id, event);
      for (const fn of listeners) fn(event);
    };

    const promise = this.doStreamCommentsForThreads(ids, notify, opts);
    this.inflightCommentStreams.set(key, { promise, listeners, emitted });
    try {
      return await promise;
    } finally {
      this.inflightCommentStreams.delete(key);
    }
  }

  private async doStreamCommentsForThreads(
    ids: string[],
    onEvent?: (event: Event) => void,
    opts?: { since?: number },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const byId = new Map<string, Event>();
    const mutes = await this.getMuteList();
    const deadline = queryDeadline();

    const emit = (event: Event): void => {
      if (byId.has(event.id)) return;
      if (filterMutedEvents([event], mutes).length === 0) return;
      byId.set(event.id, event);
      onEvent?.(event);
    };

    for (const id of ids) {
      for (const c of eventCache.getCommentsForThread(id)) {
        if (opts?.since != null && c.created_at < opts.since) continue;
        emit(c);
      }
    }

    const hadCache = byId.size > 0;
    for (const chunk of chunkIds(ids, COMMENT_CHUNK)) {
      if (deadline.expired()) break;
      const relayTimeout = hadCache
        ? Math.min(CACHE_RELAY_REFRESH_MS, deadline.remaining())
        : deadline.remaining();
      if (relayTimeout <= 0) break;
      await streamRelayQuery(
        this.pool,
        {
          kinds: [KIND.COMMENT],
          '#E': chunk,
          limit: 500,
          ...(opts?.since != null ? { since: opts.since } : {}),
        },
        (event) => emit(event),
        { timeoutMs: relayTimeout, label: 'comments' },
      );
    }

    eventCache.putMany([...byId.values()]);
    return [...byId.values()].sort((a, b) => a.created_at - b.created_at);
  }

  /** Batch-fetch comments for many threads (few relay REQs instead of one per thread). */
  async fetchCommentsForThreads(
    threadIds: string[],
    opts?: { since?: number; forceRelay?: boolean },
  ): Promise<Event[]> {
    return this.streamCommentsForThreads(threadIds, undefined, opts);
  }

  /** Events referencing post ids (`#e`) and/or address coordinates (`#a` / `#A`). */
  fetchProfilesFromCache(pubkeys: string[]): Map<string, Event> {
    const unique = [...new Set(pubkeys)];
    const fromCache = eventCache.getLatestByAuthors(KIND.METADATA, unique);
    const map = new Map<string, Event>();
    for (const pk of unique) {
      const profile = fromCache.get(pk);
      if (profile) map.set(pk, profile);
    }
    return map;
  }

  fetchThreadsFromCache(threadIds: string[]): Map<string, Event> {
    const map = new Map<string, Event>();
    for (const id of new Set(threadIds)) {
      const cached = this.getCachedThread(id);
      if (cached) map.set(id, cached);
    }
    return map;
  }

  fetchReactionsFromCache(
    eventIds: string[],
    opts?: { since?: number; maxTargets?: number },
  ): Event[] {
    const maxTargets = opts?.maxTargets ?? 100;
    const ids = [...new Set(eventIds)].slice(0, maxTargets);
    if (ids.length === 0) return [];
    const idSet = new Set(ids);
    return eventCache.getReactionsForTargets(idSet).filter(
      (r) => opts?.since == null || r.created_at >= opts.since,
    );
  }

  async fetchRepliesToPosts(
    postIds: string[],
    opts?: {
      since?: number;
      forceRelay?: boolean;
      cacheFirst?: boolean;
      limit?: number;
      chunkSize?: number;
      kinds?: number[];
      addressCoordinates?: string[];
    },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(postIds)];
    const coordinates = [...new Set(opts?.addressCoordinates ?? [])];
    if (ids.length === 0 && coordinates.length === 0) return [];

    const byId = new Map<string, Event>();
    const kinds = opts?.kinds ?? [KIND.COMMENT];
    for (const event of queryCachedEventsForTargets(ids, kinds, opts?.since, coordinates)) {
      byId.set(event.id, event);
    }

    const limit = opts?.limit ?? 300;
    const chunkSize = opts?.chunkSize ?? COMMENT_CHUNK;
    const forceRelay = opts?.forceRelay ?? false;
    const cacheFirst = opts?.cacheFirst ?? false;

    const relayFilters: Filter[] = [];

    const collectTagBatch = (tagKey: '#e' | '#a' | '#A', values: string[]): void => {
      for (const chunk of chunkIds(values, chunkSize)) {
        const filter: Filter = {
          kinds,
          [tagKey]: chunk,
          limit,
          ...(opts?.since != null ? { since: opts.since } : {}),
        };
        const chunkCached = queryCachedEventsForTargets(
          tagKey === '#e' ? chunk : [],
          kinds,
          opts?.since,
          tagKey === '#e' ? [] : chunk,
        );
        if (chunkCached.length > 0 && !forceRelay) {
          for (const e of chunkCached) byId.set(e.id, e);
          this.refreshFilterInBackground(filter);
          continue;
        }
        // Address-tag replies are rare; skip slow relay round-trips when cache has nothing.
        if (chunkCached.length === 0 && !forceRelay && (tagKey !== '#e' || cacheFirst)) continue;
        relayFilters.push(filter);
      }
    };

    if (ids.length > 0) collectTagBatch('#e', ids);
    if (coordinates.length > 0) {
      collectTagBatch('#a', coordinates);
      collectTagBatch('#A', coordinates);
    }

    if (relayFilters.length > 0) {
      const batch = await this.fetchFromRelays(relayFilters);
      for (const e of batch) byId.set(e.id, e);
    }

    eventCache.putMany([...byId.values()]);

    return this.applyMuteFilter([...byId.values()]);
  }

  /** Batch-fetch kind 7 vote reactions for thread posts and replies. */
  async fetchReactionsForEvents(
    eventIds: string[],
    opts?: { since?: number; forceRelay?: boolean; cacheFirst?: boolean; maxTargets?: number },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const maxTargets = opts?.maxTargets ?? 100;
    const ids = [...new Set(eventIds)].slice(0, maxTargets);
    if (ids.length === 0) return [];

    const idSet = new Set(ids);
    const byId = new Map<string, Event>();

    for (const r of eventCache.getReactionsForTargets(idSet)) {
      if (opts?.since == null || r.created_at >= opts.since) byId.set(r.id, r);
    }

    const forceRelay = opts?.forceRelay ?? false;
    const cacheFirst = opts?.cacheFirst ?? false;

    const relayFilters: Filter[] = [];

    for (const chunk of chunkIds(ids, REACTION_CHUNK)) {
      const chunkSet = new Set(chunk);
      const chunkHasCache = [...byId.values()].some((r) => {
        const targetId = reactionTargetId(r, idSet);
        return targetId != null && chunkSet.has(targetId);
      });

      const filter: Filter = {
        kinds: [KIND.REACTION],
        '#e': chunk,
        limit: 300,
        ...(opts?.since != null ? { since: opts.since } : {}),
      };
      if (chunkHasCache && !forceRelay) {
        this.refreshFilterInBackground(filter);
        continue;
      }
      if (cacheFirst && !forceRelay) continue;
      relayFilters.push(filter);
    }

    if (relayFilters.length > 0) {
      const batch = await this.fetchFromRelays(relayFilters);
      for (const r of batch) {
        if (reactionTargetId(r, idSet)) byId.set(r.id, r);
      }
    }
    eventCache.putMany([...byId.values()]);

    return this.applyMuteFilter([...byId.values()]);
  }

  async fetchProfiles(pubkeys: string[]): Promise<Map<string, Event>> {
    const unique = [...new Set(pubkeys)];
    if (unique.length === 0) return new Map();

    const fromCache = eventCache.getLatestByAuthors(KIND.METADATA, unique);
    const missing = unique.filter((pk) => !fromCache.has(pk));

    if (missing.length > 0) {
      const fetched = await this.coalesceProfileFetch(missing);
      for (const [pk, profile] of fetched) {
        const prev = fromCache.get(pk);
        if (!prev || profile.created_at > prev.created_at) fromCache.set(pk, profile);
      }
    }

    const map = new Map<string, Event>();
    for (const pk of unique) {
      const profile = fromCache.get(pk);
      if (profile) map.set(pk, profile);
    }
    return map;
  }

  private coalesceProfileFetch(pubkeys: string[]): Promise<Map<string, Event>> {
    return new Promise((resolve) => {
      this.profileCoalesceWaiters.push({ wanted: pubkeys, resolve });
      for (const pk of pubkeys) this.profileCoalesceKeys.add(pk);
      if (!this.profileCoalesceFlush) {
        this.profileCoalesceFlush = this.flushProfileCoalesce().finally(() => {
          this.profileCoalesceFlush = null;
        });
      }
    });
  }

  private async flushProfileCoalesce(): Promise<void> {
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    const waiters = this.profileCoalesceWaiters.splice(0);
    const keys = [...this.profileCoalesceKeys];
    this.profileCoalesceKeys.clear();

    const fetched = new Map<string, Event>();
    if (keys.length > 0) {
      const events = await this.fetchEvents([
        { kinds: [KIND.METADATA], authors: keys, limit: keys.length },
      ]);
      for (const e of events) {
        const prev = fetched.get(e.pubkey);
        if (!prev || e.created_at > prev.created_at) fetched.set(e.pubkey, e);
      }
    }

    for (const waiter of waiters) {
      const subset = new Map<string, Event>();
      for (const pk of waiter.wanted) {
        const profile = fetched.get(pk);
        if (profile) subset.set(pk, profile);
      }
      waiter.resolve(subset);
    }
  }

  /** Board tags from cached threads only — instant first paint. */
  getCachedBoardTags(limit = 200, since?: number): string[] {
    const filter: Filter = {
      kinds: [KIND.THREAD],
      limit,
      ...(since != null ? { since } : {}),
    };
    return this.boardTagsFromEvents(queryCacheForFilter(filter));
  }

  private boardTagsFromEvents(events: Event[]): string[] {
    const counts = new Map<string, number>();
    for (const e of events) {
      for (const t of e.tags) {
        if (t[0] !== 't' || !t[1]) continue;
        counts.set(normalizeBoardTag(t[1]), (counts.get(normalizeBoardTag(t[1])) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
  }

  async discoverBoards(limit = 200, opts?: { since?: number }): Promise<string[]> {
    return this.streamDiscoverBoards(undefined, limit, opts);
  }

  /** Stream board discovery — calls onTags whenever the board list changes. */
  async streamDiscoverBoards(
    onTags?: (tags: string[]) => void,
    limit = 200,
    opts?: { since?: number },
  ): Promise<string[]> {
    await eventCache.whenReady();

    const filter: Filter = {
      kinds: [KIND.THREAD],
      limit,
      ...(opts?.since != null ? { since: opts.since } : {}),
    };
    const mutes = await this.getMuteList();
    const counts = new Map<string, number>();
    const events = new Map<string, Event>();
    const deadline = queryDeadline();

    const publishTags = (): string[] => {
      const tags = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([tag]) => tag);
      onTags?.(tags);
      return tags;
    };

    const addThread = (event: Event): void => {
      if (events.has(event.id)) return;
      if (filterMutedEvents([event], mutes).length === 0) return;
      events.set(event.id, event);
      for (const t of event.tags) {
        if (t[0] !== 't' || !t[1]) continue;
        const tag = normalizeBoardTag(t[1]);
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      publishTags();
    };

    for (const e of queryCacheForFilter(filter)) addThread(e);

    const hadCache = events.size > 0;
    if (!deadline.expired()) {
      const relayTimeout = hadCache
        ? Math.min(CACHE_RELAY_REFRESH_MS, deadline.remaining())
        : deadline.remaining();
      if (relayTimeout > 0) {
        await streamRelayQuery(
          this.pool,
          filter,
          (event) => {
            addThread(event);
          },
          { timeoutMs: relayTimeout, label: 'discover-boards' },
        );
      }
    }

    if (events.size > 0) eventCache.putMany([...events.values()]);
    return publishTags();
  }

  computeThreadStats(
    threads: Event[],
    comments: Event[],
    reactions: Event[] = [],
  ): Map<string, ThreadStats> {
    const stats = new Map<string, ThreadStats>();
    const threadIds = new Set(threads.map((t) => t.id));

    for (const thread of threads) {
      stats.set(thread.id, { replyCount: 0, lastBump: thread.created_at });
    }

    for (const comment of comments) {
      const root = comment.tags.find((t) => t[0] === 'E' && t[1]);
      if (!root?.[1]) continue;
      const s = stats.get(root[1]);
      if (!s) continue;
      s.replyCount += 1;
      s.lastBump = Math.max(s.lastBump, comment.created_at);
    }

    for (const reaction of reactions) {
      if (!normalizeVoteContent(reaction.content)) continue;
      const targetId = reactionTargetId(reaction, threadIds);
      if (!targetId) continue;
      const s = stats.get(targetId);
      if (!s) continue;
      s.lastBump = Math.max(s.lastBump, reaction.created_at);
    }

    return stats;
  }

  displayName(profile: Event | undefined, pubkey: string): string {
    if (isAnonSessionPubkey(pubkey)) return anonDisplayName(pubkey);
    return displayNameFromProfile(profile, pubkey);
  }

  npub(pubkey: string): string {
    try {
      return nip19.npubEncode(pubkey);
    } catch {
      return pubkey;
    }
  }

  close(): void {
    this.pool.close(loadSettings().relays);
  }
}

export const nostr = new NostrClient();

onIdentityChange(() => {
  nostr.invalidateMuteListCache();
});
