import { readLocalStorage, writeLocalStorage } from './local-store';

const STORAGE_KEY = 'aitherboard2_read_state';
const SYNC_INTERVAL_MS = 10 * 60 * 1000;

type ReadStateStore = Record<string, number>;

type ReadStateListener = () => void;
const readStateListeners = new Set<ReadStateListener>();

let activePubkey: string | null = null;
let highlightSince: number | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;

function notifyReadStateChange(): void {
  for (const listener of readStateListeners) listener();
}

function toActivityMs(activityAt: number): number {
  return activityAt > 1e12 ? activityAt : activityAt * 1000;
}

function loadStore(): ReadStateStore {
  const raw = readLocalStorage(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const store: ReadStateStore = {};
    for (const [pubkey, val] of Object.entries(parsed)) {
      if (typeof val === 'number') {
        store[pubkey] = val;
      } else if (val && typeof val === 'object' && typeof (val as { lastSeenAt?: unknown }).lastSeenAt === 'number') {
        store[pubkey] = (val as { lastSeenAt: number }).lastSeenAt;
      }
    }
    return store;
  } catch {
    return {};
  }
}

function saveStore(store: ReadStateStore): void {
  writeLocalStorage(STORAGE_KEY, JSON.stringify(store));
}

function loadLastSeenAt(pubkey: string): number | null {
  return loadStore()[pubkey] ?? null;
}

function persistLastSeenAt(pubkey: string, lastSeenAt: number): void {
  const store = loadStore();
  store[pubkey] = lastSeenAt;
  saveStore(store);
}

function stopReadStateSync(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

/** Load prior last-seen baseline, then persist current time for the next session. */
export function initReadStateForPubkey(pubkey: string): void {
  stopReadStateSync();
  activePubkey = pubkey;

  highlightSince = loadLastSeenAt(pubkey);
  persistLastSeenAt(pubkey, Date.now());

  syncTimer = setInterval(() => {
    if (activePubkey) persistLastSeenAt(activePubkey, Date.now());
  }, SYNC_INTERVAL_MS);
}

export function onReadStateChange(listener: ReadStateListener): () => void {
  readStateListeners.add(listener);
  return () => readStateListeners.delete(listener);
}

export function isUnread(activityAt: number): boolean {
  if (highlightSince === null) return false;
  return toActivityMs(activityAt) > highlightSince;
}

export function markReadUpTo(activityAt: number): void {
  const activityMs = toActivityMs(activityAt);
  if (highlightSince !== null && activityMs <= highlightSince) return;
  highlightSince = activityMs;
  if (activePubkey) persistLastSeenAt(activePubkey, activityMs);
  notifyReadStateChange();
}

export function markAllRead(): void {
  if (!activePubkey) return;
  const now = Date.now();
  highlightSince = now;
  persistLastSeenAt(activePubkey, now);
  notifyReadStateChange();
}

export function syncMarkAllReadButton(
  btn: HTMLButtonElement | null | undefined,
  root: ParentNode,
  unreadSelector: string,
): void {
  if (!btn) return;
  btn.hidden = root.querySelector(unreadSelector) === null;
}

export function bindUnreadDismissals(
  root: ParentNode,
  selector: string,
  markAllReadBtn?: HTMLButtonElement | null,
): void {
  root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    if (el.dataset.unreadBound) return;
    el.dataset.unreadBound = '1';
    el.addEventListener('click', () => {
      const raw = el.dataset.activityAt;
      if (!raw || !el.classList.contains('is-unread')) return;
      const activityAt = Number(raw);
      if (!Number.isFinite(activityAt)) return;
      markReadUpTo(activityAt);
      el.classList.remove('is-unread');
      root.querySelectorAll<HTMLElement>(`${selector}[data-activity-at]`).forEach((row) => {
        const at = Number(row.dataset.activityAt);
        if (Number.isFinite(at) && !isUnread(at)) row.classList.remove('is-unread');
      });
      syncMarkAllReadButton(markAllReadBtn, root, selector);
    });
  });
}
