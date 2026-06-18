import { eventCache } from './cache/event-cache';
import { resolveSigningIdentity } from './nostr/session-identity';
import { onRouteChange, parseRoute } from './router';
import { initMediaPlayer } from './views/media-player';
import { renderBoard, renderHome, renderThread } from './views/render';

const app = document.getElementById('app')!;

async function render(): Promise<void> {
  const route = parseRoute();

  if (route.page === 'home') {
    await renderHome(app);
    return;
  }
  if (route.page === 'board') {
    await renderBoard(app, route.tag);
    return;
  }
  if (route.page === 'thread') {
    await renderThread(app, route.id);
  }
}

async function boot(): Promise<void> {
  initMediaPlayer();
  await resolveSigningIdentity();
  await eventCache.whenReady();
  onRouteChange(() => {
    void render();
  });
  await render();
}

void boot();
