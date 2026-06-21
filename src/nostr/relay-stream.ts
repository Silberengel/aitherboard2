import type { Event, Filter, SimplePool } from 'nostr-tools';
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

export async function streamRelayQuery(
  pool: SimplePool,
  filter: Filter,
  onEvent: (event: Event) => void,
  opts?: {
    relays?: string[];
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? RELAY_QUERY_TIMEOUT_MS;
  if (timeoutMs <= 0) return;

  const relays = opts?.relays ?? (await getReadRelays());

  await relayQueryQueue.run(
    () =>
      new Promise<void>((resolve) => {
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve();
        };

        const timer = setTimeout(() => {
          void closer.close('timeout');
        }, timeoutMs);

        const closer = pool.subscribeMany(relays, filter, {
          maxWait: timeoutMs,
          onevent: onEvent,
          onclose: () => {
            clearTimeout(timer);
            done();
          },
        });

        opts?.signal?.addEventListener(
          'abort',
          () => {
            void closer.close('abort');
          },
          { once: true },
        );
      }),
  );
}
