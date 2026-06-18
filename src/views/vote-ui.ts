import type { Event } from 'nostr-tools';
import { publishEventDeletion, publishVote } from '../nostr/publish';
import { getActivePubkey, resolveSigningIdentity } from '../nostr/session-identity';
import {
  computeVoteTally,
  type VoteContent,
  type VoteTally,
} from '../nostr/votes';
import { escapeHtml } from '../types';

export function voteButtonsHtml(eventId: string, tally: VoteTally): string {
  const upActive = tally.userVote === '+' ? ' active' : '';
  const downActive = tally.userVote === '-' ? ' active' : '';

  return `
    <div class="post-votes" id="votes-${escapeHtml(eventId)}" data-vote-for="${escapeHtml(eventId)}">
      <button type="button" class="vote-btn vote-up${upActive}" data-vote="+" aria-label="Upvote" title="Upvote">▲</button>
      <span class="vote-counts" aria-live="polite">
        <span class="vote-up-count">${tally.upvotes}</span><span class="vote-sep">/</span><span class="vote-down-count">${tally.downvotes}</span>
      </span>
      <button type="button" class="vote-btn vote-down${downActive}" data-vote="-" aria-label="Downvote" title="Downvote">▼</button>
    </div>
  `;
}

function voteBox(root: ParentNode, eventId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`#votes-${CSS.escape(eventId)}`);
}

function refreshVoteBox(
  root: ParentNode,
  eventId: string,
  reactions: Event[],
  knownIds: Set<string>,
): void {
  const box = voteBox(root, eventId);
  if (!box) return;

  const tally = computeVoteTally(reactions, getActivePubkey(), eventId, knownIds);
  box.querySelector('.vote-up')?.classList.toggle('active', tally.userVote === '+');
  box.querySelector('.vote-down')?.classList.toggle('active', tally.userVote === '-');
  const upEl = box.querySelector('.vote-up-count');
  const downEl = box.querySelector('.vote-down-count');
  if (upEl) upEl.textContent = String(tally.upvotes);
  if (downEl) downEl.textContent = String(tally.downvotes);
}

export function bindVoteButtons(
  root: ParentNode,
  targets: Map<string, Event>,
  reactionsByTarget: Map<string, Event[]>,
  knownIds: Set<string>,
): void {
  const localReactions = new Map<string, Event[]>();
  for (const eventId of knownIds) {
    localReactions.set(eventId, [...(reactionsByTarget.get(eventId) ?? [])]);
  }

  async function handleVote(
    eventId: string,
    target: Event,
    vote: VoteContent,
    box: HTMLElement,
  ): Promise<void> {
    const buttons = box.querySelectorAll('button');
    for (const btn of buttons) (btn as HTMLButtonElement).disabled = true;

    try {
      await resolveSigningIdentity(true);
      const reactions = localReactions.get(eventId) ?? [];
      const tally = computeVoteTally(reactions, getActivePubkey(), eventId, knownIds);

      if (tally.userVote === vote && tally.userReactionId) {
        await publishEventDeletion(tally.userReactionId);
        localReactions.set(
          eventId,
          reactions.filter((r) => r.id !== tally.userReactionId),
        );
      } else {
        if (tally.userReactionId) {
          await publishEventDeletion(tally.userReactionId);
        }
        const signed = await publishVote(target, vote);
        const next = reactions.filter((r) => r.id !== tally.userReactionId);
        next.push(signed);
        localReactions.set(eventId, next);
      }

      refreshVoteBox(root, eventId, localReactions.get(eventId) ?? [], knownIds);
    } catch (err) {
      console.error('[votes]', err);
    } finally {
      for (const btn of buttons) (btn as HTMLButtonElement).disabled = false;
    }
  }

  root.querySelectorAll<HTMLElement>('.post-votes').forEach((box) => {
    if (box.dataset.voteBound) return;
    box.dataset.voteBound = '1';

    box.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-vote]');
      if (!btn || btn.disabled) return;
      e.preventDefault();

      const eventId = box.dataset.voteFor;
      const vote = btn.dataset.vote as VoteContent | undefined;
      if (!eventId || (vote !== '+' && vote !== '-')) return;

      const target = targets.get(eventId);
      if (!target) return;

      void handleVote(eventId, target, vote, box);
    });
  });
}

export function tallyForPost(
  reactionsByTarget: Map<string, Event[]>,
  eventId: string,
  knownIds: Set<string>,
  viewerPubkey: string,
): VoteTally {
  const reactions = reactionsByTarget.get(eventId) ?? [];
  return computeVoteTally(reactions, viewerPubkey, eventId, knownIds);
}
