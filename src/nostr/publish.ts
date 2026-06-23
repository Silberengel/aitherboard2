import { type Event, type EventTemplate, SimplePool } from 'nostr-tools';
import { kindLabel, logRelayWrite } from '../log/io-log';
import { mentionTags, extractMentionPubkeys } from './mentions';
import { signEvent } from './nip98';
import { fetchRecipientInbox, getWriteRelays } from './relays';
import { eventCache } from '../cache/event-cache';
import { tombstoneEvents } from '../cache/tombstone-cache';
import type { VoteContent } from './votes';
import { CLIENT_TAG, KIND, normalizeBoardTag } from '../types';

async function publishEvent(event: Event, extraInboxes: string[] = []): Promise<void> {
  const relays = await getWriteRelays(extraInboxes);
  if (relays.length === 0) {
    throw new Error('No relays available for publishing');
  }

  const pool = new SimplePool();
  try {
    logRelayWrite('publish', {
      id: event.id.slice(0, 8),
      kind: kindLabel(event.kind),
      relays: relays.length,
    });
    await Promise.any(pool.publish(relays, event));
  } finally {
    pool.close(relays);
  }
}

function clientTags(includeClientTag: boolean): string[][] {
  return includeClientTag ? [['client', CLIENT_TAG]] : [];
}

async function contentMentionTags(content: string): Promise<string[][]> {
  const relayHint = (await getWriteRelays())[0] ?? '';
  const pubkeys = await extractMentionPubkeys(content);
  return mentionTags(pubkeys, relayHint);
}

async function buildThreadTemplate(opts: {
  board: string;
  title: string;
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  return {
    kind: KIND.THREAD,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['title', opts.title],
      ['t', normalizeBoardTag(opts.board)],
      ...(await contentMentionTags(opts.content)),
      ...clientTags(opts.includeClientTag ?? false),
    ],
    content: opts.content,
  };
}

async function buildCommentTemplate(opts: {
  thread: { id: string; pubkey: string; kind: number };
  parent?: { id: string; pubkey: string; kind: number };
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  const relays = await getWriteRelays();
  const relayHint = relays[0] ?? '';

  const tags: string[][] = [
    ['K', String(opts.thread.kind)],
    ['E', opts.thread.id, relayHint, opts.thread.pubkey],
    ['P', opts.thread.pubkey, relayHint],
  ];

  if (opts.parent && opts.parent.id !== opts.thread.id) {
    tags.push(['e', opts.parent.id, relayHint, opts.parent.pubkey]);
    tags.push(['k', String(opts.parent.kind)]);
    tags.push(['p', opts.parent.pubkey, relayHint]);
  }

  tags.push(...(await contentMentionTags(opts.content)));
  tags.push(...clientTags(opts.includeClientTag ?? false));

  return {
    kind: KIND.COMMENT,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: opts.content,
  };
}

export async function buildThreadDraft(opts: {
  board: string;
  title: string;
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  return buildThreadTemplate(opts);
}

export async function buildCommentDraft(opts: {
  thread: { id: string; pubkey: string; kind: number };
  parent?: { id: string; pubkey: string; kind: number };
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  return buildCommentTemplate(opts);
}

async function buildNoteTemplate(opts: {
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  return {
    kind: KIND.NOTE,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ...(await contentMentionTags(opts.content)),
      ...clientTags(opts.includeClientTag ?? false),
    ],
    content: opts.content,
  };
}

export async function buildNoteDraft(opts: {
  content: string;
  includeClientTag?: boolean;
}): Promise<EventTemplate> {
  return buildNoteTemplate(opts);
}

export async function publishThread(opts: {
  board: string;
  title: string;
  content: string;
  includeClientTag?: boolean;
}): Promise<Event> {
  const template = await buildThreadTemplate(opts);
  const signed = await signEvent(template);
  await publishEvent(signed);
  return signed;
}

export async function publishComment(opts: {
  thread: { id: string; pubkey: string; kind: number };
  parent?: { id: string; pubkey: string; kind: number };
  content: string;
  includeClientTag?: boolean;
}): Promise<Event> {
  const extraInboxes: string[] = [];
  const threadInbox = await fetchRecipientInbox(opts.thread.pubkey);
  extraInboxes.push(...threadInbox);

  if (opts.parent && opts.parent.pubkey !== opts.thread.pubkey) {
    extraInboxes.push(...(await fetchRecipientInbox(opts.parent.pubkey)));
  }

  const template = await buildCommentTemplate(opts);
  const signed = await signEvent(template);
  await publishEvent(signed, extraInboxes);
  return signed;
}

export async function publishNote(opts: {
  content: string;
  includeClientTag?: boolean;
}): Promise<Event> {
  const template = await buildNoteTemplate(opts);
  const signed = await signEvent(template);
  await publishEvent(signed);
  eventCache.put(signed);
  return signed;
}

export async function publishVote(target: Event, vote: VoteContent): Promise<Event> {
  const relays = await getWriteRelays();
  const relayHint = relays[0] ?? '';

  const template: EventTemplate = {
    kind: KIND.REACTION,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['e', target.id, relayHint, target.pubkey]],
    content: vote,
  };

  const signed = await signEvent(template);
  await publishEvent(signed);
  eventCache.put(signed);
  return signed;
}

export async function publishEventDeletion(deletedEventId: string): Promise<Event> {
  const template: EventTemplate = {
    kind: KIND.EVENT_DELETION,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['e', deletedEventId]],
    content: '',
  };

  const signed = await signEvent(template);
  await publishEvent(signed);
  tombstoneEvents([deletedEventId]);
  return signed;
}
