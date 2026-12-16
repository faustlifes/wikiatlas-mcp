export interface CacheEntry<T> {
  value: T;
  etag?: string;
  expiresAt: number;
  bytes: number;
}

/**
 * In-memory LRU cache bounded by both entry count and total byte size,
 * with TTL and optional ETag storage for conditional HTTP requests (`304 Not Modified`).
 */
export class LruCache<T = string> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries: number = 250,
    private readonly maxBytes: number = 32 * 1024 * 1024,
    private readonly now: () => number = () => Date.now(),
    private readonly measureBytes: (value: T) => number = (value) =>
      typeof value === "string" ? Buffer.byteLength(value, "utf8") : 256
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
    const bytes = this.measureBytes(value);
    // Do not evict the entire cache for a single oversized payload
    if (bytes > this.maxBytes) {
      return;
    }

    const existing = this.store.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.store.delete(key);
    }

    while (
      this.store.size > 0 &&
      (this.store.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes)
    ) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.store.get(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.bytes;
      }
      this.store.delete(oldestKey);
    }

    const entry: CacheEntry<T> = {
      value,
      expiresAt: this.now() + ttlMs,
      bytes,
    };
    if (etag !== undefined) {
      entry.etag = etag;
    }
    this.store.set(key, entry);
    this.totalBytes += bytes;
  }

  touch(key: string, ttlMs: number): void {
    const entry = this.store.get(key);
    if (entry) {
      entry.expiresAt = this.now() + ttlMs;
    }
  }

  clear(): void {
    this.store.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.store.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }
}
