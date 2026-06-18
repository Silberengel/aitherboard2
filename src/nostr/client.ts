import {
  type Event,
  type Filter,
  SimplePool,
  nip19,
} from 'nostr-tools';
import { displayNameFromProfile } from './profiles';
import { anonDisplayName, isAnonSessionPubkey } from './session-identity';
import { getReadRelays } from './relays';
import { ensureMuteList, filterMutedEvents } from './mute-list';
import { eventCache } from '../cache/event-cache';
import { KIND, loadSettings, type ThreadStats } from '../types';
import { reactionTargetId } from './votes';

const RELAY_QUERY_MS = 6000;

class NostrClient {
  private pool = new SimplePool();

  get relays(): string[] {
    return loadSettings().relays;
  }

  async fetchEvents(filters: Filter[], useCache = true): Promise<Event[]> {
    await eventCache.whenReady();

    if (useCache) {
      // Return cached hits immediately for id-scoped filters; still fetch fresh from relays.
      const idFilter = filters.find((f) => f.ids?.length);
      if (idFilter?.ids) {
        const cached = eventCache.getMany(idFilter.ids);
        if (cached.length === idFilter.ids.length) {
          void this.fetchFromRelays(filters).then((fresh) => eventCache.putMany(fresh));
          const mutes = await ensureMuteList();
          return filterMutedEvents(cached, mutes);
        }
      }
    }

    const events = await this.fetchFromRelays(filters);
    eventCache.putMany(events);
    const mutes = await ensureMuteList();
    return filterMutedEvents(events, mutes);
  }

  private async queryRelays(filters: Filter[]): Promise<Event[]> {
    const relays = await getReadRelays();
    const batches = await Promise.all(
      filters.map((filter) =>
        this.pool.querySync(relays, filter, { maxWait: RELAY_QUERY_MS }),
      ),
    );
    const byId = new Map<string, Event>();
    for (const batch of batches) {
      for (const event of batch) byId.set(event.id, event);
    }
    return [...byId.values()];
  }

  private async fetchFromRelays(filters: Filter[]): Promise<Event[]> {
    return this.queryRelays(filters);
  }

  async fetchThread(threadId: string): Promise<Event | null> {
    const events = await this.fetchEvents([{ ids: [threadId], kinds: [KIND.THREAD] }]);
    return events[0] ?? null;
  }

  private async applyMuteFilter(events: Event[]): Promise<Event[]> {
    const mutes = await ensureMuteList();
    return filterMutedEvents(events, mutes);
  }

  async fetchBoardThreads(board: string, limit = 100): Promise<Event[]> {
    await eventCache.whenReady();

    const cached = eventCache
      .getByKind(KIND.THREAD)
      .filter((e) => e.tags.some((t) => t[0] === 't' && t[1] === board))
      .slice(0, limit);

    const fresh = await this.fetchFromRelays([
      { kinds: [KIND.THREAD], '#t': [board], limit },
    ]);
    eventCache.putMany(fresh);

    const byId = new Map<string, Event>();
    for (const e of [...cached, ...fresh]) byId.set(e.id, e);
    const merged = [...byId.values()].sort((a, b) => b.created_at - a.created_at);
    return this.applyMuteFilter(merged);
  }

  async fetchComments(threadId: string): Promise<Event[]> {
    return this.fetchCommentsForThreads([threadId]);
  }

  /** Batch-fetch comments for many threads (few relay REQs instead of one per thread). */
  async fetchCommentsForThreads(threadIds: string[]): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(threadIds)].slice(0, 50);
    if (ids.length === 0) return [];

    const cached: Event[] = [];
    for (const id of ids) {
      cached.push(...eventCache.getCommentsForThread(id));
    }

    const fresh: Event[] = [];
    const chunkSize = 10;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const batch = await this.fetchFromRelays([
        { kinds: [KIND.COMMENT], '#E': chunk, limit: 500 },
      ]);
      fresh.push(...batch);
    }
    eventCache.putMany(fresh);

    const byId = new Map<string, Event>();
    for (const e of [...cached, ...fresh]) byId.set(e.id, e);
   

 const merged = [...byId.values()].sort((a, b) => a.created_at - b.created_at);
    return this.applyMuteFilter(merged);
  }

  /** Batch-fetch kind 7 vote reactions for thread posts and replies. */
  async fetchReactionsForEvents(eventIds: string[]): Promise<Event[]> {
    await eventCache.whenReady();

    const ids = [...new Set(eventIds)].slice(0, 100);
    if (ids.length === 0) return [];

    const idSet = new Set(ids);
    const byId = new Map<string, Event>();

    for (const r of eventCache.getByKind(KIND.REACTION)) {
      if (reactionTargetId(r, idSet)) byId.set(r.id, r);
    }

    const chunkSize = 5;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (targetId) => {
          const batch = await this.fetchFromRelays([
            { kinds: [KIND.REACTION], '#e': [targetId], limit: 200 },
            { kinds: [KIND.REACTION], '#E': [targetId], limit: 200 },
          ]);
          for (const r of batch) {
            if (reactionTargetId(r, idSet) === targetId) byId.set(r.id, r);
          }
        }),
      );
    }

    const merged = [...byId.values()];
    eventCache.putMany(merged);
    return this.applyMuteFilter(merged);
  }

  async fetchProfiles(pubkeys: string[]): Promise<Map<string, Event>> {
    const unique = [...new Set(pubkeys)];
    if (unique.length === 0) return new Map();

    const events = await this.fetchEvents([
      { kinds: [KIND.METADATA], authors: unique, limit: unique.length },
    ]);

    const map = new Map<string, Event>();
    for (const e of events) map.set(e.pubkey, e);
    return map;
  }

  async discoverBoards(limit = 200): Promise<string[]> {
    await eventCache.whenReady();

    const cached = eventCache.getByKind(KIND.THREAD).slice(0, limit);
    const fresh = await this.fetchFromRelays([{ kinds: [KIND.THREAD], limit }]);
    eventCache.putMany(fresh);

    const counts = new Map<string, number>();
    const mutes = await ensureMuteList();
    for (const e of filterMutedEvents([...cached, ...fresh], mutes)) {
      for (const t of e.tags) {
        if (t[0] !== 't' || !t[1]) continue;
        counts.set(t[1], (counts.get(t[1]) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
  }

  computeThreadStats(threads: Event[], comments: Event[]): Map<string, ThreadStats> {
    const stats = new Map<string, ThreadStats>();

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
