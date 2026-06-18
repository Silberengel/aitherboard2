import type { Event } from 'nostr-tools';
import * as nodeEmoji from 'node-emoji';
import { escapeHtml } from '../types';
import type { EmojiResolver } from '../nostr/emoji';

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;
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

function renderImage(url: string, alt = ''): string {
  return `<img class="media-inline media-image" src="${escapeHtml(url)}" alt="${escapeHtml(alt || 'image')}" loading="lazy" />`;
}

function renderVideo(url: string): string {
  return `<video class="media-inline media-video" src="${escapeHtml(url)}" controls preload="metadata" playsinline></video>`;
}

function renderAudio(url: string): string {
  return `<audio class="media-inline media-audio" src="${escapeHtml(url)}" controls preload="metadata"></audio>`;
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

function renderSegment(text: string, authorPubkey: string, emoji: EmojiResolver): string {
  if (!text) return '';

  let html = '';
  let last = 0;
  const re = new RegExp(`${URL_RE.source}|${SHORTCODE_RE.source}`, 'g');
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    html += escapeHtml(text.slice(last, match.index));
    const full = match[0];

    if (full.startsWith('http')) {
      html += renderLink(full);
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

export function renderPostBody(
  content: string,
  authorPubkey: string,
  emoji: EmojiResolver,
): string {
  const normalized = content.replace(/\r\n/g, '\n');

  // Markdown media links first (replace with placeholders to avoid double-processing)
  const mediaBlocks: string[] = [];
  const withPlaceholders = normalized.replace(MD_IMAGE_RE, (_m, alt: string, url: string) => {
    const idx = mediaBlocks.length;
    mediaBlocks.push(renderMedia(url, alt));
    return `\x00MEDIA${idx}\x00`;
  });

  const lines = withPlaceholders.split('\n');
  const html = lines
    .map((line) => {
      let rendered = renderSegment(line, authorPubkey, emoji);
      rendered = rendered.replace(/\x00MEDIA(\d+)\x00/g, (_m, idx: string) => mediaBlocks[Number(idx)] ?? '');
      return rendered;
    })
    .join('<br />');

  return html;
}

export function renderPostBodies(
  events: Event[],
  emoji: EmojiResolver,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const event of events) {
    out.set(event.id, renderPostBody(event.content, event.pubkey, emoji));
  }
  return out;
}
