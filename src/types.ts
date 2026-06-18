import type { Event } from 'nostr-tools';

export const KIND = {
  THREAD: 11,
  COMMENT: 1111,
  REACTION: 7,
  METADATA: 0,
  EVENT_DELETION: 5,
  EMOJI_SET: 10030,
  EMOJI_PACK: 30030,
  HTTP_AUTH: 27235,
  RELAY_LIST: 10002,
  BLOCKED_RELAYS: 10006,
  MUTE_LIST: 10000,
} as const;

export type SortMode = 'bump' | 'new' | 'top';

export type ReplySortMode = 'old' | 'top';

export interface BoardInfo {
  tag: string;
  threadCount: number;
}

export interface ThreadStats {
  replyCount: number;
  lastBump: number;
}

export interface CachedEventRecord {
  id: string;
  event: Event;
  cachedAt: number;
  lastAccessed: number;
}

export interface AppSettings {
  relays: string[];
  mediaUploadServer?: string;
}

export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://nostr.mom',
  'wss://nostr.wine',
  'wss://nostr21.com',
  'wss://nostr.land',
  'wss://thecitadel.nostr1.com',
  'wss://relay.sovbit.host'
];

export const DEFAULT_MEDIA_UPLOAD_SERVER = 'https://nostr.build';

export const CACHE_MAX_EVENTS = 3000;
export const CACHE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000; // ~6 months

export const CLIENT_TAG = 'aitherboard';
const CLIENT_TAG_PREF_KEY = 'aitherboard2_include_client_tag';

export function loadClientTagPreference(): boolean {
  try {
    const raw = localStorage.getItem(CLIENT_TAG_PREF_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function saveClientTagPreference(include: boolean): void {
  localStorage.setItem(CLIENT_TAG_PREF_KEY, String(include));
}

export function tagValues(event: Event, name: string): string[] {
  return event.tags.filter((t) => t[0] === name && t[1]).map((t) => t[1]);
}

export function threadTitle(event: Event): string {
  const title = tagValues(event, 'title')[0] ?? tagValues(event, 'subject')[0];
  if (title) return title;
  const preview = event.content.trim().replace(/\s+/g, ' ').slice(0, 80);
  return preview || '(no title)';
}

export function boardTag(event: Event): string {
  return tagValues(event, 't')[0] ?? 'b';
}

export function truncate(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

export function formatTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem('aitherboard2_settings');
    if (!raw) {
      return { relays: [...DEFAULT_RELAYS], mediaUploadServer: DEFAULT_MEDIA_UPLOAD_SERVER };
    }
    const parsed = JSON.parse(raw) as AppSettings;
    if (!Array.isArray(parsed.relays) || parsed.relays.length === 0) {
      return {
        relays: [...DEFAULT_RELAYS],
        mediaUploadServer: parsed.mediaUploadServer ?? DEFAULT_MEDIA_UPLOAD_SERVER,
      };
    }
    return {
      ...parsed,
      mediaUploadServer: parsed.mediaUploadServer ?? DEFAULT_MEDIA_UPLOAD_SERVER,
    };
  } catch {
    return { relays: [...DEFAULT_RELAYS], mediaUploadServer: DEFAULT_MEDIA_UPLOAD_SERVER };
  }
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem('aitherboard2_settings', JSON.stringify(settings));
}
