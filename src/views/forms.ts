import { publishComment, publishThread, buildThreadDraft, buildCommentDraft } from '../nostr/publish';
import { ensureMuteList } from '../nostr/mute-list';
import { syncBoardDeletionsOnLogin } from '../nostr/deletions';
import {
  anonDisplayName,
  getActivePubkey,
  resolveSigningIdentity,
  usesExtensionIdentity,
  usesSessionIdentity,
} from '../nostr/session-identity';
import {
  CLIENT_TAG,
  escapeHtml,
  loadClientTagPreference,
  normalizeBoardTag,
  saveClientTagPreference,
} from '../types';
import { bindMediaAttach, clearMediaAttach, isFormUploading, mediaAttachHtml } from './media-attach';
import { bindMentionAutocomplete } from './mention-autocomplete';
import {
  bindComposePreview,
  composePreviewButtonsHtml,
  type ComposeDraftResult,
} from './compose-preview';

function clientTagToggleHtml(checked: boolean): string {
  return `
    <div class="form-row form-row-inline">
      <label class="checkbox-label">
        <input type="checkbox" name="includeClientTag" ${checked ? 'checked' : ''} />
        Include <span class="mono">client:${escapeHtml(CLIENT_TAG)}</span> tag
      </label>
    </div>
  `;
}

function postingAsHtml(): string {
  if (!usesSessionIdentity()) return '';
  return `<p class="posting-as muted">Posting as ${escapeHtml(anonDisplayName(getActivePubkey()))}</p>`;
}

function refreshPostingAsLabel(form: HTMLFormElement): void {
  const existing = form.querySelector('.posting-as');
  if (usesSessionIdentity()) {
    const html = postingAsHtml();
    if (existing) {
      existing.outerHTML = html;
    } else {
      form.querySelector('h3')?.insertAdjacentHTML('afterend', html);
    }
  } else {
    existing?.remove();
  }
}

function bindExtensionIdentityRefresh(form: HTMLFormElement): void {
  const tryUnlock = (): void => {
    void (async () => {
      const hadExtension = usesExtensionIdentity();
      await resolveSigningIdentity(true);
      refreshPostingAsLabel(form);
      if (!hadExtension && usesExtensionIdentity()) {
        await syncBoardDeletionsOnLogin();
        await ensureMuteList();
      }
    })();
  };

  for (const el of form.querySelectorAll('input, textarea')) {
    el.addEventListener('focus', tryUnlock, { once: true });
  }
}

export function newTopicThreadFormHtml(): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="new-thread-form">
      <h3>New topic</h3>
      ${postingAsHtml()}
      <div class="form-row">
        <label for="thread-board">Board</label>
        <input id="thread-board" name="board" type="text" maxlength="64" required autocomplete="off" placeholder="e.g. philosophy" />
      </div>
      <div class="form-row">
        <label for="thread-title">Subject</label>
        <input id="thread-title" name="title" type="text" maxlength="200" required autocomplete="off" />
      </div>
      <div class="form-row">
        <label for="thread-content">Comment</label>
        ${mediaAttachHtml()}
        <textarea id="thread-content" name="content" rows="8" placeholder="Type @ to mention someone"></textarea>
      </div>
      ${clientTagToggleHtml(includeClient)}
      <div class="form-actions">
        <button type="submit" class="btn-primary">Post</button>
        ${composePreviewButtonsHtml()}
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <button type="button" class="btn-cancel" data-action="cancel">Cancel</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
}

export function newThreadFormHtml(board: string): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="new-thread-form" data-board="${escapeHtml(board)}">
      <h3>New thread on ${escapeHtml(board)}</h3>
      ${postingAsHtml()}
      <div class="form-row">
        <label for="thread-title">Subject</label>
        <input id="thread-title" name="title" type="text" maxlength="200" required autocomplete="off" />
      </div>
      <div class="form-row">
        <label for="thread-content">Comment</label>
        ${mediaAttachHtml()}
        <textarea id="thread-content" name="content" rows="8" placeholder="Type @ to mention someone"></textarea>
      </div>
      ${clientTagToggleHtml(includeClient)}
      <div class="form-actions">
        <button type="submit" class="btn-primary">Post</button>
        ${composePreviewButtonsHtml()}
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <button type="button" class="btn-cancel" data-action="cancel">Cancel</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
}

export function replyFormHtml(): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="reply-form">
      <h3 id="reply-form-title">Post a reply</h3>
      ${postingAsHtml()}
      <p class="reply-context" id="reply-context" hidden>
        Replying to <strong id="reply-context-label"></strong>
        <button type="button" class="reply-context-clear" data-action="clear-reply-target" title="Reply to thread">×</button>
      </p>
      <div class="form-row">
        <label for="reply-content">Comment</label>
        ${mediaAttachHtml()}
        <textarea id="reply-content" name="content" rows="6" required placeholder="Type @ to mention someone"></textarea>
      </div>
      ${clientTagToggleHtml(includeClient)}
      <div class="form-actions">
        <button type="submit" class="btn-primary">Post</button>
        ${composePreviewButtonsHtml()}
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
}

