import type { Event } from 'nostr-tools';
import { nip19 } from 'nostr-tools';

export interface ProfileMeta {
  name?: string;
  display_name?: string;
  nip05?: string;
  picture?: string;
  about?: string;
}

export function parseProfile(event: Event | undefined): ProfileMeta | null {
  if (!event) return null;
  try {
    return JSON.parse(event.content) as ProfileMeta;
  } catch {
    return null;
  }
}

export function displayNameFromMeta(meta: ProfileMeta | null, pubkey: string): string {
  if (!meta) return `${pubkey.slice(0, 8)}…`;
  return meta.display_name?.trim() || meta.name?.trim() || `${pubkey.slice(0, 8)}…`;
}

export function displayNameFromProfile(profile: Event | undefined, pubkey: string): string {
  return displayNameFromMeta(parseProfile(profile), pubkey);
}

export function nip05FromProfile(profile: Event | undefined): string | undefined {
  const meta = parseProfile(profile);
  return meta?.nip05?.trim() || undefined;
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
  if (meta?.display_name?.trim()) return `@${meta.display_name.trim()}`;
  if (meta?.name?.trim()) return `@${meta.name.trim()}`;
  return `@${shortNpub(pubkey)}`;
}
