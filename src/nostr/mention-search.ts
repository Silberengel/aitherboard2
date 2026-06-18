import { nip05, nip19, type Event } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { nostr } from './client';
import { ensureMuteList } from './mute-list';
import { KIND } from '../types';
import {
  mentionLabelFromProfile,
  nip05FromProfile,
  parseProfile,
  shortNpub,
} from './profiles';

export interface MentionCandidate {
  pubkey: string;
  npub: string;
  label: string;
  detail: string;
  score: number;
}

const MAX_RESULTS = 8;
const MAX_PROFILE_FETCH = 100;

const fetchedParticipantPubkeys = new Set<string>();
let participantFetch: Promise<void> | null = null;

function candidateFromProfile(event: Event, score: number): MentionCandidate {
  const pubkey = event.pubkey;
  let npub: string;
  try {
    npub = nip19.npubEncode(pubkey);
  } catch {
    npub = pubkey;
  }

  const nip05Id = nip05FromProfile(event);
  return {
    pubkey,
    npub,
    label: mentionLabelFromProfile(event, pubkey),
    detail: nip05Id ?? shortNpub(pubkey),
    score,
  };
}

function profileMatchesQuery(
  meta: ReturnType<typeof parseProfile>,
  q: string,
  pubkey: string,
): number {
  const pk = pubkey.toLowerCase();
  if (pk === q) return 100;
  if (q.length >= 8 && pk.startsWith(q)) return 95;

  let npub = '';
  try {
    npub = nip19.npubEncode(pubkey).toLowerCase();
  } catch {
    /* ignore */
  }
  if (npub && (npub === q || npub.startsWith(q))) return 95;

  if (!meta) return 0;

  const display = meta.display_name?.toLowerCase() ?? '';
  const name = meta.name?.toLowerCase() ?? '';
  const nip05Id = meta.nip05?.toLowerCase() ?? '';
  const nip05Local = nip05Id.split('@')[0] ?? '';

  if (display === q || name === q || nip05Id === q || nip05Local === q) return 100;
  if (display.startsWith(q) || name.startsWith(q) || nip05Local.startsWith(q)) return 80;
  if (nip05Id.includes(q)) return 60;
  if (display.includes(q) || name.includes(q)) return 40;
  return 0;
}

function dedupeProfilesByAuthor(events: Event[]): Event[] {
  const byAuthor = new Map<string, Event>();
  for (const event of events) {
    const existing = byAuthor.get(event.pubkey);
    if (!existing || event.created_at > existing.created_at) {
      byAuthor.set(event.pubkey, event);
    }
  }
  return [...byAuthor.values()];
}

function filterProfiles(events: Event[], q: string): MentionCandidate[] {
  const matches: MentionCandidate[] = [];
  for (const event of dedupeProfilesByAuthor(events)) {
    const score = profileMatchesQuery(parseProfile(event), q, event.pubkey);
    if (score > 0) matches.push(candidateFromProfile(event, score));
  }
  return matches;
}

function knownPubkeys(): string[] {
  const set = new Set<string>();
  for (const kind of [KIND.THREAD, KIND.COMMENT, KIND.METADATA]) {
    for (const event of eventCache.getByKind(kind)) {
      set.add(event.pubkey);
    }
  }
  return [...set];
}

function cachedProfilePubkeys(): Set<string> {
  return new Set(eventCache.getByKind(KIND.METADATA).map((e) => e.pubkey));
}

function missingParticipantPubkeys(): string[] {
  const cached = cachedProfilePubkeys();
  return knownPubkeys().filter((pk) => !cached.has(pk) && !fetchedParticipantPubkeys.has(pk));
}

async function ensureParticipantProfiles(): Promise<void> {
  if (participantFetch) {
    await participantFetch;
    return;
  }

  const missing = missingParticipantPubkeys().slice(0, MAX_PROFILE_FETCH);
  if (missing.length === 0) return;

  for (const pk of missing) fetchedParticipantPubkeys.add(pk);

  participantFetch = nostr.fetchProfiles(missing).then(() => undefined);
  try {
    await participantFetch;
  } finally {
    participantFetch = null;
  }
}

function decodeQueryPubkey(query: string): string | null {
  const q = query.trim();
  if (/^[0-9a-fA-F]{64}$/.test(q)) return q.toLowerCase();
  if (/^npub1/i.test(q)) {
    try {
      const decoded = nip19.decode(q);
      if (decoded.type === 'npub') return decoded.data as string;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function searchCachedProfiles(query: string): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return filterProfiles(eventCache.getByKind(KIND.METADATA), q);
}

async function searchNip05(query: string): Promise<MentionCandidate | null> {
  const trimmed = query.trim();
  if (!trimmed.includes('@') || !nip05.isNip05(trimmed)) return null;

  try {
    const result = await nip05.queryProfile(trimmed);
    if (!result?.pubkey) return null;

    const profiles = await nostr.fetchProfiles([result.pubkey]);
    const profile = profiles.get(result.pubkey);
    if (profile) return candidateFromProfile(profile, 100);

    let npub: string;
    try {
      npub = nip19.npubEncode(result.pubkey);
    } catch {
      npub = result.pubkey;
    }

    return {
      pubkey: result.pubkey,
      npub,
      label: `@${trimmed.split('@')[0]}`,
      detail: trimmed,
      score: 90,
    };
  } catch {
    return null;
  }
}

function mergeCandidates(lists: MentionCandidate[][]): MentionCandidate[] {
  const byPubkey = new Map<string, MentionCandidate>();

  for (const list of lists) {
    for (const candidate of list) {
      const existing = byPubkey.get(candidate.pubkey);
      if (!existing || candidate.score > existing.score) {
        byPubkey.set(candidate.pubkey, candidate);
      }
    }
  }

  return [...byPubkey.values()]
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, MAX_RESULTS);
}

export async function searchMentionCandidates(query: string): Promise<MentionCandidate[]> {
  await eventCache.whenReady();

  const q = query.trim();
  if (!q) return [];

  const ql = q.toLowerCase();
  const lists: MentionCandidate[][] = [searchCachedProfiles(ql)];

  const strongCacheHit = lists[0]!.some((c) => c.score >= 80);
  const nip05Promise = ql.includes('@') ? searchNip05(q) : Promise.resolve(null);

  if (!strongCacheHit) {
    const pubkey = decodeQueryPubkey(q);
    if (pubkey) {
      await nostr.fetchProfiles([pubkey]);
      lists.push(searchCachedProfiles(ql));
    } else {
      await ensureParticipantProfiles();
      lists.push(searchCachedProfiles(ql));
    }
  }

  const nip05Hit = await nip05Promise;
  if (nip05Hit) lists.push([nip05Hit]);

  const mutes = await ensureMuteList();
  return mergeCandidates(lists).filter((c) => !mutes.pubkeys.has(c.pubkey));
}
