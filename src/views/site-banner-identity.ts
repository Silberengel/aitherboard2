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

function bannerUserEl(): HTMLElement | null {
  return document.getElementById('site-banner-user');
}

function identityEl(): HTMLElement | null {
  return document.getElementById('site-identity');
}

function showBannerUser(): void {
  bannerUserEl()?.removeAttribute('hidden');
}

function hideBannerUser(): void {
  const wrap = bannerUserEl();
  if (!wrap) return;
  wrap.hidden = true;
  identityEl()?.replaceChildren();
  identityEl()?.classList.remove('anon');
  identityEl()?.removeAttribute('title');
}

function renderIdentity(el: HTMLElement, name: string, pubkey: string, opts: { anon: boolean; link: boolean }): void {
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
  const el = identityEl();
  if (!el) return;

  await resolveSigningIdentity();

  if (usesSessionIdentity()) {
    const pubkey = getActivePubkey();
    cachedProfilePubkey = null;
    showBannerUser();
    renderIdentity(el, anonDisplayName(pubkey), pubkey, { anon: true, link: false });
    return;
  }

  if (extensionNeedsUnlock()) {
    cachedProfilePubkey = null;
    hideBannerUser();
    return;
  }

  if (!usesExtensionIdentity()) {
    cachedProfilePubkey = null;
    hideBannerUser();
    return;
  }

  const pubkey = getActivePubkey();
  if (cachedProfilePubkey === pubkey && !bannerUserEl()?.hidden) return;

  showBannerUser();
  const profiles = await nostr.fetchProfiles([pubkey]);
  cachedProfilePubkey = pubkey;
  const name = nostr.displayName(profiles.get(pubkey), pubkey);
  renderIdentity(el, name, pubkey, { anon: false, link: true });
}

function bindRetryOnClick(): void {
  const el = identityEl();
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
