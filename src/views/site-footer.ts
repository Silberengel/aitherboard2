import { eventCache } from '../cache/event-cache';
import { CACHE_MAX_EVENTS } from '../types';
import { APP_VERSION_LABEL } from '../version';

export function cacheStatusText(): string {
  const count = eventCache.size();
  return `${count.toLocaleString()} / ${CACHE_MAX_EVENTS.toLocaleString()} events cached`;
}

export function updateSiteFooter(): void {
  const versionEl = document.querySelector('#site-version');
  const cacheEl = document.querySelector('#site-cache-info');
  if (versionEl) versionEl.textContent = APP_VERSION_LABEL;
  if (cacheEl) cacheEl.textContent = cacheStatusText();
}

export function setSiteFooterStatus(message: string | null): void {
  const el = document.querySelector<HTMLElement>('#site-status');
  if (!el) return;
  if (message) {
    el.textContent = message;
    el.hidden = false;
  } else {
    el.textContent = '';
    el.hidden = true;
  }
}
