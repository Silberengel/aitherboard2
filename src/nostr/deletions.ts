import type { Event } from 'nostr-tools';
import { SimplePool } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { readLocalStorage, writeLocalStorage } from '../cache/local-store';
import { tombstoneEvents } from '../cache/tombstone-cache';
import { getReadRelays } from './relays';
import { RELAY_QUERY_TIMEOUT_MS, syncRelayQuery } from './relay-stream';
import { relayQueryQueue } from './relay-queue';
import { getActivePubkey, resolveSigningIdentity, usesExtensionIdentity } from './session-identity';
import { KIND } from '../types';

const BOARD_KINDS = new Set<number>([KIND.THREAD, KIND.COMMENT]);
const BOARD_KIND_TAGS = [String(KIND.THREAD), String(KIND.COMMENT)];
const DELETION_SYNC_KEY = 'aitherboard2_deletion_sync';

let syncedForPubkey: string | null = null;

function boardKindFromTag(value: string): number | null {
  const kind = Number.parseInt(value, 10);
  if (kind === KIND.THREAD || kind === KIND.COMMENT) return kind;
  return null;
}

function deletionBoardKinds(deletion: Event): Set<number> {
  const kinds = new Set<number>();
  for (const tag of deletion.tags) {
    if (tag[0] === 'k' && tag[1]) {
      const kind = boardKindFromTag(tag[1]);
      if (kind != null) kinds.add(kind);
    }
  }
  return kinds;
}

/** True when a kind-5 deletion targets board content (kind 11/1111). */
function isBoardRelatedDeletion(deletion: Event): boolean {
  if (deletionBoardKinds(deletion).size > 0) return true;
  for (const tag of deletion.tags) {
    if (tag[0] !== 'e' || !tag[1]) continue;
    const target = eventCache.peek(tag[1]);
    if (target && BOARD_KINDS.has(target.kind) && target.pubkey === deletion.pubkey) {
      return true;
    }
  }
  return false;
}

function loadDeletionSyncSince(pubkey: string): number | undefined {
  const raw = readLocalStorage(DELETION_SYNC_KEY);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, number>;
    const since = parsed[pubkey];
    return typeof since === 'number' && since > 0 ? since : undefined;
  } catch {
    return undefined;
  }
}

function saveDeletionSyncSince(pubkey: string): void {
  let parsed: Record<string, number> = {};
  const raw = readLocalStorage(DELETION_SYNC_KEY);
  if (raw) {
    try {
      const existing = JSON.parse(raw) as Record<string, number>;
      if (existing && typeof existing === 'object') parsed = existing;
    } catch {
      // ignore
    }
  }
  parsed[pubkey] = Math.floor(Date.now() / 1000);
  writeLocalStorage(DELETION_SYNC_KEY, JSON.stringify(parsed));
}

/** Collect event ids to tombstone from a kind-5 deletion (does not persist). */
function collectTombstoneIds(deletion: Event): Set<string> {
  const author = deletion.pubkey;
  const eventIds = new Set<string>();
  const bulkKinds = deletionBoardKinds(deletion);

  for (const tag of deletion.tags) {
    if (tag[0] === 'e' && tag[1]) eventIds.add(tag[1]);
  }

  const toTombstone = new Set<string>();

  if (eventIds.size === 0 && bulkKinds.size > 0) {
    for (const kind of bulkKinds) {
      for (const id of eventCache.idsByAuthorKind(author, kind)) toTombstone.add(id);
    }
  } else {
    for (const id of eventIds) {
      const target = eventCache.peek(id);
      if (target) {
        if (!BOARD_KINDS.has(target.kind)) continue;
        if (target.pubkey !== author) continue;
        toTombstone.add(id);
        continue;
      }
      if (bulkKinds.size > 0) toTombstone.add(id);
    }
  }

  return toTombstone;
}

async function fetchDeletionEvents(relays: string[], pubkey: string): Promise<Event[]> {
  const pool = new SimplePool();
  const since = loadDeletionSyncSince(pubkey);
  const sinceFilter = since != null ? { since } : {};

  try {
    return await relayQueryQueue.run(async () => {
      const [bulkTagged, byAuthor] = await Promise.all([
        syncRelayQuery(
          pool,
          {
            kinds: [KIND.EVENT_DELETION],
            authors: [pubkey],
            '#k': BOARD_KIND_TAGS,
            limit: 500,
            ...sinceFilter,
          },
          { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: 'deletions board-kinds' },
        ),
        syncRelayQuery(
          pool,
          {
            kinds: [KIND.EVENT_DELETION],
            authors: [pubkey],
            limit: 500,
            ...sinceFilter,
          },
          { relays, timeoutMs: RELAY_QUERY_TIMEOUT_MS, label: 'deletions by-author' },
        ),
      ]);

      const byId = new Map<string, Event>();
      for (const event of bulkTagged) {
        if (event.kind === KIND.EVENT_DELETION) byId.set(event.id, event);
      }
      for (const event of byAuthor) {
        if (event.kind !== KIND.EVENT_DELETION) continue;
        if (!isBoardRelatedDeletion(event)) continue;
        byId.set(event.id, event);
      }
      return [...byId.values()];
    });
  } finally {
    pool.close(relays);
  }
}

/** On extension login, fetch kind-5 deletions, tombstone targets, discard deletion events. */
export async function syncBoardDeletionsOnLogin(): Promise<number> {
  await resolveSigningIdentity();
  if (!usesExtensionIdentity()) {
    syncedForPubkey = null;
    return 0;
  }

  const pubkey = getActivePubkey();
  if (syncedForPubkey === pubkey) return 0;

  const relays = await getReadRelays();
  if (relays.length === 0) return 0;

  const deletions = await fetchDeletionEvents(relays, pubkey);
  const toTombstone = new Set<string>();
  for (const deletion of deletions) {
    for (const id of collectTombstoneIds(deletion)) toTombstone.add(id);
  }

  const removed = tombstoneEvents(toTombstone);
  saveDeletionSyncSince(pubkey);
  syncedForPubkey = pubkey;
  return removed;
}

export function clearDeletionSyncState(): void {
  syncedForPubkey = null;
}
