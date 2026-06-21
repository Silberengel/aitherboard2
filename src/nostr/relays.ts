import { type Event, SimplePool } from 'nostr-tools';
import { DEFAULT_RELAYS, KIND, loadSettings } from '../types';
import { RELAY_QUERY_TIMEOUT_MS, syncRelayQuery } from './relay-stream';
import { relayQueryQueue } from './relay-queue';
import { getActivePubkey, resolveSigningIdentity, usesExtensionIdentity } from './session-identity';

export interface RelayLists {
  inbox: string[];
  outbox: string[];
}

interface UserRelayPrefs {
  pubkey: string;
  inbox: string[];
  outbox: string[];
  blocked: Set<string>;
}

let cachedPrefs: UserRelayPrefs | null = null;
let cachedReadRelays: { key: string; urls: string[] } | null = null;
let prefsInFlight: Promise<UserRelayPrefs | null> | null = null;
let prefsInFlightForPubkey: string | null = null;

export function clearUserRelayPrefs(): void {
  cachedPrefs = null;
  cachedReadRelays = null;
  prefsInFlight = null;
  prefsInFlightForPubkey = null;
}

export function normalizeRelayUrl(url: string): string {
  let u = url.trim();
  if (u.endsWith('/')) u = u.slice(0, -1);
  // Common bad inbox URLs seen in the wild
  u = u.replace(/^wss:\/\/nostr\.sovbit\.host$/i, 'wss://relay.sovbit.host');
  return u;
}

