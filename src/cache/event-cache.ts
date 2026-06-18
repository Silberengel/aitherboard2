import { openDB, type IDBPDatabase } from 'idb';
import type { Event } from 'nostr-tools';
import { isTombstoned } from './tombstones';
import { CACHE_MAX_AGE_MS, CACHE_MAX_EVENTS, KIND, type CachedEventRecord } from '../types';
import { reactionTargetId } from '../nostr/votes';

const DB_NAME = 'aitherboard2';
const DB_VERSION = 1;
const STORE = 'events';

interface EventDB {
  events: {
    key: string;
    value: CachedEventRecord;
    indexes: { lastAccessed: number; cachedAt: number; kind: number };
  };
}

/** In-memory LRU backed by IndexedDB. Evicts by age (~6mo) and max count. */
export class EventCache {
  private db: IDBPDatabase<EventDB> | null = null;
  private order: string[] = [];
  private records = new Map<string, CachedEventRecord>();
  private kindIndex = new Map<number, Set<string>>();
  private ready: Promise<void>;

  constructor() {
    this.ready = this.init();
  }

  private indexAdd(id: string, kind: number): void {
    let set = this.kindIndex.get(kind);
    if (!set) {
      set = new Set();
      this.kindIndex.set(kind, set);
    }
    set.add(id);
  }

  private indexRemove(id: string, kind: number): void {
    this.kindIndex.get(kind)?.delete(id);
  }

  private async init(): Promise<void> {
    this.db = await openDB<EventDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('lastAccessed', 'lastAccessed');
          store.createIndex('cachedAt', 'cachedAt');
          store.createIndex('kind', 'event.kind');
        }
      },
    });

    const now = Date.now();
    const tx = this.db.transaction(STORE, 'readonly');
    const all = await tx.store.getAll();

    const toEvict = all
      .filter(
        (r) =>
          now - r.cachedAt > CACHE_MAX_AGE_MS ||
          r.event.kind === KIND.EVENT_DELETION ||
          isTombstoned(r.id),
      )
      .map((r) => r.id);

    for (const record of all) {
      if (now - record.cachedAt > CACHE_MAX_AGE_MS) continue;
      if (record.event.kind === KIND.EVENT_DELETION) continue;
      if (isTombstoned(record.id)) continue;
      this.records.set(record.id, record);
      this.order.push(record.id);
      this.indexAdd(record.id, record.event.kind);
    }

    this.order.sort((a, b) => {
      const ra = this.records.get(a)!;
      const rb = this.records.get(b)!;
      return ra.lastAccessed - rb.lastAccessed;
    });

    await this.persistEvictions(toEvict);
    this.enforceLimit();
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  get(id: string): Event | undefined {
    if (isTombstoned(id)) return undefined;
    const record = this.records.get(id);
    if (!record) return undefined;

    record.lastAccessed = Date.now();
    this.touch(id);
    void this.db?.put(STORE, record);
    return record.event;
  }

  getMany(ids: string[]): Event[] {
    return ids.map((id) => this.get(id)).filter((e): e is Event => e !== undefined);
  }

  getByKind(kind: number): Event[] {
    const ids = this.kindIndex.get(kind);
    if (!ids || ids.size === 0) return [];

    const out: Event[] = [];
    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const event = this.records.get(id)?.event;
      if (event) out.push(event);
    }
    return out.sort((a, b) => b.created_at - a.created_at);
  }

  idsByAuthorKind(pubkey: string, kind: number): string[] {
    const out: string[] = [];
    for (const [id, record] of this.records.entries()) {
      if (isTombstoned(id)) continue;
      if (record.event.pubkey === pubkey && record.event.kind === kind) out.push(id);
    }
    return out;
  }

  getCommentsForThread(threadId: string): Event[] {
    const out: Event[] = [];
    const ids = this.kindIndex.get(KIND.COMMENT);
    if (!ids) return out;

    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const e = this.records.get(id)?.event;
      if (!e) continue;
      const root = e.tags.find((t) => t[0] === 'E' && t[1]);
      if (root?.[1] === threadId) out.push(e);
    }
    return out.sort((a, b) => a.created_at - b.created_at);
  }

  getReactionsForTargets(targetIds: Set<string>): Event[] {
    const ids = this.kindIndex.get(KIND.REACTION);
    if (!ids) return [];

    const out: Event[] = [];
    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const e = this.records.get(id)?.event;
      if (e && reactionTargetId(e, targetIds)) out.push(e);
    }
    return out;
  }

  put(event: Event): void {
    if (event.kind === KIND.EVENT_DELETION || isTombstoned(event.id)) return;

    const now = Date.now();
    const existing = this.records.get(event.id);
    if (existing && existing.event.kind !== event.kind) {
      this.indexRemove(event.id, existing.event.kind);
    }

    const record: CachedEventRecord = existing
      ? { ...existing, event, lastAccessed: now }
      : { id: event.id, event, cachedAt: now, lastAccessed: now };

    this.records.set(event.id, record);
    this.indexAdd(event.id, event.kind);
    this.touch(event.id);
    void this.db?.put(STORE, record);
    this.enforceLimit();
  }

  putMany(events: Event[]): void {
    for (const event of events) this.put(event);
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  peek(id: string): Event | undefined {
    if (isTombstoned(id)) return undefined;
    return this.records.get(id)?.event;
  }

  delete(id: string): boolean {
    const record = this.records.get(id);
    if (!record) return false;
    this.records.delete(id);
    this.indexRemove(id, record.event.kind);
    const idx = this.order.indexOf(id);
    if (idx >= 0) this.order.splice(idx, 1);
    void this.db?.delete(STORE, id);
    return true;
  }

  deleteByAuthorKind(pubkey: string, kind: number): number {
    let removed = 0;
    for (const [id, record] of [...this.records.entries()]) {
      if (record.event.pubkey === pubkey && record.event.kind === kind) {
        if (this.delete(id)) removed++;
      }
    }
    return removed;
  }

  size(): number {
    return this.records.size;
  }

  private touch(id: string): void {
    const idx = this.order.indexOf(id);
    if (idx >= 0) this.order.splice(idx, 1);
    this.order.push(id);
  }

  private enforceLimit(): void {
    while (this.order.length > CACHE_MAX_EVENTS) {
      const evictId = this.order.shift();
      if (!evictId) break;
      const record = this.records.get(evictId);
      if (record) this.indexRemove(evictId, record.event.kind);
      this.records.delete(evictId);
      void this.db?.delete(STORE, evictId);
    }
  }

  private async persistEvictions(ids: string[]): Promise<void> {
    if (!this.db || ids.length === 0) return;
    const tx = this.db.transaction(STORE, 'readwrite');
    await Promise.all(ids.map((id) => tx.store.delete(id)));
    await tx.done;
  }
}

export const eventCache = new EventCache();
