import { eventCache } from './cache/event-cache';
import { ensureMuteList } from './nostr/mute-list';
import { syncBoardDeletionsOnLogin } from './nostr/deletions';
import { resolveSigningIdentity, usesExtensionIdentity } from './nostr/session-identity';
import { onRouteChange, parseRoute, type Route } from './router';
import { initMediaPlayer } from './views/media-player';
import { renderBoard, renderHome, renderThread } from './views/render';
import { initSiteBannerIdentity, updateSiteBannerIdentity } from './views/site-banner-identity';
import { updateSiteFooter } from './views/site-footer';

const app = document.getElementById('app')!;

function routeKey(route: Route): string {
  if (route.page === 'home') return 'home';
  if (route.page === 'board') return `board:${route.tag}`;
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
    await renderThread(app, route.id);
  }

  if (keepScroll) window.scrollTo(0, scrollY);
  updateSiteFooter();
  void updateSiteBannerIdentity();
}

async function boot(): Promise<void> {
  initMediaPlayer();
  initSiteBannerIdentity();
  await resolveSigningIdentity();
  if (usesExtensionIdentity()) {
    await syncBoardDeletionsOnLogin();
  }
  await ensureMuteList();
  await eventCache.whenReady();
  updateSiteFooter();
  await updateSiteBannerIdentity();
  onRouteChange(() => {
    void render();
  });
  await render();
}

void boot();
