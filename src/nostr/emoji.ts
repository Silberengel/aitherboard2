import type { Event } from 'nostr-tools';
import { nostr } from './client';
import { KIND } from '../types';

export type EmojiResolver = {
  resolve(shortcode: string, authorPubkey?: string): string | null;
};

const pubkeyCache = new Map<string, Map<string, string>>();
let globalCache: Map<string, string> | null = null;
let globalLoad: Promise<Map<string, string>> | null = null;

function parseEmojiTags(event: Event): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of event.tags) {
    if (tag[0] === 'emoji' && tag[1] && tag[2]) {
      map.set(tag[1], tag[2]);
    }
  }
  return map;
}

async function fetchPubkeyEmojis(pubkey: string): Promise<Map<string, string>> {
  if (pubkeyCache.has(pubkey)) return pubkeyCache.get(pubkey)!;

  const events = await nostr.fetchEvents([
    { kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK], authors: [pubkey], limit: 50 },
  ]);

  const map = new Map<string, string>();
  const sorted = [...events].sort((a, b) => a.created_at - b.created_at);
  for (const event of sorted) {
    for (const tag of event.tags) {
      if (tag[0] === 'emoji' && tag[1] && tag[2]) {
        map.set(tag[1], tag[2]);
      }
    }
  }

  pubkeyCache.set(pubkey, map);
  return map;
}

async function loadGlobalEmojis(): Promise<Map<string, string>> {
  if (globalCache) return globalCache;
  if (globalLoad) return globalLoad;

  globalLoad = (async () => {
    const map = new Map<string, string>();
    const events = await nostr.fetchEvents([
      { kinds: [KIND.EMOJI_SET, KIND.EMOJI_PACK], limit: 150 },
    ]);

    const sorted = [...events].sort((a, b) => a.created_at - b.created_at);
    for (const event of sorted) {
      for (const tag of event.tags) {
        if (tag[0] === 'emoji' && tag[1] && tag[2]) {
          map.set(tag[1], tag[2]);
        }
      }
    }

    globalCache = map;
    return map;
  })();

  return globalLoad;
}

export async function buildEmojiLookup(events: Event[]): Promise<EmojiResolver> {
  const inline = new Map<string, string>();
  const pubkeys = [...new Set(events.map((e) => e.pubkey))];

  for (const event of events) {
    for (const [code, url] of parseEmojiTags(event)) {
      inline.set(code, url);
    }
  }

  const [global, ...authorMaps] = await Promise.all([
    loadGlobalEmojis(),
    ...pubkeys.map((pk) => fetchPubkeyEmojis(pk)),
  ]);

  const byPubkey = new Map<string, Map<string, string>>();
  pubkeys.forEach((pk, i) => byPubkey.set(pk, authorMaps[i]));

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
