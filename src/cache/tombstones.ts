import { readLocalStorage, writeLocalStorage } from './local-store';

const STORAGE_KEY = 'aitherboard2_tombstones';

let cached: Set<string> | null = null;

function loadTombstones(): Set<string> {
  if (cached) return cached;
  const raw = readLocalStorage(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        cached = new Set(parsed.filter((id): id is string => typeof id === 'string' && id.length > 0));
        return cached;
      }
    } catch {
      // ignore
    }
  }
  cached = new Set();
  return cached;
}

function persistTombstones(): void {
  writeLocalStorage(STORAGE_KEY, JSON.stringify([...loadTombstones()]));
}

export function isTombstoned(id: string): boolean {
  return loadTombstones().has(id);
}

export function addTombstones(ids: Iterable<string>): void {
  const set = loadTombstones();
  let changed = false;
  for (const id of ids) {
    if (!id || set.has(id)) continue;
    set.add(id);
    changed = true;
  }
  if (changed) persistTombstones();
}

export function allTombstoneIds(): string[] {
  return [...loadTombstones()];
}
