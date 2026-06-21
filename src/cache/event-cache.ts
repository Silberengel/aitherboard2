import { openDB, type IDBPDatabase } from 'idb';
import type { Event } from 'nostr-tools';
import {
  kindLabel,
  logCacheRead,
  logCacheWrite,
  logLocalRead,
  logLocalWrite,
  summarizeKindCounts,
} from '../log/io-log';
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
  private orderIndex = new Map<string, number>();
  private records = new Map<string, CachedEventRecord>();
  private kindIndex = new Map<number, Set<string>>();
  /** Latest event id per author for each kind (e.g. kind-0 profiles). */
  private latestByAuthorKind = new Map<number, Map<string, string>>();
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

  private indexRemove(id: string, kind: number, pubkey: string): void {
    this.kindIndex.get(kind)?.delete(id);
    this.removeAuthorIndex(id, kind, pubkey);
  }

  private updateAuthorIndex(event: Event): void {
    let byPubkey = this.latestByAuthorKind.get(event.kind);
    if (!byPubkey) {
      byPubkey = new Map();
      this.latestByAuthorKind.set(event.kind, byPubkey);
    }
    const prevId = byPubkey.get(event.pubkey);
    if (prevId && prevId !== event.id) {
      const prev = this.records.get(prevId);
      if (prev && prev.event.created_at > event.created_at) return;
    }
    byPubkey.set(event.pubkey, event.id);
  }

  private removeAuthorIndex(id: string, kind: number, pubkey: string): void {
    const byPubkey = this.latestByAuthorKind.get(kind);
    if (byPubkey?.get(pubkey) !== id) return;
    byPubkey.delete(pubkey);
    let latestId: string | undefined;
    let latestAt = 0;
    for (const eid of this.kindIndex.get(kind) ?? []) {
      const rec = this.records.get(eid);
      if (!rec || rec.event.pubkey !== pubkey) continue;
      if (rec.event.created_at >= latestAt) {
        latestAt = rec.event.created_at;
        latestId = eid;
      }
    }
    if (latestId) byPubkey.set(pubkey, latestId);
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
      this.orderIndex.set(record.id, this.order.length - 1);
      this.indexAdd(record.id, record.event.kind);
      this.updateAuthorIndex(record.event);
    }

    this.order.sort((a, b) => {
      const ra = this.records.get(a)!;
      const rb = this.records.get(b)!;
      return ra.lastAccessed - rb.lastAccessed;
    });
    this.orderIndex.clear();
    for (let i = 0; i < this.order.length; i++) {
      this.orderIndex.set(this.order[i]!, i);
    }

    await this.persistEvictions(toEvict);
    this.enforceLimit();

    logLocalRead('IndexedDB', DB_NAME, `loaded ${this.records.size} events (${STORE}), evicted ${toEvict.length} stale`);
  }

  async whenReady(): Promise<void> {
    await this.ready;
  }

  getLatestByAuthors(kind: number, pubkeys: Iterable<string>): Map<string, Event> {
    const byPubkey = this.latestByAuthorKind.get(kind);
    const out = new Map<string, Event>();
    if (!byPubkey) {
      logCacheRead('getLatestByAuthors', { kind: kindLabel(kind), requested: 0, hits: 0 });
      return out;
    }
    let requested = 0;
    for (const pk of pubkeys) {
      requested++;
      const id = byPubkey.get(pk);
      if (!id || isTombstoned(id)) continue;
      const event = this.records.get(id)?.event;
      if (event) out.set(pk, event);
    }
    logCacheRead('getLatestByAuthors', { kind: kindLabel(kind), requested, hits: out.size });
    return out;
  }

  get(id: string): Event | undefined {
    const record = this.touchAccess(id);
    logCacheRead('get', { id: id.slice(0, 8), hit: !!record, kind: record ? kindLabel(record.event.kind) : null });
    if (!record) return undefined;
    void this.db?.put(STORE, record);
    return record.event;
  }

  getMany(ids: string[]): Event[] {
    const touched: CachedEventRecord[] = [];
    const out: Event[] = [];

    for (const id of ids) {
      const record = this.touchAccess(id);
      if (!record) continue;
      touched.push(record);
      out.push(record.event);
    }

    logCacheRead('getMany', { requested: ids.length, hits: out.length, result: summarizeKindCounts(out) });
    void this.persistRecords(touched);
    return out;
  }

  getByKind(kind: number): Event[] {
    const ids = this.kindIndex.get(kind);
    if (!ids || ids.size === 0) {
      logCacheRead('getByKind', { kind: kindLabel(kind), count: 0 });
      return [];
    }

    const out: Event[] = [];
    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const event = this.records.get(id)?.event;
      if (event) out.push(event);
    }
    out.sort((a, b) => b.created_at - a.created_at);
    logCacheRead('getByKind', { kind: kindLabel(kind), count: out.length });
    return out;
  }

  idsByAuthorKind(pubkey: string, kind: number): string[] {
    const out: string[] = [];
    for (const [id, record] of this.records.entries()) {
      if (isTombstoned(id)) continue;
      if (record.event.pubkey === pubkey && record.event.kind === kind) out.push(id);
    }
    logCacheRead('idsByAuthorKind', { kind: kindLabel(kind), pubkey: pubkey.slice(0, 8), count: out.length });
    return out;
  }

  getCommentsForThread(threadId: string): Event[] {
    const out: Event[] = [];
    const ids = this.kindIndex.get(KIND.COMMENT);
    if (!ids) {
      logCacheRead('getCommentsForThread', { threadId: threadId.slice(0, 8), count: 0 });
      return out;
    }

    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const e = this.records.get(id)?.event;
      if (!e) continue;
      const root = e.tags.find((t) => t[0] === 'E' && t[1]);
      if (root?.[1] === threadId) out.push(e);
    }
    out.sort((a, b) => a.created_at - b.created_at);
    logCacheRead('getCommentsForThread', { threadId: threadId.slice(0, 8), count: out.length });
    return out;
  }

  getReactionsForTargets(targetIds: Set<string>): Event[] {
    const ids = this.kindIndex.get(KIND.REACTION);
    if (!ids) {
      logCacheRead('getReactionsForTargets', { targets: targetIds.size, count: 0 });
      return [];
    }

    const out: Event[] = [];
    for (const id of ids) {
      if (isTombstoned(id)) continue;
      const e = this.records.get(id)?.event;
      if (e && reactionTargetId(e, targetIds)) out.push(e);
    }
    logCacheRead('getReactionsForTargets', { targets: targetIds.size, count: out.length });
    return out;
  }

  put(event: Event): void {
    this.putOne(event);
    logCacheWrite('put', { id: event.id.slice(0, 8), kind: kindLabel(event.kind) });
  }

  private putOne(event: Event): void {
    if (event.kind === KIND.EVENT_DELETION || isTombstoned(event.id)) return;

    const now = Date.now();
    const existing = this.records.get(event.id);
    if (existing && existing.event.kind !== event.kind) {
      this.indexRemove(event.id, existing.event.kind, existing.event.pubkey);
    }

    const record: CachedEventRecord = existing
      ? { ...existing, event, lastAccessed: now }
      : { id: event.id, event, cachedAt: now, lastAccessed: now };

    this.records.set(event.id, record);
    this.indexAdd(event.id, event.kind);
    this.updateAuthorIndex(event);
    this.touch(event.id);
    void this.db?.put(STORE, record);
    this.enforceLimit();
  }

  putMany(events: Event[]): void {
    if (events.length === 0) return;
    for (const event of events) this.putOne(event);
    logCacheWrite('putMany', { result: summarizeKindCounts(events) });
  }

  has(id: string): boolean {
    const hit = this.records.has(id);
    logCacheRead('has', { id: id.slice(0, 8), hit });
    return hit;
  }

  peek(id: string): Event | undefined {
    if (isTombstoned(id)) {
      logCacheRead('peek', { id: id.slice(0, 8), hit: false, tombstoned: true });
      return undefined;
    }
    const event = this.records.get(id)?.event;
    logCacheRead('peek', { id: id.slice(0, 8), hit: !!event, kind: event ? kindLabel(event.kind) : null });
    return event;
  }

  delete(id: string): boolean {
    const record = this.records.get(id);
    if (!record) return false;
    this.records.delete(id);
    this.indexRemove(id, record.event.kind, record.event.pubkey);
    const idx = this.orderIndex.get(id);
    if (idx !== undefined) {
      this.order.splice(idx, 1);
      this.orderIndex.delete(id);
      for (let i = idx; i < this.order.length; i++) {
        this.orderIndex.set(this.order[i]!, i);
      }
    }
    void this.db?.delete(STORE, id);
    logCacheWrite('delete', { id: id.slice(0, 8), kind: kindLabel(record.event.kind) });
    return true;
  }

  deleteByAuthorKind(pubkey: string, kind: number): number {
    let removed = 0;
    for (const [id, record] of [...this.records.entries()]) {
      if (record.event.pubkey === pubkey && record.event.kind === kind) {
        if (this.delete(id)) removed++;
      }
    }
    if (removed > 0) {
      logCacheWrite('deleteByAuthorKind', { pubkey: pubkey.slice(0, 8), kind: kindLabel(kind), count: removed });
    }
    return removed;
  }

  size(): number {
    return this.records.size;
  }

  private touchAccess(id: string): CachedEventRecord | undefined {
    if (isTombstoned(id)) return undefined;
    const record = this.records.get(id);
    if (!record) return undefined;
    record.lastAccessed = Date.now();
    this.touch(id);
    return record;
  }

  private async persistRecords(records: CachedEventRecord[]): Promise<void> {
    if (!this.db || records.length === 0) return;
    const tx = this.db.transaction(STORE, 'readwrite');
    await Promise.all(records.map((record) => tx.store.put(record)));
    await tx.done;
    logLocalWrite('IndexedDB', `${DB_NAME}/${STORE}`, `persist ${records.length} access touch${records.length === 1 ? '' : 'es'}`);
  }

  private touch(id: string): void {
    const idx = this.orderIndex.get(id);
    if (idx === undefined) return;
    if (idx === this.order.length - 1) return;
    this.order.splice(idx, 1);
    for (let i = idx; i < this.order.length; i++) {
      this.orderIndex.set(this.order[i]!, i);
    }
    this.order.push(id);
    this.orderIndex.set(id, this.order.length - 1);
  }

  private enforceLimit(): void {
    let evicted = 0;
    while (this.order.length > CACHE_MAX_EVENTS) {
      const evictId = this.order.shift();
      if (!evictId) break;
      this.orderIndex.delete(evictId);
      for (let i = 0; i < this.order.length; i++) {
        this.orderIndex.set(this.order[i]!, i);
      }
      const record = this.records.get(evictId);
      if (record) this.indexRemove(evictId, record.event.kind, record.event.pubkey);
      this.records.delete(evictId);
      void this.db?.delete(STORE, evictId);
      evicted++;
    }
    if (evicted > 0) {
      logCacheWrite('evict', { reason: 'max-count', count: evicted });
    }
  }

  private async persistEvictions(ids: string[]): Promise<void> {
    if (!this.db || ids.length === 0) return;
    const tx = this.db.transaction(STORE, 'readwrite');
    await Promise.all(ids.map((id) => tx.store.delete(id)));
    await tx.done;
    logLocalWrite('IndexedDB', `${DB_NAME}/${STORE}`, `delete ${ids.length} evicted record${ids.length === 1 ? '' : 's'}`);
  }
}

export const eventCache = new EventCache();
