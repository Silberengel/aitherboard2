import type { Event } from 'nostr-tools';
import { nip19 } from 'nostr-tools';

export interface ProfileMeta {
  name?: string;
  display_name?: string;
  nip05?: string;
  picture?: string;
  about?: string;
}

export interface ProfileMeta {
  name?: string;
  display_name?: string;
  nip05?: string;
  picture?: string;
  about?: string;
}

function metaString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function parseProfile(event: Event | undefined): ProfileMeta | null {
  if (!event) return null;
  try {
    const raw = JSON.parse(event.content) as Record<string, unknown>;
    const meta: ProfileMeta = {
      name: metaString(raw.name),
      display_name: metaString(raw.display_name),
      nip05: metaString(raw.nip05),
      picture: metaString(raw.picture),
      about: metaString(raw.about),
    };
    return meta;
  } catch {
    return null;
  }
}

export function displayNameFromMeta(meta: ProfileMeta | null, pubkey: string): string {
  if (!meta) return `${pubkey.slice(0, 8)}…`;
  return meta.display_name || meta.name || `${pubkey.slice(0, 8)}…`;
}

export function displayNameFromProfile(profile: Event | undefined, pubkey: string): string {
  return displayNameFromMeta(parseProfile(profile), pubkey);
}

export function nip05FromProfile(profile: Event | undefined): string | undefined {
  return parseProfile(profile)?.nip05;
}

export function shortNpub(pubkey: string): string {
  try {
    return `${nip19.npubEncode(pubkey).slice(0, 12)}…`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

/** Label shown for a resolved mention in post content. */
export function mentionLabelFromProfile(profile: Event | undefined, pubkey: string): string {
  const meta = parseProfile(profile);
  if (meta?.display_name) return `@${meta.display_name}`;
  if (meta?.name) return `@${meta.name}`;
  return `@${shortNpub(pubkey)}`;
}
