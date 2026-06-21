import { nip19, nip05 } from 'nostr-tools';
import type { Event } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { KIND } from '../types';
import { mentionLabelFromProfile, nip05FromProfile } from './profiles';
import { jumbleUserUrl } from './jumble-links';
import { nostr } from './client';

const BECH32_ID = '(npub1[a-z0-9]+|nprofile1[a-z0-9]+)';

const BECH32_PATTERNS = [
  new RegExp(`@${BECH32_ID}`, 'gi'),
  new RegExp(`nostr:${BECH32_ID}`, 'gi'),
  new RegExp(`(?<![a-z0-9])${BECH32_ID}(?![a-z0-9])`, 'gi'),
];

const HANDLE_PATTERN = /@([a-zA-Z0-9_.+-]+(?:@[a-zA-Z0-9.-]+\.[a-zA-Z0-9.-]+)?)/g;

const nip05Cache = new Map<string, string>();
const displayNameCache = new Map<string, string>();

export function decodeMentionId(bech32: string): string | null {
  try {
    const decoded = nip19.decode(bech32);
    if (decoded.type === 'npub') return decoded.data as string;
    if (decoded.type === 'nprofile') return decoded.data.pubkey;
  } catch {
    return null;
  }
  return null;
}

type MentionToken = {
  text: string;
  start: number;
  end: number;
  kind: 'bech32' | 'handle';
  value: string;
};

function overlaps(a: MentionToken, b: MentionToken): boolean {
  return a.start < b.end && a.end > b.start;
}

export function findMentionTokens(content: string): MentionToken[] {
  const tokens: MentionToken[] = [];

  for (const pattern of BECH32_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      const bech32 = match[1] ?? match[0];
      tokens.push({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length,
        kind: 'bech32',
        value: bech32,
      });
    }
  }

  HANDLE_PATTERN.lastIndex = 0;
  let handleMatch: RegExpExecArray | null;
  while ((handleMatch = HANDLE_PATTERN.exec(content)) !== null) {
    const handle = handleMatch[1];
    if (!handle || handle.startsWith('npub') || handle.startsWith('nprofile')) continue;
    const token: MentionToken = {
      text: handleMatch[0],
      start: handleMatch.index,
      end: handleMatch.index + handleMatch[0].length,
      kind: 'handle',
      value: handle,
    };
    if (!tokens.some((t) => overlaps(t, token))) {
      tokens.push(token);
    }
  }

  tokens.sort((a, b) => a.start - b.start);

  const deduped: MentionToken[] = [];
  for (const token of tokens) {
    if (!deduped.some((d) => overlaps(d, token))) deduped.push(token);
  }
  return deduped;
}

async function resolveHandle(handle: string, cacheOnly = false): Promise<string | null> {
  const cacheKey = handle.toLowerCase();
  if (nip05Cache.has(cacheKey)) return nip05Cache.get(cacheKey)!;

  const normalized = handle.includes('@') ? handle : null;

  if (normalized && nip05.isNip05(normalized) && !cacheOnly) {
    const result = await nip05.queryProfile(normalized);
    if (result?.pubkey) {
      nip05Cache.set(cacheKey, result.pubkey);
      return result.pubkey;
    }
  }

  const fromCache = searchCachedProfiles(handle);
  if (fromCache) {
    nip05Cache.set(cacheKey, fromCache);
    return fromCache;
  }

  return null;
}

function searchCachedProfiles(handle: string): string | null {
  const needle = handle.toLowerCase();
  const profiles = eventCache.getByKind(KIND.METADATA);

  for (const profile of profiles) {
    const meta = parseProfileContent(profile);
    if (!meta) continue;

    const nip05 = typeof meta.nip05 === 'string' ? meta.nip05.toLowerCase() : '';
    if (nip05) {
      const local = nip05.split('@')[0];
      if (local === needle || nip05 === needle) return profile.pubkey;
    }

    const display = (meta.display_name || meta.name || '').toLowerCase();
    if (display === needle) return profile.pubkey;
  }

  return null;
}

function parseProfileContent(event: Event): { name?: string; display_name?: string; nip05?: string } | null {
  try {
    return JSON.parse(event.content) as { name?: string; display_name?: string; nip05?: string };
  } catch {
    return null;
  }
}

async function resolveToken(token: MentionToken, cacheOnly = false): Promise<string | null> {
  if (token.kind === 'bech32') return decodeMentionId(token.value);
  return resolveHandle(token.value, cacheOnly);
}

export interface MentionMatch {
  text: string;
  start: number;
  end: number;
  pubkey: string;
  npub: string;
  hrefBech32: string;
  label: string;
}

function mentionHrefBech32(token: MentionToken, npub: string): string {
  if (token.kind !== 'bech32') return npub;
  const raw = token.text.replace(/^nostr:/i, '');
  if (/^(npub1|nprofile1)/i.test(raw)) return raw;
  if (/^(npub1|nprofile1)/i.test(token.value)) return token.value;
  return npub;
}

async function labelForMention(
  token: MentionToken,
  pubkey: string,
  profiles: Map<string, Event>,
): Promise<string> {
  if (displayNameCache.has(pubkey)) {
    return displayNameCache.get(pubkey)!;
  }

  const profile = profiles.get(pubkey);
  const label = mentionLabelFromProfile(profile, pubkey);
  displayNameCache.set(pubkey, label);

  if (token.kind === 'handle') {
    const nip05Id = nip05FromProfile(profile);
    if (nip05Id) return `@${nip05Id.split('@')[0]}`;
    return token.text.startsWith('@') ? token.text : `@${token.value}`;
  }

  return label;
}

export async function resolveMentions(content: string, cacheOnly = false): Promise<MentionMatch[]> {
  const tokens = findMentionTokens(content);
  if (tokens.length === 0) return [];

  const pubkeys = await Promise.all(tokens.map((t) => resolveToken(t, cacheOnly)));
  const resolvedPubkeys = [...new Set(pubkeys.filter((pk): pk is string => !!pk))];
  const profiles = resolvedPubkeys.length > 0 ? await nostr.fetchProfiles(resolvedPubkeys) : new Map();

  const matches: MentionMatch[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const pubkey = pubkeys[i];
    if (!pubkey) continue;

    let npub: string;
    try {
      npub = nip19.npubEncode(pubkey);
    } catch {
      continue;
    }

    const label = await labelForMention(token, pubkey, profiles);
    matches.push({
      text: token.text,
      start: token.start,
      end: token.end,
      pubkey,
      npub,
      hrefBech32: mentionHrefBech32(token, npub),
      label,
    });
  }

  return matches;
}

export async function extractMentionPubkeys(content: string): Promise<string[]> {
  const mentions = await resolveMentions(content);
  return [...new Set(mentions.map((m) => m.pubkey))];
}

export function mentionTags(pubkeys: string[], relayHint = ''): string[][] {
  return pubkeys.map((pubkey) => (relayHint ? ['p', pubkey, relayHint] : ['p', pubkey]));
}

export function renderMentionHtml(match: MentionMatch): string {
  const href = jumbleUserUrl(match.hrefBech32);
  return `<a class="mention" href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer" title="${escapeAttr(match.npub)}">${escapeAttr(match.label)}</a>`;
}

function escapeAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
