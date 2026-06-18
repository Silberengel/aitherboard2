import { normalizeBoardTag } from './types';

export type Route =
  | { page: 'home' }
  | { page: 'board'; tag: string }
  | { page: 'thread'; id: string; postId?: string }
  | { page: 'notifications' };

export function parseRoute(): Route {
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);

  if (parts.length === 0) return { page: 'home' };
  if (parts[0] === 'board' && parts[1]) {
    return { page: 'board', tag: normalizeBoardTag(decodeURIComponent(parts[1])) };
  }
  if (parts[0] === 'thread' && parts[1]) {
    let id = decodeURIComponent(parts[1]);
    let postId: string | undefined;

    if (parts[2] === 'post' && parts[3]) {
      postId = decodeURIComponent(parts[3]);
    } else if (id.includes('#post-')) {
      const anchor = id.indexOf('#post-');
      postId = id.slice(anchor + 6);
      id = id.slice(0, anchor);
    }

    id = id.split('#')[0];
    postId = postId?.split('#')[0];

    return { page: 'thread', id, postId: postId || undefined };
  }
  if (parts[0] === 'notifications') return { page: 'notifications' };
  return { page: 'home' };
}

export function threadUrl(threadId: string, postId?: string): string {
  let hash = `#/thread/${threadId}`;
  if (postId) hash += `/post/${postId}`;
  return hash;
}

export function navigate(route: Route): void {
  let hash = '#/';
  if (route.page === 'board') hash = `#/board/${encodeURIComponent(normalizeBoardTag(route.tag))}`;
  if (route.page === 'thread') hash = threadUrl(route.id, route.postId);
  if (route.page === 'notifications') hash = '#/notifications';
  if (location.hash !== hash) location.hash = hash;
  else window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function onRouteChange(fn: (route: Route) => void): () => void {
  const handler = () => fn(parseRoute());
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}