export type ReplyTarget = { id: string; pubkey: string; kind: number; label: string };

type ReplyDelegationState<T extends { id: string }> = {
  getForm: () => HTMLFormElement | null;
  getReplyTargets: () => T[];
  onSelect: (target: T, form: HTMLFormElement) => void;
};

const replyDelegationState = new WeakMap<ParentNode, ReplyDelegationState<{ id: string }>>();

/** Delegated click handler — survives reply list re-renders. */
export function bindReplyToDelegation<T extends { id: string }>(
  root: ParentNode,
  getForm: () => HTMLFormElement | null,
  getReplyTargets: () => T[],
  onSelect: (target: T, form: HTMLFormElement) => void,
): void {
  replyDelegationState.set(root, {
    getForm,
    getReplyTargets: getReplyTargets as () => { id: string }[],
    onSelect: onSelect as (target: { id: string }, form: HTMLFormElement) => void,
  });

  const host = root as HTMLElement;
  if (host.dataset.replyToDelegation === '1') return;
  host.dataset.replyToDelegation = '1';

  host.addEventListener('click', (e) => {
    const state = replyDelegationState.get(root);
    if (!state) return;

    const btn = (e.target as Element).closest<HTMLButtonElement>('.post-id[data-reply-to]');
    if (!btn || !host.contains(btn)) return;

    const form = state.getForm();
    if (!form) return;

    const id = btn.dataset.replyTo;
    if (!id) return;

    const target = state.getReplyTargets().find((t) => t.id === id);
    if (!target) return;

    e.preventDefault();
    state.onSelect(target, form);
  });
}

function updateReplyTargetUi(form: HTMLFormElement, target: ReplyTarget | null): void {
  const context = form.querySelector<HTMLElement>('#reply-context');
  const label = form.querySelector('#reply-context-label');
  const title = form.querySelector('#reply-form-title');
  if (!context || !label || !title) return;

  if (target) {
    context.hidden = false;
    label.textContent = target.label;
    title.textContent = 'Post a reply';
    form.dataset.replyTo = target.id;
  } else {
    context.hidden = true;
    label.textContent = '';
    title.textContent = 'Post a reply';
    delete form.dataset.replyTo;
  }
}

function setFormStatus(form: HTMLFormElement, message: string, isError = false): void {
  const el = form.querySelector('.form-status');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('error', isError);
}

function setFormBusy(form: HTMLFormElement, busy: boolean): void {
  form.querySelectorAll('button, input, textarea').forEach((el) => {
    const input = el as HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement;
    if (input.matches('[data-media-file-input]')) return;
    input.disabled = busy;
  });
}

function readIncludeClientTag(form: HTMLFormElement): boolean {
  const input = form.querySelector<HTMLInputElement>('[name="includeClientTag"]');
  const include = input?.checked ?? false;
  saveClientTagPreference(include);
  return include;
}

function bindClientTagToggle(form: HTMLFormElement): void {
  form.querySelector<HTMLInputElement>('[name="includeClientTag"]')?.addEventListener('change', (e) => {
    saveClientTagPreference((e.target as HTMLInputElement).checked);
  });
}

function clearComposeForm(
  form: HTMLFormElement,
  opts?: { clearTitle?: boolean; onClear?: () => void },
): void {
  if (isFormUploading(form)) {
    setFormStatus(form, 'Wait for uploads to finish', true);
    return;
  }

  if (opts?.clearTitle !== false) {
    const title = form.querySelector<HTMLInputElement>('[name="title"]');
    if (title) title.value = '';
  }

  const content = form.querySelector<HTMLTextAreaElement>('[name="content"]');
  if (content) content.value = '';

  clearMediaAttach(form);
  setFormStatus(form, '');
  opts?.onClear?.();
  content?.focus();
}

function bindClearButton(
  form: HTMLFormElement,
  opts?: { clearTitle?: boolean; onClear?: () => void },
): void {
  form.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    clearComposeForm(form, opts);
  });
}

function bindComposeTextarea(form: HTMLFormElement): void {
  const textarea = form.querySelector<HTMLTextAreaElement>('[name="content"]');
  if (textarea) bindMentionAutocomplete(textarea);
}

async function threadDraftFromForm(form: HTMLFormElement, board: string): Promise<ComposeDraftResult> {
  if (isFormUploading(form)) {
    return { ok: false, message: 'Wait for uploads to finish' };
  }

  const boardInput = form.querySelector<HTMLInputElement>('[name="board"]');
  const resolvedBoard = normalizeBoardTag(boardInput?.value.trim() || board);
  const title = (form.querySelector('[name="title"]') as HTMLInputElement)?.value.trim() ?? '';
  const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();

  if (!resolvedBoard) return { ok: false, message: 'Enter a board name' };
  if (!title) return { ok: false, message: 'Enter a subject' };

  const includeClientTag = readIncludeClientTag(form);
  const template = await buildThreadDraft({ board: resolvedBoard, title, content, includeClientTag });
  return { ok: true, template, title };
}

