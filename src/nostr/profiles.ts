import type { Event } from 'nostr-tools';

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
