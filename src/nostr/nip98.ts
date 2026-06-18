import type { Event, EventTemplate } from 'nostr-tools';
import { finalizeEvent } from 'nostr-tools';
import { getOrCreateSessionIdentity, usesExtensionIdentity } from './session-identity';
import { KIND } from '../types';

export async function signHttpAuth(
  url: string,
  method: string,
  description = 'Uploading media file',
): Promise<string> {
  const template: EventTemplate = {
    kind: KIND.HTTP_AUTH,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['u', url],
      ['method', method.toUpperCase()],
    ],
    content: description,
  };

  const signed = await signEvent(template);
  return `Nostr ${btoa(JSON.stringify(signed))}`;
}

export async function signEvent(template: EventTemplate): Promise<Event> {
  if (usesExtensionIdentity() && window.nostr?.signEvent) {
    return window.nostr.signEvent(template);
  }

  const { secretKey } = getOrCreateSessionIdentity();
  return finalizeEvent(template, secretKey);
}
