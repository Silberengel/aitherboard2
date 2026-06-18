import type { Event, Filter } from 'nostr-tools';
import { SimplePool } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { getReadRelays } from './relays';
import { relayQueryQueue } from './relay-queue';
import { getActivePubkey, resolveSigningIdentity, usesExtensionIdentity } from './session-identity';
import { KIND } from '../types';

const BOARD_KINDS = new Set<number>([KIND.THREAD, KIND.COMMENT]);

let syncedForPubkey: string | null = null;

function boardKindFromTag(value: string): number | null {
  const kind = Number.parseInt(value, 10);
  if (kind === KIND.THREAD || kind === KIND.COMMENT) return kind;
  return null;
}

function applyDeletionEvent(deletion: Event): number {
  const author = deletion.pubkey;
  const eventIds = new Set<string>();
  const bulkKinds = new Set<number>();

  for (const tag of deletion.tags) {
    if (tag[0] === 'e' && tag[1]) eventIds.add(tag[1]);
    if (tag[0] === 'k' && tag[1]) {
      const kind = boardKindFromTag(tag[1]);
      if (kind != null) bulkKinds.add(kind);
    }
  }

  let removed = 0;

  if (eventIds.size === 0 && bulkKinds.size > 0) {
    for (const kind of bulkKinds) {
      removed += eventCache.deleteByAuthorKind(author, kind);
    }
    return removed;
  }

  for (const id of eventIds) {
    const target = eventCache.peek(id);
    if (target) {
      if (!BOARD_KINDS.has(target.kind)) continue;
      if (target.pubkey !== author) continue;
      if (eventCache.delete(id)) removed++;
      continue;
    }

    if (bulkKinds.size > 0) {
      if (eventCache.delete(id)) removed++;
    }
  }

  return removed;
}

async function fetchDeletionEvents(relays: string[], pubkey: string): Promise<Event[]> {
  const pool = new SimplePool();
  try {
    const filters: Filter[] = [
      { kinds: [KIND.EVENT_DELETION], authors: [pubkey], limit: 500 },
      { kinds: [KIND.EVENT_DELETION], '#k': [String(KIND.THREAD)], limit: 500 },
      { kinds: [KIND.EVENT_DELETION], '#k': [String(KIND.COMMENT)], limit: 500 },
    ];

    const batches: Event[][] = [];
    for (const filter of filters) {
      batches.push(
        await relayQueryQueue.run(() => pool.querySync(relays, filter, { maxWait: 5000 })),
      );
    }

    const byId = new Map<string, Event>();
    for (const batch of batches) {
      for (const event of batch) {
        if (event.kind !== KIND.EVENT_DELETION) continue;
        byId.set(event.id, event);
      }
    }
    return [...byId.values()];
  } finally {
    pool.close(relays);
  }
}

/** On extension login, fetch kind 5 deletions for board events and purge them from cache. */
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
  let removed = 0;
  for (const deletion of deletions) {
    removed += applyDeletionEvent(deletion);
  }

  syncedForPubkey = pubkey;
  return removed;
}

export function clearDeletionSyncState(): void {
  syncedForPubkey = null;
}
