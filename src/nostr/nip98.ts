import type { Event, EventTemplate } from 'nostr-tools';
import { KIND } from '../types';

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: EventTemplate): Promise<Event>;
    };
  }
}

export async function signHttpAuth(
  url: string,
  method: string,
  description = 'Uploading media file',
): Promise<string> {
  if (!window.nostr) {
    throw new Error('NIP-07 extension required to upload media');
  }

  const template: EventTemplate = {
    kind: KIND.HTTP_AUTH,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', url],
      ['method', method.toUpperCase()],
    ],
    content: description,
  };

  const signed = await window.nostr.signEvent(template);
  return `Nostr ${btoa(JSON.stringify(signed))}`;
}

export async function signEvent(template: EventTemplate): Promise<Event> {
  if (!window.nostr) {
    throw new Error('No Nostr extension found (NIP-07)');
  }
  return window.nostr.signEvent(template);
}
