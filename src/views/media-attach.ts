import { isUploadableMedia, normalizePastedFile, uploadMediaFile } from '../nostr/upload';
import { escapeHtml } from '../types';

function insertAtCursor(textarea: HTMLTextAreaElement, text: string): void {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const value = textarea.value;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const prefix = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
  const insert = `${prefix}${text}\n`;
  textarea.value = before + insert + after;
  const pos = before.length + insert.length;
  textarea.selectionStart = pos;
  textarea.selectionEnd = pos;
  textarea.focus();
}

function previewItemHtml(id: string, label: string, state: 'uploading' | 'done' | 'error', url?: string): string {
  const thumb =
    url && state === 'done'
      ? `<img src="${escapeHtml(url)}" alt="" class="media-preview-thumb" />`
      : `<span class="media-preview-placeholder">${state === 'uploading' ? '…' : '!'}</span>`;
  return `
    <div class="media-preview-item" data-preview-id="${escapeHtml(id)}">
      ${thumb}
      <span class="media-preview-label">${escapeHtml(label)}</span>
    </div>
  `;
}

export function mediaAttachHtml(): string {
  return `
    <div class="media-attach" data-media-attach>
      <div class="media-toolbar">
        <label class="btn-file">
          Upload media
          <input type="file" accept="image/*,video/*,audio/*" multiple data-media-file-input />
        </label>
        <span class="muted media-hint">Paste screenshots into the comment box, or drag files here</span>
      </div>
      <div class="media-previews" data-media-previews hidden></div>
    </div>
  `;
}

export interface MediaAttachHandle {
  uploadsPending: () => boolean;
}

export function bindMediaAttach(
  form: HTMLFormElement,
  textareaSelector: string,
  onStatus?: (message: string, isError?: boolean) => void,
): MediaAttachHandle {
  const textarea = form.querySelector<HTMLTextAreaElement>(textareaSelector);
  const fileInput = form.querySelector<HTMLInputElement>('[data-media-file-input]');
  const previews = form.querySelector<HTMLElement>('[data-media-previews]');
  if (!textarea) return { uploadsPending: () => false };

  let pendingUploads = 0;

  function setUploading(delta: number): void {
    pendingUploads += delta;
    form.dataset.uploading = pendingUploads > 0 ? 'true' : '';
  }

  function updatePreview(id: string, label: string, state: 'uploading' | 'done' | 'error', url?: string): void {
    if (!previews) return;
    previews.hidden = false;
    const existing = previews.querySelector(`[data-preview-id="${id}"]`);
    const html = previewItemHtml(id, label, state, url);
    if (existing) {
      existing.outerHTML = html;
    } else {
      previews.insertAdjacentHTML('beforeend', html);
    }
  }

  async function handleFiles(files: File[]): Promise<void> {
    if (!textarea) return;
    const mediaFiles = files.filter(isUploadableMedia);
    if (mediaFiles.length === 0) {
      onStatus?.('No image, video, or audio files found', true);
      return;
    }

    for (const file of mediaFiles) {
      const id = crypto.randomUUID();
      const label = file.name || 'pasted image';
      updatePreview(id, label, 'uploading');
      setUploading(1);
      onStatus?.(`Uploading ${label}…`);

      try {
        const result = await uploadMediaFile(file);
        insertAtCursor(textarea, result.url);
        updatePreview(id, label, 'done', result.url);
        onStatus?.(`Uploaded ${label}`);
      } catch (err) {
        updatePreview(id, label, 'error');
        onStatus?.(`Failed to upload ${label}: ${err}`, true);
      } finally {
        setUploading(-1);
      }
    }

    if (fileInput) fileInput.value = '';
  }

  fileInput?.addEventListener('change', () => {
    const files = fileInput.files ? [...fileInput.files] : [];
    if (files.length > 0) void handleFiles(files);
  });

  textarea.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const files: File[] = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file && isUploadableMedia(file)) {
        files.push(normalizePastedFile(file));
      }
    }

    if (files.length > 0) {
      e.preventDefault();
      void handleFiles(files);
    }
  });

  textarea.addEventListener('dragover', (e) => {
    e.preventDefault();
    textarea.classList.add('drag-over');
  });

  textarea.addEventListener('dragleave', () => {
    textarea.classList.remove('drag-over');
  });

  textarea.addEventListener('drop', (e) => {
    e.preventDefault();
    textarea.classList.remove('drag-over');
    const files = e.dataTransfer?.files ? [...e.dataTransfer.files] : [];
    if (files.length > 0) void handleFiles(files);
  });

  return {
    uploadsPending: () => pendingUploads > 0,
  };
}

export function clearMediaAttach(form: HTMLFormElement): void {
  const fileInput = form.querySelector<HTMLInputElement>('[data-media-file-input]');
  if (fileInput) fileInput.value = '';
  const previews = form.querySelector<HTMLElement>('[data-media-previews]');
  if (previews) {
    previews.replaceChildren();
    previews.hidden = true;
  }
}

export function isFormUploading(form: HTMLFormElement): boolean {
  return form.dataset.uploading === 'true';
}
