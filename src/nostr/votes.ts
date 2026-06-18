import type { Event } from 'nostr-tools';

export type VoteContent = '+' | '-';

export interface VoteTally {
  upvotes: number;
  downvotes: number;
  userVote: VoteContent | null;
  userReactionId: string | null;
}

export function normalizeVoteContent(content: string): VoteContent | null {
  const trimmed = content.trim();
  if (trimmed === '+' || trimmed === '⬆️' || trimmed === '↑') return '+';
  if (trimmed === '-' || trimmed === '⬇️' || trimmed === '↓') return '-';
  return null;
}

/** Which post a kind-7 vote reaction applies to (prefer lowercase `e` in this thread). */
export function reactionTargetId(reaction: Event, knownIds: Set<string>): string | null {
  for (const tag of reaction.tags) {
    if (tag[0] === 'e' && tag[1] && knownIds.has(tag[1])) return tag[1];
  }
  for (const tag of reaction.tags) {
    if (tag[0] === 'E' && tag[1] && knownIds.has(tag[1])) return tag[1];
  }
  return null;
}

export function reactionsForTarget(
  reactions: Event[],
  targetId: string,
  knownIds: Set<string>,
): Event[] {
  return reactions.filter((r) => reactionTargetId(r, knownIds) === targetId);
}

/** Latest +/− reaction per pubkey counts as that user's vote. */
export function computeVoteTally(
  reactions: Event[],
  viewerPubkey?: string,
  targetId?: string,
  knownIds?: Set<string>,
): VoteTally {
  const list =
    targetId && knownIds ? reactionsForTarget(reactions, targetId, knownIds) : reactions;

  const byPubkey = new Map<string, Event>();

  for (const reaction of list) {
    const vote = normalizeVoteContent(reaction.content);
    if (!vote) continue;
    const existing = byPubkey.get(reaction.pubkey);
    if (!existing || reaction.created_at > existing.created_at) {
      byPubkey.set(reaction.pubkey, reaction);
    }
  }

  let upvotes = 0;
  let downvotes = 0;
  let userVote: VoteContent | null = null;
  let userReactionId: string | null = null;

  for (const reaction of byPubkey.values()) {
    const vote = normalizeVoteContent(reaction.content)!;
    if (vote === '+') upvotes++;
    else downvotes++;

    if (viewerPubkey && reaction.pubkey === viewerPubkey) {
      userVote = vote;
      userReactionId = reaction.id;
    }
  }

  return { upvotes, downvotes, userVote, userReactionId };
}

/** Net score (Reddit-style points). */
export function voteScore(tally: VoteTally): number {
  return tally.upvotes - tally.downvotes;
}

export function formatVoteScore(score: number): string {
  if (score > 0) return `+${score}`;
  return String(score);
}

export function indexReactionsByTarget(
  reactions: Event[],
  knownIds: Set<string>,
): Map<string, Event[]> {
  const map = new Map<string, Event[]>();

  for (const reaction of reactions) {
    const targetId = reactionTargetId(reaction, knownIds);
    if (!targetId) continue;

    const list = map.get(targetId);
    if (list) list.push(reaction);
    else map.set(targetId, [reaction]);
  }

  return map;
}