async function replyDraftFromForm(
  form: HTMLFormElement,
  thread: { id: string; pubkey: string; kind: number },
  replyTarget: ReplyTarget | null,
): Promise<ComposeDraftResult> {
  if (isFormUploading(form)) {
    return { ok: false, message: 'Wait for uploads to finish' };
  }

  const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
  if (!content) return { ok: false, message: 'Enter a comment' };

  const includeClientTag = readIncludeClientTag(form);
  const parent =
    replyTarget && replyTarget.id !== thread.id
      ? { id: replyTarget.id, pubkey: replyTarget.pubkey, kind: replyTarget.kind }
      : undefined;

  const template = await buildCommentDraft({ thread, parent, content, includeClientTag });
  return { ok: true, template };
}

export function bindNewThreadForm(
  root: ParentNode,
  board: string,
  onSuccess: (threadId: string) => void,
  onCancel?: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#new-thread-form');
  if (!form) return;

  bindClientTagToggle(form);
  bindMediaAttach(form, '[name="content"]', (msg, isError) => setFormStatus(form, msg, isError));
  bindClearButton(form);
  bindComposeTextarea(form);
  bindExtensionIdentityRefresh(form);
  bindComposePreview(form, () => threadDraftFromForm(form, board), (msg, isError) =>
    setFormStatus(form, msg, isError),
  );

  form.querySelector('[data-action="cancel"]')?.addEventListener('click', () => {
    onCancel?.();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void (async () => {
      if (isFormUploading(form)) {
        setFormStatus(form, 'Wait for uploads to finish', true);
        return;
      }

      const boardInput = form.querySelector<HTMLInputElement>('[name="board"]');
      const resolvedBoard = normalizeBoardTag(boardInput?.value.trim() || board);
      const title = (form.querySelector('[name="title"]') as HTMLInputElement).value.trim();
      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!resolvedBoard) {
        setFormStatus(form, 'Enter a board name', true);
        return;
      }
      if (!title) return;

      const includeClientTag = readIncludeClientTag(form);

      setFormBusy(form, true);
      setFormStatus(form, 'Signing & publishing…');

      try {
        const event = await publishThread({ board: resolvedBoard, title, content, includeClientTag });
        setFormStatus(form, 'Posted!');
        onSuccess(event.id);
      } catch (err) {
        setFormStatus(form, String(err), true);
        setFormBusy(form, false);
      }
    })();
  });

  (form.querySelector<HTMLInputElement>('[name="board"]') ??
    form.querySelector<HTMLInputElement>('[name="title"]'))?.focus();
}

export function bindReplyForm(
  root: ParentNode,
  thread: { id: string; pubkey: string; kind: number },
  getReplyTargets: () => ReplyTarget[],
  onSuccess: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#reply-form');
  if (!form) return;

  let replyTarget: ReplyTarget | null = null;

  const setReplyTarget = (target: ReplyTarget | null): void => {
    replyTarget = target;
    updateReplyTargetUi(form, target);
  };

  bindReplyToDelegation(root, () => root.querySelector('#reply-form'), getReplyTargets, (target, replyForm) => {
    setReplyTarget(target);
    replyForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    replyForm.querySelector<HTMLTextAreaElement>('[name="content"]')?.focus();
  });

  if (form.dataset.replyFormBound === '1') return;
  form.dataset.replyFormBound = '1';

  bindClientTagToggle(form);
  bindMediaAttach(form, '[name="content"]', (msg, isError) => setFormStatus(form, msg, isError));
  bindClearButton(form, { clearTitle: false, onClear: () => setReplyTarget(null) });
  bindComposeTextarea(form);
  bindExtensionIdentityRefresh(form);
  bindComposePreview(
    form,
    () => replyDraftFromForm(form, thread, replyTarget),
    (msg, isError) => setFormStatus(form, msg, isError),
  );

  form.querySelector('[data-action="clear-reply-target"]')?.addEventListener('click', () => {
    setReplyTarget(null);
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void (async () => {
      if (isFormUploading(form)) {
        setFormStatus(form, 'Wait for uploads to finish', true);
        return;
      }

      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!content) return;

      const includeClientTag = readIncludeClientTag(form);
      const parent =
        replyTarget && replyTarget.id !== thread.id
          ? { id: replyTarget.id, pubkey: replyTarget.pubkey, kind: replyTarget.kind }
          : undefined;

      setFormBusy(form, true);
      setFormStatus(form, 'Signing & publishing…');

      try {
        await publishComment({ thread, parent, content, includeClientTag });
        clearComposeForm(form, { clearTitle: false });
        setReplyTarget(null);
        setFormStatus(form, 'Posted!');
        setFormBusy(form, false);
        onSuccess();
      } catch (err) {
        setFormStatus(form, String(err), true);
        setFormBusy(form, false);
      }
    })();
  });
}
