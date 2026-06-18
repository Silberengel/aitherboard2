export type Route =
  | { page: 'home' }
  | { page: 'board'; tag: string }
  | { page: 'thread'; id: string }
  | { page: 'notifications' };

export function parseRoute(): Route {
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);

  if (parts.length === 0) return { page: 'home' };
  if (parts[0] === 'board' && parts[1]) return { page: 'board', tag: decodeURIComponent(parts[1]) };
  if (parts[0] === 'thread' && parts[1]) return { page: 'thread', id: parts[1] };
  if (parts[0] === 'notifications') return { page: 'notifications' };
  return { page: 'home' };
}

export function navigate(route: Route): void {
  let hash = '#/';
  if (route.page === 'board') hash = `#/board/${encodeURIComponent(route.tag)}`;
  if (route.page === 'thread') hash = `#/thread/${route.id}`;
  if (route.page === 'notifications') hash = '#/notifications';
  if (location.hash !== hash) location.hash = hash;
  else window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function onRouteChange(fn: (route: Route) => void): () => void {
  const handler = () => fn(parseRoute());
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}
