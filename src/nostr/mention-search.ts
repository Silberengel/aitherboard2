import { nip05, nip19, SimplePool, type Event } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { KIND } from '../types';
import {
  mentionLabelFromProfile,
  nip05FromProfile,
  parseProfile,
  shortNpub,
} from './profiles';
import { getReadRelays } from './relays';

export interface MentionCandidate {
  pubkey: string;
  npub: string;
  label: string;
  detail: string;
  score: number;
}

const MAX_RESULTS = 8;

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

function profileMatchesQuery(meta: ReturnType<typeof parseProfile>, q: string): number {
  if (!meta) return 0;

  const display = meta.display_name?.trim().toLowerCase() ?? '';
  const name = meta.name?.trim().toLowerCase() ?? '';
  const nip05Id = meta.nip05?.trim().toLowerCase() ?? '';
  const nip05Local = nip05Id.split('@')[0] ?? '';

  if (display === q || name === q || nip05Id === q || nip05Local === q) return 100;
  if (display.startsWith(q) || name.startsWith(q) || nip05Local.startsWith(q)) return 80;
  if (nip05Id.includes(q)) return 60;
  if (display.includes(q) || name.includes(q)) return 40;
  return 0;
}

function searchCachedProfiles(query: string): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const matches: MentionCandidate[] = [];
  for (const profile of eventCache.getByKind(KIND.METADATA)) {
    const meta = parseProfile(profile);
    const score = profileMatchesQuery(meta, q);
    if (score > 0) matches.push(candidateFromProfile(profile, score));
  }

  return matches;
}

async function searchRelays(query: string): Promise<MentionCandidate[]> {
  const q = query.trim();
  if (q.length < 2) return [];

  const relays = await getReadRelays();
  if (relays.length === 0) return [];

  const pool = new SimplePool();
  try {
    const events = await pool.querySync(relays, { kinds: [KIND.METADATA], search: q, limit: 20 });
    return events.map((event) => candidateFromProfile(event, 20));
  } catch {
    return [];
  } finally {
    pool.close(relays);
  }
}

async function searchNip05(query: string): Promise<MentionCandidate | null> {
  const trimmed = query.trim();
  if (!trimmed.includes('@') || !nip05.isNip05(trimmed)) return null;

  try {
    const result = await nip05.queryProfile(trimmed);
    if (!result?.pubkey) return null;

    const pubkey = result.pubkey;
    let npub: string;
    try {
      npub = nip19.npubEncode(pubkey);
    } catch {
      npub = pubkey;
    }

    return {
      pubkey,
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

  const [cached, relay, nip05Hit] = await Promise.all([
    Promise.resolve(searchCachedProfiles(q)),
    searchRelays(q),
    searchNip05(q),
  ]);

  const lists: MentionCandidate[][] = [cached, relay];
  if (nip05Hit) lists.push([nip05Hit]);

  return mergeCandidates(lists);
}
