const JUMBLE_BASE = 'https://jumble.imwald.eu';

export function normalizeBech32(id: string): string {
  return id.replace(/^nostr:/i, '');
}

/** Profile links: npub, nprofile → /users/{bech32} */
export function jumbleUserUrl(bech32OrNpub: string): string {
  const id = normalizeBech32(bech32OrNpub);
  return `${JUMBLE_BASE}/users/${id}`;
}

/** Note/event links: nevent → /feed/notes/{bech32} */
export function jumbleNoteUrl(bech32: string): string {
  const id = normalizeBech32(bech32);
  return `${JUMBLE_BASE}/feed/notes/${id}`;
}

export function jumbleUrl(bech32: string): string {
  const id = normalizeBech32(bech32).toLowerCase();
  if (id.startsWith('nevent1')) return jumbleNoteUrl(id);
  if (id.startsWith('naddr1')) return jumbleNoteUrl(id);
  if (id.startsWith('npub1') || id.startsWith('nprofile1')) return jumbleUserUrl(id);
  return jumbleUserUrl(id);
}

/** Hashtag topic browse: #bitcoin → /notes?t=bitcoin */
export function jumbleHashtagUrl(tag: string): string {
  return `${JUMBLE_BASE}/notes?t=${encodeURIComponent(tag.toLowerCase())}`;
}

/** NIP-54-style d-tag normalization for wikilink targets. */
export function normalizeDTag(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Wikilink browse: [[bitcoin]] → /notes?d=bitcoin */
export function jumbleWikilinkUrl(target: string): string {
  return `${JUMBLE_BASE}/notes?d=${encodeURIComponent(normalizeDTag(target))}`;
}
