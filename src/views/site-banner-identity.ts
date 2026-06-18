import { nostr } from '../nostr/client';
import { jumbleUserUrl } from '../nostr/jumble-links';
import {
  anonDisplayName,
  extensionNeedsUnlock,
  getActivePubkey,
  onIdentityChange,
  resolveSigningIdentity,
  usesExtensionIdentity,
  usesSessionIdentity,
} from '../nostr/session-identity';
import { escapeHtml } from '../types';

let cachedProfilePubkey: string | null = null;
let initialized = false;

function showIdentity(el: HTMLElement): void {
  el.hidden = false;
}

function hideIdentity(el: HTMLElement): void {
  el.hidden = true;
  el.replaceChildren();
  el.classList.remove('anon');
  el.removeAttribute('title');
}

function renderIdentity(el: HTMLElement, name: string, pubkey: string, opts: { anon: boolean; link: boolean }): void {
  showIdentity(el);
  el.classList.toggle('anon', opts.anon);
  el.title = opts.link ? nostr.npub(pubkey) : name;
  if (opts.link) {
    const npub = nostr.npub(pubkey);
    el.innerHTML = `<a href="${escapeHtml(jumbleUserUrl(npub))}" target="_blank" rel="noopener noreferrer">${escapeHtml(name)}</a>`;
  } else {
    el.textContent = name;
  }
}

export async function updateSiteBannerIdentity(): Promise<void> {
  const el = document.getElementById('site-identity');
  if (!el) return;

  await resolveSigningIdentity();

  if (usesSessionIdentity()) {
    const pubkey = getActivePubkey();
    cachedProfilePubkey = null;
    renderIdentity(el, anonDisplayName(pubkey), pubkey, { anon: true, link: false });
    return;
  }

  if (extensionNeedsUnlock()) {
    cachedProfilePubkey = null;
    hideIdentity(el);
    el.title = 'Click to connect your Nostr extension';
    return;
  }

  if (!usesExtensionIdentity()) {
    cachedProfilePubkey = null;
    hideIdentity(el);
    return;
  }

  const pubkey = getActivePubkey();
  if (cachedProfilePubkey === pubkey && !el.hidden) return;

  const profiles = await nostr.fetchProfiles([pubkey]);
  cachedProfilePubkey = pubkey;
  const name = nostr.displayName(profiles.get(pubkey), pubkey);
  renderIdentity(el, name, pubkey, { anon: false, link: true });
}

function bindRetryOnClick(): void {
  const el = document.getElementById('site-identity');
  if (!el || el.dataset.bound) return;
  el.dataset.bound = '1';
  el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) return;
    void (async () => {
      await resolveSigningIdentity(true);
      await updateSiteBannerIdentity();
    })();
  });
}

export function initSiteBannerIdentity(): void {
  if (initialized) return;
  initialized = true;
  bindRetryOnClick();
  onIdentityChange(() => {
    cachedProfilePubkey = null;
    void updateSiteBannerIdentity();
  });
}
