export interface CacheEntry<T> {
  value: T;
  etag?: string;
  expiresAt: number;
}

/**
 * Simple in-memory LRU cache with TTL and optional ETag storage
 * for conditional HTTP requests (`If-None-Match` -> `304 Not Modified`).
 */
export class LruCache<T = unknown> {
  private readonly store = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly maxEntries: number = 500,
    private readonly now: () => number = () => Date.now()
  ) {}

  get(key: string): CacheEntry<T> | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  getFresh(key: string): T | undefined {
    const entry = this.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.now() > entry.expiresAt) {
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number, etag?: string): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    const entry: CacheEntry<T> = {
      value,
      expiresAt: this.now() + ttlMs,
    };
    if (etag !== undefined) {
      entry.etag = etag;
    }
    this.store.set(key, entry);
  }

  touch(key: string, ttlMs: number): void {
    const entry = this.store.get(key);
    if (entry) {
      entry.expiresAt = this.now() + ttlMs;
    }
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
