import type { Event, EventTemplate } from 'nostr-tools';
import { KIND, loadSettings } from '../types';

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: EventTemplate): Promise<Event>;
    };
  }
}

async function sign(template: EventTemplate): Promise<Event> {
  if (!window.nostr) {
    throw new Error('No Nostr extension found (NIP-07)');
  }
  return window.nostr.signEvent(template);
}

async function publishEvent(event: Event): Promise<void> {
  const relays = loadSettings().relays;
  const { SimplePool } = await import('nostr-tools');
  const pool = new SimplePool();
  try {
    await Promise.any(pool.publish(relays, event));
  } finally {
    pool.close(relays);
  }
}

export async function publishThread(opts: {
  board: string;
  title: string;
  content: string;
}): Promise<void> {
  const template: EventTemplate = {
    kind: KIND.THREAD,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['title', opts.title],
      ['t', opts.board],
      ['client', 'aitherboard2'],
    ],
    content: opts.content,
  };
  const signed = await sign(template);
  await publishEvent(signed);
}

export async function publishComment(opts: {
  thread: { id: string; pubkey: string; kind: number };
  content: string;
}): Promise<void> {
  const relays = loadSettings().relays;
  const relayHint = relays[0] ?? '';

  const template: EventTemplate = {
    kind: KIND.COMMENT,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['K', String(opts.thread.kind)],
      ['E', opts.thread.id, relayHint, opts.thread.pubkey],
      ['P', opts.thread.pubkey, relayHint],
      ['client', 'aitherboard2'],
    ],
    content: opts.content,
  };
  const signed = await sign(template);
  await publishEvent(signed);
}
