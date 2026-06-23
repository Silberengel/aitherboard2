import { eventCache } from './cache/event-cache';
import { purgeTombstonedFromCache } from './cache/tombstone-cache';
import { initReadStateForPubkey } from './cache/read-state';
import { ensureMuteList } from './nostr/mute-list';
import { ensureUserRelayPrefs, getReadRelays } from './nostr/relays';
import { syncBoardDeletionsOnLogin } from './nostr/deletions';
import {
  getActivePubkey,
  onIdentityChange,
  resolveSigningIdentity,
  usesExtensionIdentity,
} from './nostr/session-identity';
import { onRouteChange, parseRoute, type Route } from './router';
import { initMediaPlayer } from './views/media-player';
import { renderBoard, renderHome, renderThread } from './views/render';
import { renderNotifications } from './views/notifications';
import { initSiteBannerIdentity, updateSiteBannerIdentity } from './views/site-banner-identity';
import { setSiteFooterStatus, updateSiteFooter } from './views/site-footer';

const app = document.getElementById('app')!;

function routeKey(route: Route): string {
  if (route.page === 'home') return 'home';
  if (route.page === 'board') return `board:${route.tag}`;
  if (route.page === 'notifications') return 'notifications';
  return `thread:${route.id}`;
}

let activeRouteKey = '';

async function render(): Promise<void> {
  const route = parseRoute();
  const key = routeKey(route);
  const keepScroll = key === activeRouteKey;
  const scrollY = window.scrollY;
  activeRouteKey = key;

  if (route.page === 'home') {
    await renderHome(app);
  } else if (route.page === 'board') {
    await renderBoard(app, route.tag);
  } else if (route.page === 'thread') {
    await renderThread(app, route.id, route.postId);
  } else if (route.page === 'notifications') {
    await renderNotifications(app);
  }

  if (keepScroll) window.scrollTo(0, scrollY);
  updateSiteFooter();
  void updateSiteBannerIdentity();
}

function syncReadState(): void {
  initReadStateForPubkey(getActivePubkey());
}

async function initSession(): Promise<void> {
  await resolveSigningIdentity();
  syncReadState();
  onIdentityChange(syncReadState);
}

async function initSessionBackground(): Promise<void> {
  setSiteFooterStatus('Loading relay preferences and mute list…');
  try {
    await ensureUserRelayPrefs();
    void getReadRelays();

    const tasks: Promise<unknown>[] = [ensureMuteList()];
    if (usesExtensionIdentity()) {
      tasks.push(syncBoardDeletionsOnLogin());
    }
    await Promise.all(tasks);
    void updateSiteBannerIdentity();
  } finally {
    setSiteFooterStatus(null);
  }
}

async function boot(): Promise<void> {
  initMediaPlayer();
  initSiteBannerIdentity();
  updateSiteFooter();
  onRouteChange(() => {
    void render();
  });

  await eventCache.whenReady();
  purgeTombstonedFromCache();
  await initSession();
  await render();
  void initSessionBackground().then(() => {
    void render();
  });
}

void boot();
