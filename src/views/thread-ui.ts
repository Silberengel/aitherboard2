const HIGHLIGHT_MS = 2500;

let scrollHideBound = false;

function bindScrollHideOnce(): void {
  if (scrollHideBound) return;
  scrollHideBound = true;
  window.addEventListener('scroll', hidePreview, { passive: true, capture: true });
}

function postEl(root: ParentNode, id: string): HTMLElement | null {
  return root.querySelector(`#post-${CSS.escape(id)}`);
}

function clearHighlights(root: ParentNode): void {
  root.querySelectorAll('.post-highlight').forEach((el) => el.classList.remove('post-highlight'));
}

function getPreviewEl(): HTMLElement {
  let preview = document.getElementById('post-ref-preview');
  if (!preview) {
    preview = document.createElement('div');
    preview.id = 'post-ref-preview';
    preview.className = 'post-ref-preview';
    preview.hidden = true;
    document.body.appendChild(preview);
  }
  return preview;
}

function hidePreview(): void {
  const preview = document.getElementById('post-ref-preview');
  if (!preview) return;
  preview.hidden = true;
  preview.replaceChildren();
}

function positionPreview(preview: HTMLElement, anchor: HTMLElement): void {
  const margin = 8;
  const rect = anchor.getBoundingClientRect();
  preview.style.visibility = 'hidden';
  preview.hidden = false;

  const previewRect = preview.getBoundingClientRect();
  let left = rect.left;
  let top = rect.bottom + margin;

  if (left + previewRect.width > window.innerWidth - margin) {
    left = window.innerWidth - previewRect.width - margin;
  }
  if (left < margin) left = margin;

  if (top + previewRect.height > window.innerHeight - margin) {
    top = rect.top - previewRect.height - margin;
  }
  if (top < margin) top = margin;

  preview.style.left = `${left}px`;
  preview.style.top = `${top}px`;
  preview.style.visibility = 'visible';
}

function showPreview(root: ParentNode, link: HTMLElement, postId: string): void {
  const post = postEl(root, postId);
  if (!post) return;

  const preview = getPreviewEl();
  preview.replaceChildren();

  const meta = post.querySelector('.post-meta');
  const title = post.querySelector('.post-title');
  const body = post.querySelector('.post-body');

  if (meta) preview.appendChild(meta.cloneNode(true));
  if (title) preview.appendChild(title.cloneNode(true));
  if (body) preview.appendChild(body.cloneNode(true));

  positionPreview(preview, link);
}

export function bindThreadInteractions(root: ParentNode): void {
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverTarget: HTMLElement | null = null;
  let pinnedTarget: HTMLElement | null = null;

  const flashPost = (id: string): void => {
    hidePreview();

    const el = postEl(root, id);
    if (!el) return;

    if (hoverTarget && hoverTarget !== el) {
      hoverTarget.classList.remove('post-highlight');
      hoverTarget = null;
    }

    clearHighlights(root);
    el.classList.add('post-highlight');
    pinnedTarget = el;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      pinnedTarget?.classList.remove('post-highlight');
      pinnedTarget = null;
      highlightTimer = null;
    }, HIGHLIGHT_MS);
  };

  const setHoverHighlight = (id: string | null): void => {
    if (hoverTarget && hoverTarget !== pinnedTarget) {
      hoverTarget.classList.remove('post-highlight');
      hoverTarget = null;
    }
    if (!id) return;

    const el = postEl(root, id);
    if (!el || el === pinnedTarget) return;

    el.classList.add('post-highlight');
    hoverTarget = el;
  };

  const clearHover = (): void => {
    hidePreview();
    if (hoverTarget && hoverTarget !== pinnedTarget) {
      hoverTarget.classList.remove('post-highlight');
      hoverTarget = null;
    }
  };

  root.querySelectorAll<HTMLAnchorElement>('[data-post-ref]').forEach((link) => {
    const id = link.dataset.postRef;
    if (!id) return;

    link.addEventListener('click', (e) => {
      e.preventDefault();
      flashPost(id);
    });

    link.addEventListener('mouseenter', () => {
      setHoverHighlight(id);
      showPreview(root, link, id);
    });

    link.addEventListener('mouseleave', clearHover);
  });

  bindScrollHideOnce();
}
