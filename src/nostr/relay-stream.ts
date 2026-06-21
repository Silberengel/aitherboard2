import type { Event, Filter, SimplePool } from 'nostr-tools';
import {
  logRelayRead,
  summarizeEvents,
  summarizeFilter,
} from '../log/io-log';
import { relayQueryQueue } from './relay-queue';
import { getReadRelays } from './relays';

/** Max time to wait for relay results across an entire fetch (all filters/chunks). */
export const RELAY_QUERY_TIMEOUT_MS = 10_000;

export function queryDeadline(timeoutMs = RELAY_QUERY_TIMEOUT_MS): {
  remaining: () => number;
  expired: () => boolean;
} {
  const end = Date.now() + timeoutMs;
  return {
    remaining: () => Math.max(0, end - Date.now()),
    expired: () => Date.now() >= end,
  };
}

/** Batch read from relays (querySync). Caller should wrap in relayQueryQueue when needed. */
export async function syncRelayQuery(
  pool: SimplePool,
  filter: Filter,
  opts?: {
    relays?: string[];
    timeoutMs?: number;
    label?: string;
  },
): Promise<Event[]> {
  const timeoutMs = opts?.timeoutMs ?? RELAY_QUERY_TIMEOUT_MS;
  const relays = opts?.relays ?? (await getReadRelays());
  const filterSummary = summarizeFilter(filter);
  const started = Date.now();

  logRelayRead('querySync start', {
    label: opts?.label,
    filter: filterSummary,
    relays: relays.length,
    timeoutMs,
  });

  const events = await pool.querySync(relays, filter, { maxWait: timeoutMs });

  logRelayRead('querySync done', {
    label: opts?.label,
    filter: filterSummary,
    relays: relays.length,
    result: summarizeEvents(events),
    ms: Date.now() - started,
  });

  return events;
}

export async function streamRelayQuery(
  pool: SimplePool,
  filter: Filter,
  onEvent: (event: Event) => void,
  opts?: {
    relays?: string[];
    timeoutMs?: number;
    signal?: AbortSignal;
    label?: string;
  },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? RELAY_QUERY_TIMEOUT_MS;
  if (timeoutMs <= 0) return;

  const relays = opts?.relays ?? (await getReadRelays());
  const filterSummary = summarizeFilter(filter);
  const started = Date.now();
  const byKind = new Map<number, number>();
  let eventCount = 0;

  logRelayRead('stream start', {
    label: opts?.label,
    filter: filterSummary,
    relays: relays.length,
    timeoutMs,
  });

  await relayQueryQueue.run(
    () =>
      new Promise<void>((resolve) => {
        let finished = false;
        const done = (reason: string) => {
          if (finished) return;
          finished = true;
          const kinds = [...byKind.entries()]
            .map(([k, n]) => `${k}×${n}`)
            .join(', ');
          logRelayRead('stream done', {
            label: opts?.label,
            filter: filterSummary,
            relays: relays.length,
            result: `${eventCount} event${eventCount === 1 ? '' : 's'}${kinds ? ` (${kinds})` : ''}`,
            ms: Date.now() - started,
            reason,
          });
          resolve();
        };

        const timer = setTimeout(() => {
          void closer.close('timeout');
        }, timeoutMs);

        const closer = pool.subscribeMany(relays, filter, {
          maxWait: timeoutMs,
          onevent: (event) => {
            eventCount++;
            byKind.set(event.kind, (byKind.get(event.kind) ?? 0) + 1);
            onEvent(event);
          },
          onclose: () => {
            clearTimeout(timer);
            done('closed');
          },
        });

        opts?.signal?.addEventListener(
          'abort',
          () => {
            void closer.close('abort');
            done('abort');
          },
          { once: true },
        );
      }),
  );
}
