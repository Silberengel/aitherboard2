import type { Event } from 'nostr-tools';
import * as nodeEmoji from 'node-emoji';
import { resolveMentions, renderMentionHtml } from '../nostr/mentions';
import { jumbleUrl } from '../nostr/jumble-links';
import { escapeHtml } from '../types';
import type { EmojiResolver } from '../nostr/emoji';

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;
const NOSTR_URI_RE = /nostr:(?:nevent1|naddr1|npub1|nprofile1)[a-z0-9]+|(?<![a-z0-9])(?:npub1|nprofile1)[a-z0-9]+(?![a-z0-9])/gi;
const MD_IMAGE_RE = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;

const IMAGE_EXT = /\.(gif|jpe?g|png|webp|avif|bmp)(\?|$)/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|avi|mkv)(\?|$)/i;
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|opus|oga|weba)(\?|$)/i;
const IMAGE_HOST =
  /(?:^|\.)((?:tenor|imgur|nostr\.build|image\.nostr\.build|media\.nostr\.build|i\.redd\.it|pbs\.twimg)\.com)/i;

type MediaKind = 'image' | 'video' | 'audio';

function safeUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

function detectMediaKind(url: string): MediaKind | null {
  try {
    const u = new URL(url);
    const path = u.pathname + u.search;
    const host = u.hostname.toLowerCase();

    if (VIDEO_EXT.test(path)) return 'video';
    if (AUDIO_EXT.test(path)) return 'audio';
    if (/\.ogg(\?|$)/i.test(path)) return 'audio';
    if (IMAGE_EXT.test(path)) return 'image';

    if (host.includes('tenor.com') || host.includes('imgur.com')) return 'image';
    if (host.startsWith('video.') || host.includes('video.nostr')) return 'video';
    if (host.startsWith('audio.') || host.includes('audio.nostr')) return 'audio';
    if (host.endsWith('nostr.build') || host.endsWith('blossom.cloud')) return 'image';
    if (IMAGE_HOST.test(host)) return 'image';

    return null;
  } catch {
    return null;
  }
}

function mediaThumb(kind: MediaKind, url: string, inner: string): string {
  return `<button type="button" class="media-thumb" data-media-kind="${kind}" data-media-src="${escapeHtml(url)}" aria-label="Open ${kind}">${inner}</button>`;
}

function renderImage(url: string, alt = ''): string {
  const img = `<img class="media-inline media-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt || 'image')}" loading="lazy" />`;
  return mediaThumb('image', url, img);
}

function renderVideo(url: string): string {
  const video = `<video class="media-inline media-video" src="${escapeHtml(url)}" preload="metadata" muted playsinline></video>`;
  return mediaThumb('video', url, video);
}

function renderAudio(url: string): string {
  const label = `<span class="media-inline media-audio-label">▶ Audio</span>`;
  return mediaThumb('audio', url, label);
}

function renderMedia(url: string, alt = ''): string {
  const safe = safeUrl(url);
  if (!safe) return escapeHtml(url);

  const kind = detectMediaKind(safe);
  switch (kind) {
    case 'image':
      return renderImage(safe, alt);
    case 'video':
      return renderVideo(safe);
    case 'audio':
      return renderAudio(safe);
    default:
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
  }
}

function renderLink(url: string): string {
  return renderMedia(url);
}

function shortenText(text: string, max = 25): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function renderNostrUri(uri: string): string {
  const bech32 = uri.replace(/^nostr:/i, '');
  const href = jumbleUrl(bech32);
  const label = shortenText(/^nostr:/i.test(uri) ? uri : `nostr:${bech32}`, 25);
  return `<a class="nostr-uri" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(bech32)}">${escapeHtml(label)}</a>`;
}

function renderShortcode(code: string, authorPubkey: string, emoji: EmojiResolver): string {
  const customUrl = emoji.resolve(code, authorPubkey);
  if (customUrl) {
    const safe = safeUrl(customUrl);
    if (safe) {
      return `<img class="custom-emoji" src="${escapeHtml(safe)}" alt=":${escapeHtml(code)}:" title=":${escapeHtml(code)}:" />`;
    }
  }

  const token = `:${code}:`;
  if (nodeEmoji.has(token)) {
    const char = nodeEmoji.get(token);
    return `<span class="emoji" title="${escapeHtml(token)}">${char}</span>`;
  }

  return escapeHtml(token);
}

function renderSegmentTokens(text: string, authorPubkey: string, emoji: EmojiResolver): string {
  if (!text) return '';

  let html = '';
  let last = 0;
  const re = new RegExp(`${URL_RE.source}|${SHORTCODE_RE.source}|${NOSTR_URI_RE.source}`, 'gi');
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    html += escapeHtml(text.slice(last, match.index));
    const full = match[0];

    if (full.startsWith('http')) {
      html += renderLink(full);
    } else if (/^nostr:/i.test(full) || /^(npub1|nprofile1)/i.test(full)) {
      html += renderNostrUri(full);
    } else if (full.startsWith(':') && full.endsWith(':') && match[1]) {
      html += renderShortcode(match[1], authorPubkey, emoji);
    } else {
      html += escapeHtml(full);
    }

    last = match.index + full.length;
  }

  html += escapeHtml(text.slice(last));
  return html;
}

export async function renderPostBody(
  content: string,
  authorPubkey: string,
  emoji: EmojiResolver,
): Promise<string> {
  const normalized = content.replace(/\r\n/g, '\n');

  const mediaBlocks: string[] = [];
  const withPlaceholders = normalized.replace(MD_IMAGE_RE, (_m, alt: string, url: string) => {
    const idx = mediaBlocks.length;
    mediaBlocks.push(renderMedia(url, alt));
    return `\x00MEDIA${idx}\x00`;
  });

  const mentions = await resolveMentions(withPlaceholders);

  let offset = 0;
  const lines = withPlaceholders.split('\n');
  const htmlParts: string[] = [];

  for (const line of lines) {
    const lineStart = offset;
    const lineEnd = offset + line.length;
    const lineMentions = mentions
      .filter((m) => m.start >= lineStart && m.end <= lineEnd)
      .map((m) => ({
        ...m,
        start: m.start - lineStart,
        end: m.end - lineStart,
      }));

    let rendered = renderSegmentWithMentions(line, authorPubkey, emoji, lineMentions);
    rendered = rendered.replace(/\x00MEDIA(\d+)\x00/g, (_m, idx: string) => mediaBlocks[Number(idx)] ?? '');
    htmlParts.push(rendered);
    offset = lineEnd + 1;
  }

  return htmlParts.join('<br />');
}

function renderSegmentWithMentions(
  text: string,
  authorPubkey: string,
  emoji: EmojiResolver,
  mentions: Awaited<ReturnType<typeof resolveMentions>>,
): string {
  if (!mentions.length) return renderSegmentTokens(text, authorPubkey, emoji);

  let html = '';
  let last = 0;
  for (const mention of mentions) {
    html += renderSegmentTokens(text.slice(last, mention.start), authorPubkey, emoji);
    html += renderMentionHtml(mention);
    last = mention.end;
  }
  html += renderSegmentTokens(text.slice(last), authorPubkey, emoji);
  return html;
}

export async function renderPostBodies(
  events: Event[],
  emoji: EmojiResolver,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(
    events.map(async (event) => {
      out.set(event.id, await renderPostBody(event.content, event.pubkey, emoji));
    }),
  );
  return out;
}
