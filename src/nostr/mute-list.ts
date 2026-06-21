import type { Event } from 'nostr-tools';
import { SimplePool } from 'nostr-tools';
import { DEFAULT_RELAYS, KIND, loadSettings } from '../types';
import { dedupeRelays } from './relays';
import { RELAY_QUERY_TIMEOUT_MS, syncRelayQuery } from './relay-stream';
import { relayQueryQueue } from './relay-queue';
import { getActivePubkey, resolveSigningIdentity, usesExtensionIdentity } from './session-identity';

export interface MuteList {
  pubkeys: Set<string>;
  eventIds: Set<string>;
  hashtags: Set<string>;
  words: Set<string>;
}

function emptyMuteList(): MuteList {
  return {
    pubkeys: new Set(),
    eventIds: new Set(),
    hashtags: new Set(),
    words: new Set(),
  };
}

let cachedMutes: { pubkey: string; list: MuteList } | null = null;

function bootstrapRelays(): string[] {
  const settings = loadSettings().relays;
  return dedupeRelays(settings.length > 0 ? settings : [...DEFAULT_RELAYS]);
}

export function parseMuteListEvent(event: Event | null): MuteList {
  if (!event) return emptyMuteList();

  const list = emptyMuteList();
  for (const tag of event.tags) {
    if (!tag[1]) continue;
    switch (tag[0]) {
      case 'p':
        list.pubkeys.add(tag[1]);
        break;
      case 'e':
        list.eventIds.add(tag[1]);
        break;
      case 't':
        list.hashtags.add(tag[1].toLowerCase());
        break;
      case 'word':
        list.words.add(tag[1].toLowerCase());
        break;
    }
  }
  return list;
}

async function fetchMuteListEvent(pubkey: string): Promise<Event | null> {
  const relays = bootstrapRelays();
  const pool = new SimplePool();
  try {
    const events = await relayQueryQueue.run(() =>
      syncRelayQuery(
        pool,
        {
          kinds: [KIND.MUTE_LIST],
          authors: [pubkey],
          limit: 3,
        },
        { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: 'mute-list' },
      ),
    );
    if (events.length === 0) return null;
    return events.reduce((a, b) => (a.created_at >= b.created_at ? a : b));
  } finally {
    pool.close(relays);
  }
}

export function clearMuteListCache(): void {
  cachedMutes = null;
}

/** Load kind 10000 mute list for the logged-in extension user (NIP-51). */
export async function ensureMuteList(): Promise<MuteList> {
  await resolveSigningIdentity();
  if (!usesExtensionIdentity()) return emptyMuteList();

  const pubkey = getActivePubkey();
  if (cachedMutes?.pubkey === pubkey) return cachedMutes.list;

  const list = parseMuteListEvent(await fetchMuteListEvent(pubkey));
  cachedMutes = { pubkey, list };
  return list;
}

export function isEventMuted(event: Event, mutes: MuteList): boolean {
  if (mutes.pubkeys.has(event.pubkey)) return true;
  if (mutes.eventIds.has(event.id)) return true;

  for (const tag of event.tags) {
    if (tag[0] === 't' && tag[1] && mutes.hashtags.has(tag[1].toLowerCase())) return true;
  }

  if (mutes.words.size > 0) {
    const content = event.content.toLowerCase();
    for (const word of mutes.words) {
      if (content.includes(word)) return true;
    }
  }

  return false;
}

export function filterMutedEvents(events: Event[], mutes: MuteList): Event[] {
  if (
    mutes.pubkeys.size === 0 &&
    mutes.eventIds.size === 0 &&
    mutes.hashtags.size === 0 &&
    mutes.words.size === 0
  ) {
    return events;
  }
  return events.filter((event) => !isEventMuted(event, mutes));
}
