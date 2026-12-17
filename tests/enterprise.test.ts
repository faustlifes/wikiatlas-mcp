import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import {
  loadEnterpriseCredentials,
  WikimediaEnterpriseClient,
} from "../src/client/enterprise.js";
import { WikimediaHttpClient } from "../src/client/http.js";
import { WikimediaClient } from "../src/client/wikimedia.js";
import { handleWikiInspect } from "../src/tools/register.js";

const PARSOID_FIXTURE = readFileSync(
  fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url)),
  "utf8"
);

describe("MCP Registry manifest (server.json & package.json)", () => {
  it("satisfies Official MCP Registry schema invariants", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as {
      name: string;
      mcpName?: string;
      version: string;
    };
    const serverJson = JSON.parse(readFileSync(resolve("server.json"), "utf8")) as {
      name: string;
      description: string;
      version: string;
      packages: Array<{ identifier: string; version: string }>;
    };

    expect(serverJson.description.length).toBeLessThanOrEqual(100);
    expect(pkg.mcpName).toBe(serverJson.name);
    expect(serverJson.version).toBe(pkg.version);
    expect(serverJson.packages[0]?.identifier).toBe(pkg.name);
    expect(serverJson.packages[0]?.version).toBe(pkg.version);
  });
});

describe("WikimediaEnterpriseClient", () => {
  it("validates credentials and preserves leading/trailing spaces in WME_PASSWORD", () => {
    expect(loadEnterpriseCredentials({})).toBeUndefined();
    expect(loadEnterpriseCredentials({ WME_USERNAME: " user ", WME_PASSWORD: " p@ss " })).toEqual({
      username: "user",
      password: " p@ss ",
    });
    expect(() => loadEnterpriseCredentials({ WME_USERNAME: "u" })).toThrow(/Incomplete/);
    expect(() => loadEnterpriseCredentials({ WME_USERNAME: "u", WME_PASSWORD: "   " })).toThrow(
      /Incomplete/
    );
  });

  it("deduplicates concurrent logins, uses refresh_token on expiry, and caches results", async () => {
    let nowMs = 1_000_000;
    const config = loadConfig({});
    let loginCount = 0;
    let refreshCount = 0;
    let articleFetchCount = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/v1/login")) {
        loginCount += 1;
        return new Response(
          JSON.stringify({ access_token: "tok-1", refresh_token: "ref-1", expires_in: 300 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/v1/token-refresh")) {
        refreshCount += 1;
        return new Response(
          JSON.stringify({ access_token: "tok-2", refresh_token: "ref-2", expires_in: 300 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      articleFetchCount += 1;
      return new Response(
        JSON.stringify([
          {
            name: "Python (programming language)",
            version: { identifier: 999 },
            infoboxes: [
              {
                has_parts: [{ name: "Paradigm", value: "Multi-paradigm" }],
              },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const client = new WikimediaEnterpriseClient(
      { username: "user", password: "secret" },
      config,
      fetchMock,
      () => nowMs
    );

    // Two concurrent calls must share a single login request
    const [a1, a2] = await Promise.all([
      client.getStructuredArticle("Article A", "en", 100),
      client.getStructuredArticle("Article B", "en", 200),
    ]);
    expect(loginCount).toBe(1);
    expect(a1?.infobox).toEqual({ Paradigm: "Multi-paradigm" });
    expect(a2?.infobox).toEqual({ Paradigm: "Multi-paradigm" });
    expect(articleFetchCount).toBe(2);

    // Repeated call for Article A hits LRU cache (no extra network call)
    await client.getStructuredArticle("Article A", "en", 100);
    expect(articleFetchCount).toBe(2);

    // Advance clock past token expiry (300s) -> must call /v1/token-refresh, NOT /v1/login
    nowMs += 310_000;
    await client.getStructuredArticle("Article C", "en", 300);
    expect(loginCount).toBe(1);
    expect(refreshCount).toBe(1);
  });

  it("enters cooldown after 401/403 login failure so subsequent calls skip WME", async () => {
    const config = loadConfig({});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let loginCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      loginCalls += 1;
      return new Response("unauthorized", { status: 401 });
    });

    const client = new WikimediaEnterpriseClient(
      { username: "bad", password: "wrong" },
      config,
      fetchMock
    );

    try {
      await expect(client.getStructuredArticle("Python", "en")).rejects.toThrow(/401/);
      expect(loginCalls).toBe(1);
      expect(errorSpy).toHaveBeenCalled();

      // Subsequent call during cooldown immediately returns undefined without hitting network
      const second = await client.getStructuredArticle("Python", "en");
      expect(second).toBeUndefined();
      expect(loginCalls).toBe(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("handleWikiInspect with Wikimedia Enterprise", () => {
  function setupWikimedia(revid: number) {
    const config = loadConfig({ WIKIATLAS_CACHE_TTL_MS: "0" });
    const wmFetch = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 99,
                  title: "Python (programming language)",
                  lastrevid: revid,
                  fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
                  revisions: [{ revid, timestamp: "2026-12-10T00:00:00Z" }],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(PARSOID_FIXTURE, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    return {
      config,
      wm: new WikimediaClient(new WikimediaHttpClient(config, wmFetch, async () => {}), config),
    };
  }

  it("uses whole WME infobox on exact revid match, ignores mismatched revid, and falls back on WME error", async () => {
    const { config, wm } = setupWikimedia(555);
    const makeWme = (wmeRevid: number | "error") => {
      const wmeFetch = vi.fn<typeof fetch>(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/login")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 300 }), {
            status: 200,
          });
        }
        if (wmeRevid === "error") {
          return new Response("server error", { status: 503 });
        }
        return new Response(
          JSON.stringify([
            {
              name: "Python (programming language)",
              version: { identifier: wmeRevid },
              infoboxes: [{ has_parts: [{ name: "Paradigm", value: "Multi-paradigm" }] }],
            },
          ]),
          { status: 200 }
        );
      });
      return new WikimediaEnterpriseClient({ username: "u", password: "p" }, config, wmeFetch);
    };

    // 1. Exact revid match (555 === 555): uses whole WME infobox, does NOT mix Parsoid keys
    const matched = await handleWikiInspect(wm, { title: "Python (programming language)" }, makeWme(555));
    const matchedText = matched.content[0]?.text ?? "";
    expect(matchedText).toContain("## Infobox (Wikimedia Enterprise)");
    expect(matchedText).toContain("**Paradigm:** Multi-paradigm");
    expect(matchedText).not.toContain("**Stable release:**");

    // 2. Mismatched revid (999 !== 555): uses Parsoid infobox instead
    const mismatched = await handleWikiInspect(wm, { title: "Python (programming language)" }, makeWme(999));
    const mismatchedText = mismatched.content[0]?.text ?? "";
    expect(mismatchedText).toContain("## Infobox\n");
    expect(mismatchedText).toContain("**Stable release:** 3.15.3 / 8 December 2026");
    expect(mismatchedText).not.toContain("**Paradigm:**");

    // 3. WME 503 error: logs to stderr and falls back to Parsoid infobox
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fallback = await handleWikiInspect(wm, { title: "Python (programming language)" }, makeWme("error"));
      const fallbackText = fallback.content[0]?.text ?? "";
      expect(fallbackText).toContain("**Stable release:** 3.15.3 / 8 December 2026");
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
