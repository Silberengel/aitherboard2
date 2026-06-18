function escapeAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let overlay: HTMLElement | null = null;
let bodyEl: HTMLElement | null = null;

function ensureOverlay(): HTMLElement {
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'media-player';
  overlay.className = 'media-player';
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="media-player-backdrop" data-action="close"></div>
    <div class="media-player-panel" role="dialog" aria-modal="true" aria-label="Media viewer">
      <button type="button" class="media-player-close" data-action="close" aria-label="Close">×</button>
      <div class="media-player-body"></div>
    </div>
  `;

  document.body.appendChild(overlay);
  bodyEl = overlay.querySelector('.media-player-body');

  overlay.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.dataset.action === 'close' || target.classList.contains('media-player-backdrop')) {
      closeMediaPlayer();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay && !overlay.hidden) {
      closeMediaPlayer();
    }
  });

  return overlay;
}

function stopPlayback(): void {
  if (!bodyEl) return;
  bodyEl.querySelectorAll('video, audio').forEach((el) => {
    const media = el as HTMLMediaElement;
    media.pause();
    media.removeAttribute('src');
    media.load();
  });
  bodyEl.innerHTML = '';
}

export function closeMediaPlayer(): void {
  if (!overlay) return;
  stopPlayback();
  overlay.hidden = true;
  document.body.classList.remove('media-player-open');
}

export function openMediaPlayer(url: string, kind: string): void {
  const safe = url.trim();
  if (!safe.startsWith('http://') && !safe.startsWith('https://')) return;

  ensureOverlay();
  if (!bodyEl) return;

  stopPlayback();

  const src = escapeAttr(safe);
  if (kind === 'video') {
    bodyEl.innerHTML = `<video class="media-player-video" src="${src}" controls autoplay playsinline></video>`;
  } else if (kind === 'audio') {
    bodyEl.innerHTML = `<audio class="media-player-audio" src="${src}" controls autoplay></audio>`;
  } else {
    bodyEl.innerHTML = `<img class="media-player-image" src="${src}" alt="" />`;
  }

  overlay!.hidden = false;
  document.body.classList.add('media-player-open');
}

export function initMediaPlayer(): void {
  ensureOverlay();

  document.addEventListener('click', (e) => {
    const thumb = (e.target as HTMLElement).closest<HTMLElement>('.media-thumb');
    if (!thumb) return;

    e.preventDefault();
    const url = thumb.dataset.mediaSrc;
    const kind = thumb.dataset.mediaKind ?? 'image';
    if (!url) return;

    openMediaPlayer(url, kind);
  });
}
