import { describe, expect, it, vi } from "vitest";
import { LruCache } from "../src/client/cache.js";
import { buildUserAgent, loadConfig, normalizeLang } from "../src/client/config.js";
import { parseRetryAfterMs, WikimediaHttpClient, WikimediaHttpError } from "../src/client/http.js";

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

  it("builds a Wikimedia-compliant User-Agent header", () => {
    const ua = buildUserAgent({});
    expect(ua).toContain("wikiatlas-mcp/");
    expect(ua).toContain("https://github.com/faustlifes/wikiatlas-mcp");

    const custom = buildUserAgent({ WIKIATLAS_USER_AGENT: "MyBot/2.0 (me@example.com)" });
    expect(custom).toBe("MyBot/2.0 (me@example.com)");
  });
});

describe("LruCache", () => {
  it("evicts oldest entries and respects TTL", () => {
    let now = 1_000;
    const cache = new LruCache<string>(2, () => now);
    cache.set("a", "1", 500, '"etag-a"');
    cache.set("b", "2", 500);
    // Access "a" so "b" becomes least-recently-used
    expect(cache.getFresh("a")).toBe("1");
    cache.set("c", "3", 500);

    expect(cache.get("b")).toBeUndefined();
    expect(cache.getFresh("a")).toBe("1");
    expect(cache.getFresh("c")).toBe("3");

    now = 2_000;
    expect(cache.getFresh("a")).toBeUndefined();
    expect(cache.get("a")?.etag).toBe('"etag-a"');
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

    // Wait for 1ms TTL to expire so conditional request fires
    await new Promise((r) => setTimeout(r, 10));
    const second = await client.getJson<{ ok: boolean }>(url, { ttlMs: 1000 });
    expect(second).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const secondInit = fetchMock.mock.calls[1]?.[1];
    const headers = secondInit?.headers as Record<string, string>;
    expect(headers["If-None-Match"]).toBe('"v1"');
    expect(headers["User-Agent"]).toContain("wikiatlas-mcp/");
  });

  it("retries on 429 honoring Retry-After and surfaces 404 errors", async () => {
    const config = loadConfig({});
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "retry-after": "2" } })
      )
      .mockResolvedValueOnce(new Response("ok-body", { status: 200 }))
      .mockResolvedValueOnce(new Response("missing", { status: 404, statusText: "Not Found" }));

    const client = new WikimediaHttpClient(config, fetchMock, async (ms) => {
      sleeps.push(ms);
    });

    const text = await client.getText("https://en.wikipedia.org/test-429");
    expect(text).toBe("ok-body");
    expect(sleeps).toEqual([2_000]);

    await expect(client.getText("https://en.wikipedia.org/test-404")).rejects.toBeInstanceOf(
      WikimediaHttpError
    );
  });

  it("parses Retry-After seconds safely", () => {
    expect(parseRetryAfterMs("3")).toBe(3_000);
    expect(parseRetryAfterMs("999")).toBe(30_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});
