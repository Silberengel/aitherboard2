import type { Event } from 'nostr-tools';

/** NIP-22 parent id (lowercase `e`), or null when replying directly to the thread OP. */
export function getCommentParentId(comment: Event, threadId: string): string | null {
  const parentTag = comment.tags.find(
    (t) => t[0] === 'e' && t[1] && t[1] !== threadId && t[1] !== comment.id,
  );
  if (parentTag?.[1]) return parentTag[1];
  return null;
}

/** Post id this comment replies to (parent comment, or the thread when replying to the OP). */
export function getCommentReplyTargetId(comment: Event, threadId: string): string {
  return getCommentParentId(comment, threadId) ?? threadId;
}
