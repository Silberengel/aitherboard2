import { searchMentionCandidates, type MentionCandidate } from '../nostr/mention-search';
import { escapeHtml } from '../types';

type ActiveMention = {
  start: number;
  query: string;
};

function getActiveMention(textarea: HTMLTextAreaElement): ActiveMention | null {
  const pos = textarea.selectionStart ?? 0;
  const before = textarea.value.slice(0, pos);
  const match = before.match(/@([a-zA-Z0-9_.@+-]*)$/);
  if (!match) return null;
  return { start: pos - match[0].length, query: match[1] ?? '' };
}

function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): T {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return ((...args: Parameters<T>) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  }) as T;
}

export function bindMentionAutocomplete(textarea: HTMLTextAreaElement): void {
  const field = textarea.closest('.form-row') ?? textarea.parentElement;
  if (!field) return;
  field.classList.add('mention-field');

  const dropdown = document.createElement('div');
  dropdown.className = 'mention-suggestions';
  dropdown.hidden = true;
  dropdown.setAttribute('role', 'listbox');
  field.appendChild(dropdown);

  let candidates: MentionCandidate[] = [];
  let activeIndex = 0;
  let searchGen = 0;

  function hide(): void {
    dropdown.hidden = true;
    dropdown.innerHTML = '';
    candidates = [];
    activeIndex = 0;
  }

  function renderList(): void {
    if (candidates.length === 0) {
      dropdown.innerHTML = '<div class="mention-suggestion empty">No matches</div>';
      dropdown.hidden = false;
      return;
    }

    dropdown.innerHTML = candidates
      .map(
        (c, i) => `
      <button
        type="button"
        class="mention-suggestion${i === activeIndex ? ' active' : ''}"
        data-index="${i}"
        role="option"
        aria-selected="${i === activeIndex}"
      >
        <span class="mention-suggestion-label">${escapeHtml(c.label)}</span>
        <span class="mention-suggestion-detail">${escapeHtml(c.detail)}</span>
      </button>
    `,
      )
      .join('');
    dropdown.hidden = false;
  }

  function selectCandidate(candidate: MentionCandidate): void {
    const active = getActiveMention(textarea);
    if (!active) return;

    const pos = textarea.selectionStart ?? active.start + active.query.length + 1;
    const before = textarea.value.slice(0, active.start);
    const after = textarea.value.slice(pos);
    const insertion = `nostr:${candidate.npub} `;

    textarea.value = before + insertion + after;
    const newPos = before.length + insertion.length;
    textarea.selectionStart = newPos;
    textarea.selectionEnd = newPos;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    hide();
    textarea.focus();
  }

  async function runSearch(): Promise<void> {
    const active = getActiveMention(textarea);
    if (!active || active.query.length === 0) {
      hide();
      return;
    }

    const gen = ++searchGen;
    dropdown.hidden = false;
    dropdown.innerHTML = '<div class="mention-suggestion empty">Searching…</div>';

    const results = await searchMentionCandidates(active.query);
    if (gen !== searchGen) return;

    candidates = results;
    activeIndex = 0;
    renderList();
  }

  const debouncedSearch = debounce(() => {
    void runSearch();
  }, 250);

  textarea.addEventListener('input', () => {
    const active = getActiveMention(textarea);
    if (!active) {
      hide();
      return;
    }
    debouncedSearch();
  });

  textarea.addEventListener('keydown', (e) => {
    if (dropdown.hidden || candidates.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % candidates.length;
      renderList();
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + candidates.length) % candidates.length;
      renderList();
      return;
    }

    if (e.key === 'Enter' && !dropdown.hidden && candidates.length > 0) {
      e.preventDefault();
      selectCandidate(candidates[activeIndex]!);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }
  });

  textarea.addEventListener('blur', () => {
    setTimeout(hide, 150);
  });

  dropdown.addEventListener('mousedown', (e) => {
    e.preventDefault();
  });

  dropdown.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-index]');
    if (!btn) return;
    const index = Number(btn.dataset.index);
    const candidate = candidates[index];
    if (candidate) selectCandidate(candidate);
  });
}
