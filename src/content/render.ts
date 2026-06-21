import type { Event } from 'nostr-tools';
import { marked } from 'marked';
import * as nodeEmoji from 'node-emoji';
import { resolveMentions, renderMentionHtml, type MentionMatch } from '../nostr/mentions';
import { jumbleHashtagUrl, jumbleUrl, jumbleWikilinkUrl } from '../nostr/jumble-links';
import { escapeHtml } from '../types';
import type { EmojiResolver } from '../nostr/emoji';

const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;
const NOSTR_URI_RE = /nostr:(?:nevent1|naddr1|npub1|nprofile1)[a-z0-9]+|(?<![a-z0-9])(?:npub1|nprofile1)[a-z0-9]+(?![a-z0-9])/gi;
const PLACEHOLDER_RE = /⟦BLOCK:(\d+)⟧/g;
const GREENTEXT_LINE = /^>([^\s>].*)$/;
const HASHTAG_RE = /(^|[\s(])#([a-zA-Z0-9_-]+)/g;
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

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
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(alt || url)}</a>`;
  }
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

function renderHashtag(tag: string): string {
  const norm = tag.toLowerCase();
  const href = jumbleHashtagUrl(norm);
  return `<a class="hashtag-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">#${escapeHtml(norm)}</a>`;
}

function renderWikilink(target: string, display: string): string {
  const href = jumbleWikilinkUrl(target);
  return `<a class="wikilink" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(display)}</a>`;
}

function codeBlockRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];

  const fenced = /```[a-zA-Z]*\n?[\s\S]*?```/g;
  let match: RegExpExecArray | null;
  while ((match = fenced.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }

  const inline = /`[^`\n]+`/g;
  while ((match = inline.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (!ranges.some((r) => start >= r.start && end <= r.end)) {
      ranges.push({ start, end });
    }
  }

  return ranges;
}

function isInsideRange(index: number, length: number, ranges: Array<{ start: number; end: number }>): boolean {
  const end = index + length;
  return ranges.some((r) => index >= r.start && end <= r.end);
}

function convertWikilinks(text: string, placeholder: (html: string) => string): string {
  const codeRanges = codeBlockRanges(text);
  const replacements: Array<{ start: number; end: number; html: string }> = [];

  WIKILINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKILINK_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (isInsideRange(start, match[0].length, codeRanges)) continue;

    const content = match[1] ?? '';
    const pipeIndex = content.indexOf('|');
    const target = (pipeIndex === -1 ? content : content.slice(0, pipeIndex)).trim();
    const display = (pipeIndex === -1 ? content : content.slice(pipeIndex + 1)).trim();
    if (!target) continue;

    replacements.push({ start, end, html: renderWikilink(target, display || target) });
  }

  let result = text;
  for (let i = replacements.length - 1; i >= 0; i--) {
    const { start, end, html } = replacements[i]!;
    result = result.slice(0, start) + placeholder(html) + result.slice(end);
  }
  return result;
}

function convertHashtags(text: string, placeholder: (html: string) => string): string {
  HASHTAG_RE.lastIndex = 0;
  return text.replace(HASHTAG_RE, (full, prefix: string, tag: string) => {
    if (full.includes('⟦BLOCK:')) return full;
    return `${prefix}${placeholder(renderHashtag(tag))}`;
  });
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

marked.use({
  breaks: true,
  gfm: true,
  renderer: {
    image({ href, text }) {
      return renderMedia(href ?? '', text ?? '');
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      const safe = href ? safeUrl(href) : null;
      if (safe && detectMediaKind(safe)) {
        return renderMedia(safe, stripTags(label));
      }
      if (!safe) return label;
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  },
});

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
}

function applyPlaceholders(
  content: string,
  mentions: MentionMatch[],
  authorPubkey: string,
  emoji: EmojiResolver,
): { text: string; blocks: string[] } {
  const blocks: string[] = [];
  const placeholder = (html: string): string => {
    const idx = blocks.length;
    blocks.push(html);
    return `⟦BLOCK:${idx}⟧`;
  };

  let text = content;
  for (const mention of [...mentions].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, mention.start) + placeholder(renderMentionHtml(mention)) + text.slice(mention.end);
  }

  text = text.replace(SHORTCODE_RE, (_full, code: string) =>
    placeholder(renderShortcode(code, authorPubkey, emoji)),
  );

  NOSTR_URI_RE.lastIndex = 0;
  text = text.replace(NOSTR_URI_RE, (full) => placeholder(renderNostrUri(full)));

  text = convertWikilinks(text, placeholder);
  text = convertHashtags(text, placeholder);

  text = convertGreentext(text, placeholder);

  return { text, blocks };
}

function restorePlaceholders(html: string, blocks: string[]): string {
  return html.replace(PLACEHOLDER_RE, (_m, idx: string) => blocks[Number(idx)] ?? '');
}

/** 4chan greentext: `>word` with no space after `>`. `> quote` stays a normal blockquote. */
function convertGreentext(text: string, placeholder: (html: string) => string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let block: string[] = [];

  const flush = (): void => {
    if (block.length === 0) return;
    const html = block.map((content) => `&gt;${escapeHtml(content)}`).join('<br>');
    out.push(placeholder(`<span class="greentext">${html}</span>`));
    block = [];
  };

  for (const line of lines) {
    const match = line.match(GREENTEXT_LINE);
    if (match) {
      block.push(match[1] ?? '');
    } else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out.join('\n');
}

/** Fallback when marked turns greentext into blockquotes anyway. */
function postProcessGreentext(html: string): string {
  const blockPattern =
    /(<blockquote[^>]*>\s*<p[^>]*>(?:&gt;|>)?([^\s<][^<]*?)<\/p>\s*<\/blockquote>)(\s*<blockquote[^>]*>\s*<p[^>]*>(?:&gt;|>)?([^\s<][^<]*?)<\/p>\s*<\/blockquote>)*/g;

  return html.replace(blockPattern, (match) => {
    const contentPattern = /<blockquote[^>]*>\s*<p[^>]*>(?:&gt;|>)?([^\s<][^<]*?)<\/p>\s*<\/blockquote>/g;
    const contents: string[] = [];
    let contentMatch: RegExpExecArray | null;
    while ((contentMatch = contentPattern.exec(match)) !== null) {
      contents.push(contentMatch[1] ?? '');
    }
    if (contents.length === 0) return match;
    const combined = contents.map((c) => `&gt;${escapeHtml(c)}`).join('<br>');
    return `<span class="greentext">${combined}</span>`;
  });
}

/** Instant body HTML — no network, no markdown. Used for first paint. */
export function renderPostBodyPreview(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  let html = escapeHtml(normalized);
  html = html.replace(/^(&gt;)([^\s<].*)$/gm, '<span class="greentext">$1$2</span>');
  return html.replace(/\n/g, '<br>');
}

export async function renderPostBody(
  content: string,
  authorPubkey: string,
  emoji: EmojiResolver,
  opts?: { cacheOnlyMentions?: boolean },
): Promise<string> {
  const normalized = content.replace(/\r\n/g, '\n');
  const mentions = await resolveMentions(normalized, opts?.cacheOnlyMentions ?? false);
  const { text, blocks } = applyPlaceholders(normalized, mentions, authorPubkey, emoji);
  const html = marked.parse(text, { async: false }) as string;
  return postProcessGreentext(restorePlaceholders(html, blocks));
}

export async function renderPostBodies(
  events: Event[],
  emoji: EmojiResolver,
  opts?: { cacheOnlyMentions?: boolean },
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(
    events.map(async (event) => {
      out.set(
        event.id,
        await renderPostBody(event.content, event.pubkey, emoji, opts),
      );
    }),
  );
  return out;
}
