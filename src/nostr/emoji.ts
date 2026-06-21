import type { Event } from 'nostr-tools';
import { queryCacheForFilter } from './filter-match';
import { nostr } from './client';
import { KIND } from '../types';

export type EmojiResolver = {
  resolve(shortcode: string, authorPubkey?: string): string | null;
};

const pubkeyCache = new Map<string, Map<string, string>>();
let globalCache: Map<string, string> | null = null;
let globalLoad: Promise<Map<string, string>> | null = null;
let pubkeyBatchLoad: Promise<void> | null = null;
const pendingPubkeys = new Set<string>();

function parseEmojiTags(event: Event): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of event.tags) {
    if (tag[0] === 'emoji' && tag[1] && tag[2]) {
      map.set(tag[1], tag[2]);
    }
  }
  return map;
}

function emojisFromEvents(events: Event[]): Map<string, string> {
  const map = new Map<string, string>();
  const sorted = [...events].sort((a, b) => a.created_at - b.created_at);
  for (const event of sorted) {
    for (const [code, url] of parseEmojiTags(event)) {
      map.set(code, url);
    }
  }
  return map;
}

function indexPubkeyEmojis(events: Event[]): void {
  const byPubkey = new Map<string, Event[]>();
  for (const event of events) {
    let list = byPubkey.get(event.pubkey);
    if (!list) {
      list = [];
      byPubkey.set(event.pubkey, list);
    }
    list.push(event);
  }
  for (const [pubkey, pubkeyEvents] of byPubkey) {
    pubkeyCache.set(pubkey, emojisFromEvents(pubkeyEvents));
  }
}

function ensurePubkeyEmojisLoaded(pubkeys: string[]): void {
  const missing = pubkeys.filter((pk) => !pubkeyCache.has(pk));
  if (missing.length === 0) return;

  for (const pk of missing) pendingPubkeys.add(pk);

  if (!pubkeyBatchLoad) {
    pubkeyBatchLoad = (async () => {
      while (pendingPubkeys.size > 0) {
        const batch = [...pendingPubkeys].slice(0, 20);
        for (const pk of batch) pendingPubkeys.delete(pk);

        const cached = queryCacheForFilter({
          kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK],
          authors: batch,
          limit: batch.length * 50,
        });
        indexPubkeyEmojis(cached);

        const stillMissing = batch.filter((pk) => !pubkeyCache.has(pk));
        if (stillMissing.length > 0) {
          const fresh = await nostr.fetchEvents(
            [
              {
                kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK],
                authors: stillMissing,
                limit: stillMissing.length * 50,
              },
            ],
            true,
            { cacheFirst: true },
          );
          indexPubkeyEmojis(fresh);
        }

        for (const pk of batch) {
          if (!pubkeyCache.has(pk)) pubkeyCache.set(pk, new Map());
        }
      }
    })().finally(() => {
      pubkeyBatchLoad = null;
    });
  }
}

function loadGlobalEmojis(): Promise<Map<string, string>> {
  if (globalCache) return Promise.resolve(globalCache);
  if (globalLoad) return globalLoad;

  globalLoad = (async () => {
    const cached = queryCacheForFilter({
      kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK],
      limit: 150,
    });
    if (cached.length > 0) {
      globalCache = emojisFromEvents(cached);
      void nostr
        .fetchEvents([{ kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK], limit: 150 }], true, {
          cacheFirst: true,
        })
        .then((fresh) => {
          if (fresh.length > 0) globalCache = emojisFromEvents(fresh);
        });
      return globalCache;
    }

    const events = await nostr.fetchEvents(
      [{ kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK], limit: 150 }],
      true,
      { cacheFirst: true },
    );
    globalCache = emojisFromEvents(events);
    return globalCache;
  })();

  return globalLoad;
}

function globalFromCache(): Map<string, string> {
  if (globalCache) return globalCache;
  const cached = queryCacheForFilter({
    kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK],
    limit: 150,
  });
  if (cached.length > 0) {
    globalCache = emojisFromEvents(cached);
    void loadGlobalEmojis();
    return globalCache;
  }
  void loadGlobalEmojis();
  return new Map();
}

/** Synchronous resolver from cache — never blocks on relays. */
export function getEmojiResolver(events: Event[]): EmojiResolver {
  const inline = new Map<string, string>();
  const pubkeys = [...new Set(events.map((e) => e.pubkey))];

  for (const event of events) {
    for (const [code, url] of parseEmojiTags(event)) {
      inline.set(code, url);
    }
  }

  const global = globalFromCache();
  ensurePubkeyEmojisLoaded(pubkeys);

  const byPubkey = new Map<string, Map<string, string>>();
  for (const pk of pubkeys) {
    byPubkey.set(pk, pubkeyCache.get(pk) ?? new Map());
  }

  return {
    resolve(shortcode: string, authorPubkey?: string): string | null {
      if (inline.has(shortcode)) return inline.get(shortcode)!;
      if (authorPubkey) {
        const author = byPubkey.get(authorPubkey);
        if (author?.has(shortcode)) return author.get(shortcode)!;
      }
      if (global.has(shortcode)) return global.get(shortcode)!;
      return null;
    },
  };
}

export async function buildEmojiLookup(events: Event[]): Promise<EmojiResolver> {
  return getEmojiResolver(events);
}
