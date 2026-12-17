import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import {
  loadEnterpriseCredentials,
  WikimediaEnterpriseClient,
} from "../src/client/enterprise.js";

describe("WikimediaEnterpriseClient", () => {
  it("validates optional WME_USERNAME / WME_PASSWORD environment variables", () => {
    expect(loadEnterpriseCredentials({})).toBeUndefined();
    expect(loadEnterpriseCredentials({ WME_USERNAME: "u", WME_PASSWORD: "p" })).toEqual({
      username: "u",
      password: "p",
    });
    expect(() => loadEnterpriseCredentials({ WME_USERNAME: "u" })).toThrow(/Incomplete/);
    expect(() => loadEnterpriseCredentials({ WME_USERNAME: "  ", WME_PASSWORD: "p" })).toThrow(
      /Incomplete/
    );
  });

  it("logs in, caches access token, refreshes on 401, and flattens structured infoboxes", async () => {
    const config = loadConfig({});
    let loginCount = 0;
    let articleCalls = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("auth.enterprise.wikimedia.com/v1/login")) {
        loginCount += 1;
        return new Response(
          JSON.stringify({ access_token: `tok-${loginCount}`, expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      articleCalls += 1;
      if (articleCalls === 1) {
        return new Response("expired", { status: 401 });
      }
      if (url.includes("Missing_Article")) {
        return new Response("not found", { status: 404 });
      }

      return new Response(
        JSON.stringify([
          {
            name: "Python (programming language)",
            abstract: "Python is a high-level language.",
            version: { identifier: 999 },
            infoboxes: [
              {
                has_parts: [
                  { name: "Paradigm", value: "Multi-paradigm" },
                  {
                    has_parts: [{ name: "Designed by", value: "Guido van Rossum" }],
                  },
                ],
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
      fetchMock
    );

    const article = await client.getStructuredArticle("Python (programming language)", "en");
    expect(loginCount).toBe(2); // initial + refresh after 401
    expect(article?.revid).toBe(999);
    expect(article?.infobox).toEqual({
      Paradigm: "Multi-paradigm",
      "Designed by": "Guido van Rossum",
    });

    // Cached token reused on next call (no 3rd login)
    const missing = await client.getStructuredArticle("Missing_Article", "en");
    expect(missing).toBeUndefined();
    expect(loginCount).toBe(2);
  });
});
