import { nip19 } from 'nostr-tools';
import { escapeHtml } from '../types';

const COPY_ICON = `<svg class="icon-copy" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1Zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2Zm0 16H8V7h11v14Z"/></svg>`;

export function encodeNevent(eventId: string): string {
  return nip19.neventEncode({ id: eventId });
}

export function copyNeventButtonHtml(eventId: string): string {
  return `<button type="button" class="copy-nevent-btn" data-copy-nevent="${escapeHtml(eventId)}" title="Copy nevent" aria-label="Copy nevent">${COPY_ICON}</button>`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

export function bindCopyNeventButtons(root: ParentNode): void {
  const host = root as HTMLElement;
  if (host.dataset.copyNeventBound === '1') return;
  host.dataset.copyNeventBound = '1';

  host.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-copy-nevent]');
    if (!btn || !host.contains(btn)) return;

    e.preventDefault();
    e.stopPropagation();

    void (async () => {
      const id = btn.dataset.copyNevent;
      if (!id) return;

      let nevent: string;
      try {
        nevent = encodeNevent(id);
      } catch {
        btn.title = 'Copy failed';
        return;
      }

      const ok = await copyText(nevent);
      const prevTitle = btn.title;
      btn.title = ok ? 'Copied!' : 'Copy failed';
      btn.classList.toggle('copy-nevent-btn-copied', ok);
      window.setTimeout(() => {
        btn.title = prevTitle;
        btn.classList.remove('copy-nevent-btn-copied');
      }, 1500);
    })();
  });
}
