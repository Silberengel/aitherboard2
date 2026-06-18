import {
  type Event,
  type Filter,
  SimplePool,
  nip19,
} from 'nostr-tools';
import { displayNameFromProfile } from './profiles';
import { anonDisplayName, isAnonSessionPubkey, onIdentityChange } from './session-identity';
import { ensureMuteList, filterMutedEvents, type MuteList } from './mute-list';
import { queryCacheForFilter, queryCachedCommentsForTargets } from './filter-match';
import { relayQueryQueue } from './relay-queue';
import { getReadRelays } from './relays';
import { eventCache } from '../cache/event-cache';
import { KIND, loadSettings, type ThreadStats } from '../types';
import { normalizeVoteContent, reactionTargetId } from './votes';

const RELAY_QUERY_MS = 5000;
const COMMENT_CHUNK = 15;
const REACTION_CHUNK = 15;

export interface FetchOpts {
  /** When true, always query relays even if cache has matches. */
  forceRelay?: boolean;
  /** When true, return cache hits immediately and refresh relays in the background. */
  cacheFirst?: boolean;
}

function chunkIds(ids: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

class NostrClient {
  private pool = new SimplePool();
  private inflightQueries = new Map<string, Promise<Event[]>>();
  private muteListCache: MuteList | null = null;
  private muteInFlight: Promise<MuteList> | null = null;

  get relays(): string[] {
    return loadSettings().relays;
  }

  /** Cached board threads for instant first paint. */
  getCachedBoardThreads(board: string, limit = 100): Event[] {
    return eventCache
      .getByKind(KIND.THREAD)
      .filter((e) => e.tags.some((t) => t[0] === 't' && t[1] === board))
      .slice(0, limit);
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
    const byId = new Map<string, Event>();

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
        const ids = missing.length > 0 ? missing : filter.ids;
        const fresh = await this.fetchFromRelays([{ ...filter, ids }]);
        for (const event of fresh) byId.set(event.id, event);
        continue;
      }

      const cacheFirst =
        opts?.cacheFirst ??
        (filter.since != null || (filter.authors?.length ?? 0) > 0);
      const skipRelay = !forceRelay && cacheFirst && cached.length > 0;

      if (skipRelay) {
        this.refreshFilterInBackground(filter);
        continue;
      }

      const fresh = await this.fetchFromRelays([filter]);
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
        this.pool.querySync(relays, filter, { maxWait: RELAY_QUERY_MS }),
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
    return this.queryRelays(filters);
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
      const events = await this.fetchEvents([{ ids, kinds: [KIND.THREAD], limit: ids.length }]);
      for (const event of events) map.set(event.id, event);
    }

    return map;
  }

  async fetchThread(threadId: string): Promise<Event | null> {
    const cached = eventCache.peek(threadId);
    if (cached?.kind === KIND.THREAD) {
      this.refreshFilterInBackground({ ids: [threadId], kinds: [KIND.THREAD], limit: 1 });
      const mutes = await this.getMuteList();
      return filterMutedEvents([cached], mutes)[0] ?? null;
    }
    const events = await this.fetchEvents([{ ids: [threadId], kinds: [KIND.THREAD], limit: 1 }]);
    return events[0] ?? null;
  }

  async fetchBoardThreads(
    board: string,
    limit = 100,
    opts?: { since?: number },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const filter: Filter = {
      kinds: [KIND.THREAD],
      '#t': [board],
      limit,
      ...(opts?.since != null ? { since: opts.since } : {}),
    };
    const cached = queryCacheForFilter(filter);
    const fresh = await this.fetchFromRelays([filter]);
    eventCache.putMany(fresh);

    const byId = new Map<string, Event>();
    for (const e of [...cached, ...fresh]) byId.set(e.id, e);
    const merged = [...byId.values()].sort((a, b) => b.created_at - a.created_at);
    const inWindow =
      opts?.since != null ? merged.filter((e) => e.created_at >= opts.since!) : merged;
    return this.applyMuteFilter(inWindow.slice(0, limit));
  }

  async fetchComments(threadId: string): Promise<Event[]> {
    return this.fetchCommentsForThreads([threadId]);
  }

  /** Batch-fetch comments for many threads (few relay REQs instead of one per thread). */
  async fetchCommentsForThreads(
    threadIds: string[],
    opts?: { since?: number; forceRelay?: boolean },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(threadIds)].slice(0, 50);
    if (ids.length === 0) return [];

    const byId = new Map<string, Event>();
    for (const id of ids) {
      for (const c of eventCache.getCommentsForThread(id)) {
        if (opts?.since != null && c.created_at < opts.since) continue;
        byId.set(c.id, c);
      }
    }

    const forceRelay = opts?.forceRelay ?? false;
    const skipRelay = !forceRelay && opts?.since != null && byId.size > 0;

    if (skipRelay) {
      for (const chunk of chunkIds(ids, COMMENT_CHUNK)) {
        const filter: Filter = {
          kinds: [KIND.COMMENT],
          '#E': chunk,
          limit: 500,
          since: opts!.since,
        };
        this.refreshFilterInBackground(filter);
      }
    } else {
      for (const chunk of chunkIds(ids, COMMENT_CHUNK)) {
        const batch = await this.fetchFromRelays([
          {
            kinds: [KIND.COMMENT],
            '#E': chunk,
            limit: 500,
            ...(opts?.since != null ? { since: opts.since } : {}),
          },
        ]);
        for (const e of batch) byId.set(e.id, e);
      }
      eventCache.putMany([...byId.values()]);
    }

    const merged = [...byId.values()].sort((a, b) => a.created_at - b.created_at);
    return this.applyMuteFilter(merged);
  }

  /** Comments replying to specific post IDs (via #e tags). */
  async fetchRepliesToPosts(
    postIds: string[],
    opts?: { since?: number; forceRelay?: boolean; limit?: number },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(postIds)];
    if (ids.length === 0) return [];

    const byId = new Map<string, Event>();
    for (const event of queryCachedCommentsForTargets(ids, opts?.since)) {
      byId.set(event.id, event);
    }

    const forceRelay = opts?.forceRelay ?? false;
    const limit = opts?.limit ?? 300;
    const skipRelay = !forceRelay && opts?.since != null && byId.size > 0;

    if (skipRelay) {
      for (const chunk of chunkIds(ids, COMMENT_CHUNK)) {
        const filter: Filter = {
          kinds: [KIND.COMMENT],
          '#e': chunk,
          limit,
          since: opts!.since,
        };
        this.refreshFilterInBackground(filter);
      }
    } else {
      for (const chunk of chunkIds(ids, COMMENT_CHUNK)) {
        const batch = await this.fetchFromRelays([
          {
            kinds: [KIND.COMMENT],
            '#e': chunk,
            limit,
            ...(opts?.since != null ? { since: opts.since } : {}),
          },
        ]);
        for (const e of batch) byId.set(e.id, e);
      }
      eventCache.putMany([...byId.values()]);
    }

    return this.applyMuteFilter([...byId.values()]);
  }

  /** Batch-fetch kind 7 vote reactions for thread posts and replies. */
  async fetchReactionsForEvents(
    eventIds: string[],
    opts?: { since?: number; forceRelay?: boolean },
  ): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(eventIds)].slice(0, 100);
    if (ids.length === 0) return [];

    const idSet = new Set(ids);
    const byId = new Map<string, Event>();

    for (const r of eventCache.getReactionsForTargets(idSet)) {
      if (opts?.since == null || r.created_at >= opts.since) byId.set(r.id, r);
    }

    const forceRelay = opts?.forceRelay ?? false;
    const skipRelay = !forceRelay && opts?.since != null && byId.size > 0;

    if (skipRelay) {
      for (const chunk of chunkIds(ids, REACTION_CHUNK)) {
        const filter: Filter = {
          kinds: [KIND.REACTION],
          '#e': chunk,
          limit: 300,
          since: opts!.since,
        };
        this.refreshFilterInBackground(filter);
      }
    } else if (forceRelay || byId.size === 0 || opts?.since == null) {
      for (const chunk of chunkIds(ids, REACTION_CHUNK)) {
        const batch = await this.fetchFromRelays([
          {
            kinds: [KIND.REACTION],
            '#e': chunk,
            limit: 300,
            ...(opts?.since != null ? { since: opts.since } : {}),
          },
        ]);
        for (const r of batch) {
          if (reactionTargetId(r, idSet)) byId.set(r.id, r);
        }
      }
      eventCache.putMany([...byId.values()]);
    } else {
      for (const chunk of chunkIds(ids, REACTION_CHUNK)) {
        const filter: Filter = {
          kinds: [KIND.REACTION],
          '#e': chunk,
          limit: 300,
          ...(opts?.since != null ? { since: opts.since } : {}),
        };
        this.refreshFilterInBackground(filter);
      }
    }

    return this.applyMuteFilter([...byId.values()]);
  }

  async fetchProfiles(pubkeys: string[]): Promise<Map<string, Event>> {
    const unique = [...new Set(pubkeys)];
    if (unique.length === 0) return new Map();

    const needed = new Set(unique);
    const fromCache = new Map<string, Event>();
    for (const e of eventCache.getByKind(KIND.METADATA)) {
      if (!needed.has(e.pubkey)) continue;
      const prev = fromCache.get(e.pubkey);
      if (!prev || e.created_at > prev.created_at) fromCache.set(e.pubkey, e);
    }

    const missing = unique.filter((pk) => !fromCache.has(pk));
    if (missing.length > 0) {
      const events = await this.fetchEvents([
        { kinds: [KIND.METADATA], authors: missing, limit: missing.length },
      ]);
      for (const e of events) {
        const prev = fromCache.get(e.pubkey);
        if (!prev || e.created_at > prev.created_at) fromCache.set(e.pubkey, e);
      }
    }

    const map = new Map<string, Event>();
    for (const pk of unique) {
      const profile = fromCache.get(pk);
      if (profile) map.set(pk, profile);
    }
    return map;
  }

  async discoverBoards(limit = 200, opts?: { since?: number }): Promise<string[]> {
    await eventCache.whenReady();

    const filter: Filter = {
      kinds: [KIND.THREAD],
      limit,
      ...(opts?.since != null ? { since: opts.since } : {}),
    };
    const cached = queryCacheForFilter(filter);
    const fresh = await this.fetchFromRelays([filter]);
    eventCache.putMany(fresh);

    const counts = new Map<string, number>();
    const mutes = await this.getMuteList();
    const byId = new Map<string, Event>();
    for (const e of [...cached, ...fresh]) byId.set(e.id, e);
    for (const e of filterMutedEvents([...byId.values()], mutes)) {
      for (const t of e.tags) {
        if (t[0] !== 't' || !t[1]) continue;
        counts.set(t[1], (counts.get(t[1]) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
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