export function dedupeRelays(relays: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const relay of relays) {
    const url = normalizeRelayUrl(relay);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function filterBlockedRelays(relays: string[], blocked: Set<string>): string[] {
  if (blocked.size === 0) return relays;
  const blockedNorm = new Set([...blocked].map(normalizeRelayUrl));
  return relays.filter((r) => !blockedNorm.has(normalizeRelayUrl(r)));
}

export function parseRelayListEvent(event: Event): RelayLists {
  const inbox: string[] = [];
  const outbox: string[] = [];

  for (const tag of event.tags) {
    if (tag[0] !== 'r' || !tag[1]) continue;

    const url = normalizeRelayUrl(tag[1]);
    if (!url || url.startsWith('http://') || url.startsWith('https://')) continue;

    const markers = tag.slice(2);
    if (markers.length === 0) {
      inbox.push(url);
      outbox.push(url);
      continue;
    }

    const hasRead = markers.includes('read');
    const hasWrite = markers.includes('write');
    const read = hasRead || (!hasRead && !hasWrite);
    const write = hasWrite || (!hasRead && !hasWrite);

    if (read) inbox.push(url);
    if (write) outbox.push(url);
  }

  return { inbox: dedupeRelays(inbox), outbox: dedupeRelays(outbox) };
}

export function parseBlockedRelaysEvent(event: Event): string[] {
  return dedupeRelays(
    event.tags.filter((t) => t[0] === 'relay' && t[1]).map((t) => t[1]!),
  );
}

function bootstrapRelays(): string[] {
  const settings = loadSettings().relays;
  return dedupeRelays(settings.length > 0 ? settings : [...DEFAULT_RELAYS]);
}

function latestEvent(events: Event[]): Event | null {
  if (events.length === 0) return null;
  return events.reduce((a, b) => (a.created_at >= b.created_at ? a : b));
}

async function fetchRelayPrefsEvents(
  pubkey: string,
  relays: string[],
): Promise<{ list: Event | null; blocked: Event | null }> {
  const pool = new SimplePool();
  try {
    return await relayQueryQueue.run(async () => {
      const [listEvents, blockedEvents] = await Promise.all([
        syncRelayQuery(
          pool,
          { kinds: [KIND.RELAY_LIST], authors: [pubkey], limit: 3 },
          { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: 'relay-prefs kind-10002' },
        ),
        syncRelayQuery(
          pool,
          { kinds: [KIND.BLOCKED_RELAYS], authors: [pubkey], limit: 3 },
          { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: 'relay-prefs kind-10006' },
        ),
      ]);
      return { list: latestEvent(listEvents), blocked: latestEvent(blockedEvents) };
    });
  } finally {
    pool.close(relays);
  }
}

async function fetchKindEvents(
  pubkey: string,
  kind: number,
  relays: string[],
): Promise<Event | null> {
  const pool = new SimplePool();
  try {
    const events = await relayQueryQueue.run(() =>
      syncRelayQuery(
        pool,
        { kinds: [kind], authors: [pubkey], limit: 3 },
        { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: `relay-prefs kind-${kind}` },
      ),
    );
    return latestEvent(events);
  } finally {
    pool.close(relays);
  }
}

export async function fetchRelayLists(pubkey: string, relays = bootstrapRelays()): Promise<RelayLists> {
  const event = await fetchKindEvents(pubkey, KIND.RELAY_LIST, relays);
  if (!event) return { inbox: [], outbox: [] };
  return parseRelayListEvent(event);
}

export async function fetchBlockedRelays(pubkey: string, relays = bootstrapRelays()): Promise<string[]> {
  const event = await fetchKindEvents(pubkey, KIND.BLOCKED_RELAYS, relays);
  if (!event) return [];
  return parseBlockedRelaysEvent(event);
}

export async function ensureUserRelayPrefs(): Promise<UserRelayPrefs | null> {
  await resolveSigningIdentity();
  if (!usesExtensionIdentity()) return null;

  const pubkey = getActivePubkey();
  if (cachedPrefs?.pubkey === pubkey) return cachedPrefs;
  if (prefsInFlight && prefsInFlightForPubkey === pubkey) return prefsInFlight;

  prefsInFlightForPubkey = pubkey;
  prefsInFlight = (async () => {
    const relays = bootstrapRelays();
    const { list, blocked } = await fetchRelayPrefsEvents(pubkey, relays);

    if (getActivePubkey() !== pubkey) return null;

    cachedPrefs = {
      pubkey,
      inbox: list ? parseRelayListEvent(list).inbox : [],
      outbox: list ? parseRelayListEvent(list).outbox : [],
      blocked: new Set(
        (blocked ? parseBlockedRelaysEvent(blocked) : []).map(normalizeRelayUrl),
      ),
    };
    return cachedPrefs;
  })().finally(() => {
    prefsInFlight = null;
    prefsInFlightForPubkey = null;
  });

  return prefsInFlight;
}

export async function getReadRelays(): Promise<string[]> {
  const prefs = await ensureUserRelayPrefs();
  const cacheKey = prefs
    ? `${prefs.pubkey}:${prefs.inbox.join(',')}:${[...prefs.blocked].sort().join(',')}`
    : `anon:${bootstrapRelays().join(',')}`;

  if (cachedReadRelays?.key === cacheKey) return cachedReadRelays.urls;

  const base = bootstrapRelays();
  let relays = base;
  if (prefs?.inbox.length) relays = [...relays, ...prefs.inbox];

  relays = dedupeRelays(relays);
  if (prefs) relays = filterBlockedRelays(relays, prefs.blocked);

  cachedReadRelays = { key: cacheKey, urls: relays };
  return relays;
}

export async function getWriteRelays(extraInboxes: string[] = []): Promise<string[]> {
  const base = bootstrapRelays();
  const prefs = await ensureUserRelayPrefs();

  let relays = base;
  if (prefs?.outbox.length) relays = [...relays, ...prefs.outbox];
  if (extraInboxes.length) relays = [...relays, ...extraInboxes];

  relays = dedupeRelays(relays);
  if (prefs) relays = filterBlockedRelays(relays, prefs.blocked);
  return relays;
}

export async function fetchRecipientInbox(pubkey: string): Promise<string[]> {
  const { inbox } = await fetchRelayLists(pubkey, bootstrapRelays());
  return inbox;
}
