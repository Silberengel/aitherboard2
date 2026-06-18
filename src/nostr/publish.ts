import type { Event, EventTemplate } from 'nostr-tools';
import { mentionTags, extractMentionPubkeys } from './mentions';
import { signEvent } from './nip98';
import { CLIENT_TAG, KIND, loadSettings } from '../types';

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: EventTemplate): Promise<Event>;
    };
  }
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

function clientTags(includeClientTag: boolean): string[][] {
  return includeClientTag ? [['client', CLIENT_TAG]] : [];
}

function contentMentionTags(content: string): Promise<string[][]> {
  const relayHint = loadSettings().relays[0] ?? '';
  return extractMentionPubkeys(content).then((pubkeys) => mentionTags(pubkeys, relayHint));
}

export async function publishThread(opts: {
  board: string;
  title: string;
  content: string;
  includeClientTag?: boolean;
}): Promise<Event> {
  const template: EventTemplate = {
    kind: KIND.THREAD,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['title', opts.title],
      ['t', opts.board],
      ...(await contentMentionTags(opts.content)),
      ...clientTags(opts.includeClientTag ?? false),
    ],
    content: opts.content,
  };
  const signed = await signEvent(template);
  await publishEvent(signed);
  return signed;
}

export async function publishComment(opts: {
  thread: { id: string; pubkey: string; kind: number };
  content: string;
  includeClientTag?: boolean;
}): Promise<Event> {
  const relays = loadSettings().relays;
  const relayHint = relays[0] ?? '';

  const template: EventTemplate = {
    kind: KIND.COMMENT,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['K', String(opts.thread.kind)],
      ['E', opts.thread.id, relayHint, opts.thread.pubkey],
      ['P', opts.thread.pubkey, relayHint],
      ...(await contentMentionTags(opts.content)),
      ...clientTags(opts.includeClientTag ?? false),
    ],
    content: opts.content,
  };
  const signed = await signEvent(template);
  await publishEvent(signed);
  return signed;
}
