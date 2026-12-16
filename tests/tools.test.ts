import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import { WikimediaHttpClient } from "../src/client/http.js";
import { WikimediaClient } from "../src/client/wikimedia.js";
import {
  handleWikiBatchSummary,
  handleWikiInspect,
  handleWikiRead,
  handleWikiSearch,
} from "../src/tools/register.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url));
const PARSOID_FIXTURE = readFileSync(FIXTURE_PATH, "utf8");

function createMockedClient(responder: (url: string) => { body: string; contentType?: string }) {
  const config = loadConfig({ WIKIATLAS_CACHE_TTL_MS: "0" });
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    const res = responder(url);
    return new Response(res.body, {
      status: 200,
      headers: { "content-type": res.contentType ?? "application/json" },
    });
  });
  const http = new WikimediaHttpClient(config, fetchMock, async () => {});
  return { client: new WikimediaClient(http, config), fetchMock };
}

describe("MCP tool handlers", () => {
  it("wiki_search executes single-round-trip generator search and rejects query+near together", async () => {
    const { client, fetchMock } = createMockedClient(() => ({
      body: JSON.stringify({
        query: {
          searchinfo: { totalhits: 42 },
          search: [{ pageid: 10, title: "Mercury (planet)", snippet: "Smallest <span>planet</span>" }],
          pages: [
            {
              pageid: 10,
              title: "Mercury (planet)",
              description: "Smallest planet in the Solar System",
              fullurl: "https://en.wikipedia.org/wiki/Mercury_(planet)",
              pageprops: { wikibase_item: "Q308" },
            },
          ],
        },
      }),
    }));

    const out = await handleWikiSearch(client, { query: "Mercury", limit: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.content[0]?.text).toContain("Mercury (planet)");
    expect(out.content[0]?.text).toContain("Q308");
    expect("structuredContent" in out).toBe(false);

    await expect(
      handleWikiSearch(client, { query: "Mercury", near: { lat: 0, lon: 0 } })
    ).rejects.toThrow(/not both/);
  });

  it("wiki_inspect skips Parsoid HTML download for disambiguation pages", async () => {
    const { client, fetchMock } = createMockedClient((url) => {
      if (url.includes("generator=links")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 2,
                  title: "Mercury (planet)",
                  description: "Planet",
                  fullurl: "https://en.wikipedia.org/wiki/Mercury_(planet)",
                },
              ],
            },
          }),
        };
      }
      return {
        body: JSON.stringify({
          query: {
            pages: [
              {
                pageid: 1,
                title: "Mercury",
                fullurl: "https://en.wikipedia.org/wiki/Mercury",
                lastrevid: 500,
                pageprops: { disambiguation: "" },
              },
            ],
          },
        }),
      };
    });

    const out = await handleWikiInspect(client, { title: "Mercury" });
    expect(out.content[0]?.text).toContain("Disambiguation Page");
    expect(out.content[0]?.text).toContain("Mercury (planet)");
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("/w/rest.php/"))).toBe(false);
  });

  it("wiki_read uses lightweight resolvePage + immutable revision HTML and validates caller revid", async () => {
    const { client, fetchMock } = createMockedClient((url) => {
      if (url.includes("revids=999999")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [{ pageid: 777, title: "Other Page" }],
            },
          }),
        };
      }
      if (url.includes("/w/api.php")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 99,
                  title: "Python (programming language)",
                  fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
                  lastrevid: 123456,
                },
              ],
            },
          }),
        };
      }
      return {
        contentType: "text/html",
        body: PARSOID_FIXTURE,
      };
    });

    const readOut = await handleWikiRead(client, {
      title: "Python (programming language)",
      sections: [1],
    });
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    // Lightweight resolvePage must not request langlinks or 20 revisions
    expect(calledUrls[0]).not.toContain("langlinks");
    // HTML must be fetched by exact revid
    expect(calledUrls[1]).toContain("/w/rest.php/v1/revision/123456/html");

    const readText = readOut.content[0]?.text ?? "";
    expect(readText).toContain("December 1989.[37]");
    expect(readText).toContain("[37] Venners, Bill (2003)");

    // Mismatched revid must be rejected
    await expect(
      handleWikiRead(client, { title: "Python (programming language)", revid: 999999 })
    ).rejects.toThrow(/belongs to "Other Page"/);
  });

  it("wiki_batch_summary resolves multiple titles in 1 request and guards pipe characters", async () => {
    const { client, fetchMock } = createMockedClient(() => ({
      body: JSON.stringify({
        query: {
          pages: [
            {
              pageid: 1,
              title: "Tokyo",
              description: "Capital of Japan",
              extract: "Tokyo is the capital of Japan.",
              fullurl: "https://en.wikipedia.org/wiki/Tokyo",
              pageprops: { wikibase_item: "Q1490" },
            },
            {
              title: "Nonexistent_Page_XYZ",
              missing: true,
            },
          ],
        },
      }),
    }));

    const out = await handleWikiBatchSummary(client, {
      titles: ["Tokyo", "Nonexistent_Page_XYZ"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("Tokyo [Q1490]");
    expect(text).toContain("Nonexistent_Page_XYZ — NOT FOUND");

    await expect(
      handleWikiBatchSummary(client, { titles: ["Tokyo|Kyoto"] })
    ).rejects.toThrow(/pipe/);
  });
});
