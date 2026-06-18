import { publishComment, publishThread } from '../nostr/publish';
import {
  CLIENT_TAG,
  escapeHtml,
  loadClientTagPreference,
  saveClientTagPreference,
} from '../types';
import { bindMediaAttach, clearMediaAttach, isFormUploading, mediaAttachHtml } from './media-attach';
import { bindMentionAutocomplete } from './mention-autocomplete';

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

export function newThreadFormHtml(board: string): string {
  const includeClient = loadClientTagPreference();
  return `
    <form class="compose-form" id="new-thread-form" data-board="${escapeHtml(board)}">
      <h3>New thread on ${escapeHtml(board)}</h3>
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
      <h3>Post a reply</h3>
      <div class="form-row">
        <label for="reply-content">Comment</label>
        ${mediaAttachHtml()}
        <textarea id="reply-content" name="content" rows="6" required placeholder="Type @ to mention someone"></textarea>
      </div>
      ${clientTagToggleHtml(includeClient)}
      <div class="form-actions">
        <button type="submit" class="btn-primary">Post</button>
        <button type="button" class="btn-clear" data-action="clear">Clear</button>
        <span class="form-status" aria-live="polite"></span>
      </div>
    </form>
  `;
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

function clearComposeForm(form: HTMLFormElement, opts?: { clearTitle?: boolean }): void {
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
  content?.focus();
}

function bindClearButton(form: HTMLFormElement, opts?: { clearTitle?: boolean }): void {
  form.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    clearComposeForm(form, opts);
  });
}

function bindComposeTextarea(form: HTMLFormElement): void {
  const textarea = form.querySelector<HTMLTextAreaElement>('[name="content"]');
  if (textarea) bindMentionAutocomplete(textarea);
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

      const title = (form.querySelector('[name="title"]') as HTMLInputElement).value.trim();
      const content = (form.querySelector('[name="content"]') as HTMLTextAreaElement).value.trim();
      if (!title) return;

      const includeClientTag = readIncludeClientTag(form);

      setFormBusy(form, true);
      setFormStatus(form, 'Signing & publishing…');

      try {
        const event = await publishThread({ board, title, content, includeClientTag });
        setFormStatus(form, 'Posted!');
        onSuccess(event.id);
      } catch (err) {
        setFormStatus(form, String(err), true);
        setFormBusy(form, false);
      }
    })();
  });

  form.querySelector<HTMLInputElement>('[name="title"]')?.focus();
}

export function bindReplyForm(
  root: ParentNode,
  thread: { id: string; pubkey: string; kind: number },
  onSuccess: () => void,
): void {
  const form = root.querySelector<HTMLFormElement>('#reply-form');
  if (!form) return;

  bindClientTagToggle(form);
  bindMediaAttach(form, '[name="content"]', (msg, isError) => setFormStatus(form, msg, isError));
  bindClearButton(form, { clearTitle: false });
  bindComposeTextarea(form);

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

      setFormBusy(form, true);
      setFormStatus(form, 'Signing & publishing…');

      try {
        await publishComment({ thread, content, includeClientTag });
        clearComposeForm(form, { clearTitle: false });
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
