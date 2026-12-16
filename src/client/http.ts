import { LruCache } from "./cache.js";
import type { ClientConfig } from "./config.js";

export type FetchFn = typeof fetch;

export class WikimediaHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string
  ) {
    super(message);
    this.name = "WikimediaHttpError";
  }
}

class TokenBucketLimiter {
  private tokens: number;
  private lastRefillMs: number;
  private readonly refillPerMs: number;

  constructor(
    private readonly capacity: number,
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
  ) {
    if (!Number.isFinite(capacity) || capacity <= 0) {
      throw new Error(`TokenBucketLimiter capacity must be a finite positive number, got ${capacity}`);
    }
    this.tokens = capacity;
    this.lastRefillMs = now();
    this.refillPerMs = capacity / 60_000;
  }

  async acquire(): Promise<void> {
    while (true) {
      const current = this.now();
      const elapsed = Math.max(0, current - this.lastRefillMs);
      if (elapsed > 0) {
        this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
        this.lastRefillMs = current;
      }
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const waitMs = Math.ceil((1 - this.tokens) / this.refillPerMs);
      await this.sleep(Math.min(waitMs, 2_000));
    }
  }
}

export interface HttpRequestOptions {
  ttlMs?: number;
  accept?: string;
  skipCache?: boolean;
  maxRetries?: number;
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number = Date.now(),
  maxMs: number = 10_000
): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, maxMs);
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - nowMs), maxMs);
  }
  return undefined;
}

export class WikimediaHttpClient {
  private readonly cache: LruCache<string>;
  private readonly limiter: TokenBucketLimiter;

  constructor(
    private readonly config: ClientConfig,
    private readonly fetchFn: FetchFn = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms))
  ) {
    this.cache = new LruCache<string>(config.cacheMaxEntries, config.cacheMaxBytes);
    this.limiter = new TokenBucketLimiter(config.maxRequestsPerMinute, Date.now, sleep);
  }

  async getText(url: string, options: HttpRequestOptions = {}): Promise<string> {
    const ttlMs = options.ttlMs ?? this.config.defaultCacheTtlMs;
    const maxRetries = options.maxRetries ?? 3;
    const cacheKey = `${options.accept ?? "*"}::${url}`;

    if (!options.skipCache) {
      const fresh = this.cache.getFresh(cacheKey);
      if (fresh !== undefined) {
        return fresh;
      }
    }

    const staleEntry = !options.skipCache ? this.cache.get(cacheKey) : undefined;
    const headers: Record<string, string> = {
      "User-Agent": this.config.userAgent,
      "Api-User-Agent": this.config.userAgent,
      Accept: options.accept ?? "application/json",
    };
    if (staleEntry?.etag) {
      headers["If-None-Match"] = staleEntry.etag;
    }

    let attempt = 0;
    let totalRetryWaitMs = 0;

    while (true) {
      await this.limiter.acquire();

      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        });
      } catch (error: unknown) {
        const remainingBudget = this.config.maxTotalRetryWaitMs - totalRetryWaitMs;
        if (attempt < maxRetries && remainingBudget > 0) {
          attempt += 1;
          const backoffMs = Math.min(500 * 2 ** (attempt - 1), remainingBudget);
          totalRetryWaitMs += backoffMs;
          await this.sleep(backoffMs);
          continue;
        }
        throw error;
      }

      if (response.status === 304 && staleEntry) {
        await response.body?.cancel().catch(() => {});
        this.cache.touch(cacheKey, ttlMs);
        return staleEntry.value;
      }

      if (response.ok) {
        const text = await response.text();
        if (!options.skipCache && ttlMs > 0) {
          const etag = response.headers.get("etag") ?? undefined;
          this.cache.set(cacheKey, text, ttlMs, etag);
        }
        return text;
      }

      const retryable = response.status === 429 || (response.status >= 500 && response.status < 600);
      const remainingBudget = this.config.maxTotalRetryWaitMs - totalRetryWaitMs;
      if (retryable && attempt < maxRetries && remainingBudget > 0) {
        await response.body?.cancel().catch(() => {});
        attempt += 1;
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get("retry-after"),
          Date.now(),
          remainingBudget
        );
        const backoffMs = Math.min(retryAfterMs ?? 500 * 2 ** (attempt - 1), remainingBudget);
        totalRetryWaitMs += backoffMs;
        await this.sleep(backoffMs);
        continue;
      }

      const bodySnippet = (await response.text()).slice(0, 300);
      throw new WikimediaHttpError(
        `Wikimedia API request failed (${response.status} ${response.statusText}): ${bodySnippet}`,
        response.status,
        url
      );
    }
  }

  async getJson<T>(url: string, options: HttpRequestOptions = {}): Promise<T> {
    const raw = await this.getText(url, {
      ...options,
      accept: options.accept ?? "application/json",
    });
    return JSON.parse(raw) as T;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
