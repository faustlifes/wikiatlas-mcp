import { describe, expect, it, vi } from "vitest";
import { LruCache } from "../src/client/cache.js";
import {
  buildUserAgent,
  loadConfig,
  normalizeLang,
  validateSingleTitle,
} from "../src/client/config.js";
import { parseRetryAfterMs, WikimediaHttpClient, WikimediaHttpError } from "../src/client/http.js";
import { stripHtmlTags } from "../src/client/wikimedia.js";

describe("config helpers", () => {
  it("normalizes valid Wikipedia language codes", () => {
    expect(normalizeLang("EN")).toBe("en");
    expect(normalizeLang("zh-yue")).toBe("zh-yue");
    expect(normalizeLang("simple")).toBe("simple");
    expect(normalizeLang(undefined, "uk")).toBe("uk");
  });

  it("rejects invalid or unsafe language codes", () => {
    expect(() => normalizeLang("en.evil.com")).toThrow();
    expect(() => normalizeLang("en/../../etc")).toThrow();
    expect(() => normalizeLang("a")).toThrow();
  });

  it("rejects invalid numeric environment variables at startup", () => {
    expect(() => loadConfig({ WIKIATLAS_MAX_RPM: "abc" })).toThrow(/WIKIATLAS_MAX_RPM/);
    expect(() => loadConfig({ WIKIATLAS_MAX_RPM: "0" })).toThrow(/WIKIATLAS_MAX_RPM/);
    expect(() => loadConfig({ WIKIATLAS_TIMEOUT_MS: "-5" })).toThrow(/WIKIATLAS_TIMEOUT_MS/);
    expect(() => loadConfig({ WIKIATLAS_CACHE_MAX_BYTES: "100" })).toThrow(/WIKIATLAS_CACHE_MAX_BYTES/);
  });

  it("rejects empty or pipe-containing single titles", () => {
    expect(validateSingleTitle("  Python  ")).toBe("Python");
    expect(() => validateSingleTitle("")).toThrow();
    expect(() => validateSingleTitle("Python|Rust")).toThrow(/pipe/);
  });

  it("builds a Wikimedia-compliant User-Agent header", () => {
    const ua = buildUserAgent({});
    expect(ua).toContain("wikiatlas-mcp/");
    expect(ua).toContain("https://github.com/faustlifes/wikiatlas-mcp");

    const custom = buildUserAgent({ WIKIATLAS_USER_AGENT: "MyBot/2.0 (me@example.com)" });
    expect(custom).toBe("MyBot/2.0 (me@example.com)");
  });

  it("decodes HTML entities in a single pass without double-decoding", () => {
    expect(stripHtmlTags("<b>a &amp;lt; b</b> &quot;ok&quot;")).toBe('a &lt; b "ok"');
  });
});

describe("LruCache", () => {
  it("evicts oldest entries by count and respects TTL", () => {
    let now = 1_000;
    const cache = new LruCache<string>(2, 1024, () => now);
    cache.set("a", "1", 500, '"etag-a"');
    cache.set("b", "2", 500);
    expect(cache.getFresh("a")).toBe("1");
    cache.set("c", "3", 500);

    expect(cache.get("b")).toBeUndefined();
    expect(cache.getFresh("a")).toBe("1");
    expect(cache.getFresh("c")).toBe("3");

    now = 2_000;
    expect(cache.getFresh("a")).toBeUndefined();
    expect(cache.get("a")?.etag).toBe('"etag-a"');
  });

  it("evicts entries to stay within maxBytes and skips oversized single payloads", () => {
    const cache = new LruCache<string>(100, 10);
    cache.set("k1", "12345", 5000);
    cache.set("k2", "67890", 5000);
    expect(cache.bytes).toBe(10);

    cache.set("k3", "abcde", 5000);
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.bytes).toBe(10);

    // Oversized payload should not wipe cache
    cache.set("huge", "0123456789abcdef", 5000);
    expect(cache.get("huge")).toBeUndefined();
    expect(cache.get("k2")).toBeDefined();
    expect(cache.get("k3")).toBeDefined();
  });
});

describe("WikimediaHttpClient", () => {
  it("sends compliant User-Agent, caches fresh hits, and handles 304 ETag revalidation", async () => {
    const config = loadConfig({ WIKIATLAS_CACHE_TTL_MS: "50" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { etag: '"v1"' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));

    const client = new WikimediaHttpClient(config, fetchMock, async () => {});
    const url = "https://en.wikipedia.org/w/api.php?action=query";

    const first = await client.getJson<{ ok: boolean }>(url, { ttlMs: 1 });
    expect(first).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await new Promise((r) => setTimeout(r, 10));
    const second = await client.getJson<{ ok: boolean }>(url, { ttlMs: 1000 });
    expect(second).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const secondInit = fetchMock.mock.calls[1]?.[1];
    const headers = secondInit?.headers as Record<string, string>;
    expect(headers["If-None-Match"]).toBe('"v1"');
    expect(headers["User-Agent"]).toContain("wikiatlas-mcp/");
  });

  it("retries on 429 honoring Retry-After, retries transient network errors, and caps total wait", async () => {
    const config = loadConfig({ WIKIATLAS_MAX_RETRY_WAIT_MS: "3000" });
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("network reset"))
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "retry-after": "2" } })
      )
      .mockResolvedValueOnce(new Response("ok-body", { status: 200 }))
      .mockResolvedValueOnce(new Response("missing", { status: 404, statusText: "Not Found" }));

    const client = new WikimediaHttpClient(config, fetchMock, async (ms) => {
      sleeps.push(ms);
    });

    const text = await client.getText("https://en.wikipedia.org/test-retry");
    expect(text).toBe("ok-body");
    expect(sleeps).toEqual([500, 2_000]);

    await expect(client.getText("https://en.wikipedia.org/test-404")).rejects.toBeInstanceOf(
      WikimediaHttpError
    );
  });

  it("parses Retry-After seconds safely", () => {
    expect(parseRetryAfterMs("3")).toBe(3_000);
    expect(parseRetryAfterMs("999", Date.now(), 10_000)).toBe(10_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});
