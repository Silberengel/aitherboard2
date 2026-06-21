import type { Event, EventTemplate } from 'nostr-tools';
import { eventCache } from '../cache/event-cache';
import { renderPostBody } from '../content/render';
import { buildEmojiLookup } from '../nostr/emoji';
import { signEvent } from '../nostr/nip98';
import { resolveSigningIdentity } from '../nostr/session-identity';
import { escapeHtml, KIND } from '../types';
import { renderPostHeader } from './post-ui';

export type ComposeDraftResult =
  | { ok: true; template: EventTemplate; title?: string }
  | { ok: false; message: string };

export function composePreviewButtonsHtml(): string {
  return `
    <button type="button" class="btn-preview" data-action="preview">Preview</button>
    <button type="button" class="btn-json" data-action="json">JSON</button>
  `;
}

let overlay: HTMLElement | null = null;
let titleEl: HTMLElement | null = null;
let bodyEl: HTMLElement | null = null;

function ensureOverlay(): HTMLElement {
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'compose-preview';
  overlay.className = 'compose-preview';
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="compose-preview-backdrop" data-action="close"></div>
    <div class="compose-preview-panel" role="dialog" aria-modal="true" aria-labelledby="compose-preview-title">
      <button type="button" class="compose-preview-close" data-action="close" aria-label="Close">×</button>
      <h3 id="compose-preview-title" class="compose-preview-heading"></h3>
      <div class="compose-preview-body"></div>
    </div>
  `;

  document.body.appendChild(overlay);
  titleEl = overlay.querySelector('.compose-preview-heading');
  bodyEl = overlay.querySelector('.compose-preview-body');

  overlay.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.dataset.action === 'close' || target.classList.contains('compose-preview-backdrop')) {
      closeComposePreview();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay && !overlay.hidden) {
      closeComposePreview();
    }
  });

  return overlay;
}

export function closeComposePreview(): void {
  if (!overlay) return;
  overlay.hidden = true;
  if (bodyEl) bodyEl.replaceChildren();
  document.body.classList.remove('compose-preview-open');
}

async function signedDraft(template: EventTemplate): Promise<Event> {
  await resolveSigningIdentity(true);
  return signEvent(template);
}

async function renderPreviewHtml(event: Event, threadTitle?: string): Promise<string> {
  const profiles = eventCache.getLatestByAuthors(KIND.METADATA, [event.pubkey]);
  const emoji = await buildEmojiLookup([event]);
  const bodyHtml = await renderPostBody(event.content, event.pubkey, emoji);
  const titleBlock =
    event.kind === KIND.THREAD && threadTitle
      ? `<h2 class="post-title">${escapeHtml(threadTitle)}</h2>`
      : '';

  return `
    <article class="post compose-preview-post">
      ${renderPostHeader(event, profiles, '')}
      ${titleBlock}
      <div class="post-body">${bodyHtml}</div>
    </article>
  `;
}

async function openComposePreview(
  mode: 'preview' | 'json',
  template: EventTemplate,
  threadTitle?: string,
): Promise<void> {
  ensureOverlay();
  if (!titleEl || !bodyEl) return;

  const event = await signedDraft(template);

  titleEl.textContent = mode === 'preview' ? 'Event preview' : 'Event JSON';
  bodyEl.replaceChildren();

  if (mode === 'json') {
    const pre = document.createElement('pre');
    pre.className = 'compose-preview-json mono';
    pre.textContent = JSON.stringify(event, null, 2);
    bodyEl.appendChild(pre);
  } else {
    bodyEl.innerHTML = await renderPreviewHtml(event, threadTitle);
  }

  overlay!.hidden = false;
  document.body.classList.add('compose-preview-open');
}

export function bindComposePreview(
  form: HTMLFormElement,
  buildDraft: () => Promise<ComposeDraftResult>,
  setStatus?: (message: string, isError?: boolean) => void,
): void {
  const run = (mode: 'preview' | 'json'): void => {
    void (async () => {
      const previewBtn = form.querySelector<HTMLButtonElement>('[data-action="preview"]');
      const jsonBtn = form.querySelector<HTMLButtonElement>('[data-action="json"]');
      previewBtn?.setAttribute('disabled', '');
      jsonBtn?.setAttribute('disabled', '');

      try {
        const draft = await buildDraft();
        if (!draft.ok) {
          setStatus?.(draft.message, true);
          return;
        }

        setStatus?.(mode === 'preview' ? 'Building preview…' : 'Building JSON…');
        await openComposePreview(mode, draft.template, draft.title);
        setStatus?.('');
      } catch (err) {
        setStatus?.(String(err), true);
      } finally {
        previewBtn?.removeAttribute('disabled');
        jsonBtn?.removeAttribute('disabled');
      }
    })();
  };

  form.querySelector('[data-action="preview"]')?.addEventListener('click', () => run('preview'));
  form.querySelector('[data-action="json"]')?.addEventListener('click', () => run('json'));
}
