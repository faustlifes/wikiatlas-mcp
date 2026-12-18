import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import { WikimediaHttpClient } from "../src/client/http.js";
import {
  formatWikidataAmount,
  formatWikidataTime,
  validateWikidataId,
  WikidataClient,
} from "../src/client/wikidata.js";
import { WikimediaClient } from "../src/client/wikimedia.js";
import { createServer } from "../src/server.js";
import { handleWikiCompare, handleWikiFacts, handleWikiGraph } from "../src/tools/advanced.js";

const PARSOID_FIXTURE = readFileSync(
  fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url)),
  "utf8"
);
const COMPARE_FIXTURE = readFileSync(
  fileURLToPath(new URL("./fixtures/compare-sample.json", import.meta.url)),
  "utf8"
);

function createMockClients(
  responder: (url: string) => { body: string; status?: number; contentType?: string }
) {
  const config = loadConfig({ WIKIATLAS_CACHE_TTL_MS: "0", WIKIATLAS_MAX_RETRY_WAIT_MS: "0" });
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    const res = responder(url);
    return new Response(res.body, {
      status: res.status ?? 200,
      headers: { "content-type": res.contentType ?? "application/json" },
    });
  });
  const http = new WikimediaHttpClient(config, fetchMock, async () => {});
  return {
    wikimedia: new WikimediaClient(http, config),
    wikidata: new WikidataClient(http, config),
    fetchMock,
  };
}

describe("WikidataClient helpers", () => {
  it("validates QIDs, formats times across all precisions, and preserves exact quantity precision", () => {
    expect(validateWikidataId("q28865")).toBe("Q28865");
    expect(() => validateWikidataId("P31")).toThrow();
    expect(() => validateWikidataId("Q12|Q34")).toThrow();

    expect(formatWikidataTime({ time: "+1991-02-20T00:00:00Z", precision: 11 })).toBe("1991-02-20");
    expect(formatWikidataTime({ time: "+1991-02-00T00:00:00Z", precision: 10 })).toBe("1991-02");
    expect(formatWikidataTime({ time: "+1991-00-00T00:00:00Z", precision: 9 })).toBe("1991");
    expect(formatWikidataTime({ time: "+1990-00-00T00:00:00Z", precision: 8 })).toBe("1990s");
    expect(formatWikidataTime({ time: "+1950-00-00T00:00:00Z", precision: 7 })).toBe("20th century");
    expect(formatWikidataTime({ time: "+2000-00-00T00:00:00Z", precision: 6 })).toBe("2nd millennium");
    expect(formatWikidataTime({ time: "-0044-03-15T00:00:00Z", precision: 11 })).toBe("44-03-15 BCE");

    expect(formatWikidataAmount("+3.141592653589793")).toBe("3.141592653589793");
    expect(formatWikidataAmount("+9007199254740993")).toBe("9,007,199,254,740,993");
  });
});

describe("wiki_facts", () => {
  it("resolves mul labels, temporal qualifiers, redirected QIDs, and rejects title+wikidataId together", async () => {
    const { wikimedia, wikidata, fetchMock } = createMockClients((url) => {
      if (url.includes("wikidata.org") && url.includes("props=labels%7Cdescriptions")) {
        return {
          body: JSON.stringify({
            entities: {
              Q10000003: {
                id: "Q7809164",
                labels: { mul: { language: "mul", value: "Apple Inc." } },
                descriptions: { en: { language: "en", value: "American technology company" } },
                claims: {
                  P169: [
                    {
                      rank: "normal",
                      mainsnak: {
                        snaktype: "value",
                        property: "P169",
                        datatype: "wikibase-item",
                        datavalue: { type: "wikibase-entityid", value: { id: "Q106028933" } },
                      },
                      qualifiers: {
                        P580: [
                          {
                            snaktype: "value",
                            property: "P580",
                            datavalue: {
                              type: "time",
                              value: { time: "+2011-08-24T00:00:00Z", precision: 11 },
                            },
                          },
                        ],
                      },
                    },
                  ],
                  P1181: [
                    {
                      rank: "normal",
                      mainsnak: {
                        snaktype: "value",
                        property: "P1181",
                        datatype: "quantity",
                        datavalue: {
                          type: "quantity",
                          value: { amount: "+3.1415926535", unit: "1" },
                        },
                      },
                    },
                  ],
                },
              },
            },
          }),
        };
      }
      return {
        body: JSON.stringify({
          entities: {
            P169: { id: "P169", labels: { en: { language: "en", value: "chief executive officer" } } },
            P1181: { id: "P1181", labels: { en: { language: "en", value: "numeric value" } } },
            Q106028933: { id: "Q106028933", labels: { mul: { language: "mul", value: "John Ternus" } } },
          },
        }),
      };
    });

    await expect(
      handleWikiFacts(wikimedia, wikidata, { title: "Apple", wikidataId: "Q312" })
    ).rejects.toThrow(/not both/);

    const out = await handleWikiFacts(wikimedia, wikidata, { wikidataId: "Q10000003" });
    const text = out.content[0]?.text ?? "";

    // Verify `mul` was requested in languages param
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.every((u) => u.includes("mul"))).toBe(true);

    // Canonical redirected QID, mul label resolution, temporal qualifier, and full precision quantity
    expect(text).toContain("# Apple Inc. (Q7809164)");
    expect(text).toContain("_Redirected from Q10000003_");
    expect(text).toContain("**chief executive officer (P169):** John Ternus (Q106028933) (2011-08-24–present)");
    expect(text).toContain("**numeric value (P1181):** 3.1415926535");
  });
});

describe("wiki_compare", () => {
  it("decodes UTF-8 highlightRanges cleanly, shows edits near end of long lines, and resolves title", async () => {
    const { wikimedia } = createMockClients((url) => {
      if (url.includes("/w/api.php") && url.includes("revids=")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [{ pageid: 99, title: "Python (programming language)" }],
            },
          }),
        };
      }
      return { body: COMPARE_FIXTURE };
    });

    const out = await handleWikiCompare(wikimedia, {
      mode: "revisions",
      fromRevid: 1391170273,
      toRevid: 1391432498,
    });
    const text = out.content[0]?.text ?? "";

    expect(text).toContain("# Diff: Python (programming language) (en.wikipedia.org)");
    // Multi-byte UTF-8 line cleanly split into removed/added without concatenation
    expect(text).toContain("- L187 Café — Python is nolonger supporting old version, but it is actualy faster.");
    expect(text).toContain("+ L187 Café — Python is no-longer supporting old versions, while it it's actually faster.");
    // Long 900-byte line must surface the actual edit near byte 866
    expect(text).toContain("|url-access=subscription");
  });

  it("compares two Wikipedia language editions via langlinks", async () => {
    const { wikimedia } = createMockClients((url) => {
      if (url.includes("prop=langlinks")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 1,
                  title: "Python (programming language)",
                  langlinks: [{ lang: "de", title: "Python (Programmiersprache)" }],
                },
              ],
            },
          }),
        };
      }
      if (url.includes("de.wikipedia.org/w/api.php")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 2,
                  title: "Python (Programmiersprache)",
                  extract: "Python ist eine universelle Programmiersprache.",
                  fullurl: "https://de.wikipedia.org/wiki/Python_(Programmiersprache)",
                  lastrevid: 202,
                  revisions: [{ revid: 202, timestamp: "2026-12-01T00:00:00Z" }],
                },
              ],
            },
          }),
        };
      }
      if (url.includes("en.wikipedia.org/w/api.php")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 1,
                  title: "Python (programming language)",
                  extract: "Python is a high-level programming language.",
                  fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
                  lastrevid: 101,
                  revisions: [{ revid: 101, timestamp: "2026-12-01T00:00:00Z" }],
                },
              ],
            },
          }),
        };
      }
      return { contentType: "text/html", body: PARSOID_FIXTURE };
    });

    const out = await handleWikiCompare(wikimedia, {
      mode: "languages",
      title: "Python (programming language)",
      lang: "en",
      targetLang: "de",
    });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("Cross-Language Comparison: Python (programming language) (en) vs Python (Programmiersprache) (de)");
    expect(text).toContain("## Section Outline (en)");
    expect(text).toContain("## Section Outline (de)");
  });
});

describe("wiki_graph", () => {
  it("resolves redirect backlinks via prop=linkshere and divides pageviews by requested window", async () => {
    const { wikimedia, fetchMock } = createMockClients((url) => {
      if (url.includes("wikimedia.org/api/rest_v1/metrics/pageviews")) {
        // Simulate 2 non-zero days out of a 10-day window
        return {
          body: JSON.stringify({
            items: [
              { timestamp: "2026121400", views: 400 },
              { timestamp: "2026121500", views: 600 },
            ],
          }),
        };
      }
      return {
        body: JSON.stringify({
          query: {
            redirects: [{ from: "UK", to: "United Kingdom" }],
            pages: [
              {
                pageid: 31717,
                ns: 0,
                title: "United Kingdom",
                fullurl: "https://en.wikipedia.org/wiki/United_Kingdom",
                links: [{ title: "Europe" }],
                linkshere: [{ pageid: 1, title: "Algeria" }, { pageid: 2, title: "Andorra" }],
                categories: [{ title: "Category:United Kingdom" }],
              },
            ],
          },
        }),
      };
    });

    const out = await handleWikiGraph(wikimedia, { title: "UK", pageviewDays: 10 });
    const firstUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(firstUrl).toContain("linkshere");
    expect(firstUrl).toContain("lhshow=%21redirect");

    const text = out.content[0]?.text ?? "";
    expect(text).toContain("United Kingdom");
    expect(text).toContain("Algeria, Andorra");
    // 1000 total views / 10-day requested window = 100/day (not 500/day)
    expect(text).toContain("10-day window");
    expect(text).toContain("**Daily average:** 100/day");
  });

  it("handles localized category namespaces (ns === 14) and surfaces non-404 pageviews errors", async () => {
    const { wikimedia } = createMockClients((url) => {
      if (url.includes("list=categorymembers")) {
        return {
          body: JSON.stringify({
            query: {
              categorymembers: [
                { pageid: 1, title: "Python (Programmiersprache)" },
                { pageid: 2, title: "Rust (Programmiersprache)" },
              ],
            },
          }),
        };
      }
      if (url.includes("Kategorie")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 500,
                  ns: 14,
                  title: "Kategorie:Programmiersprache",
                  fullurl: "https://de.wikipedia.org/wiki/Kategorie:Programmiersprache",
                  categories: [{ title: "Kategorie:Informatik" }],
                },
              ],
            },
          }),
        };
      }
      if (url.includes("metrics/pageviews")) {
        return { status: 503, body: "Service Unavailable" };
      }
      return {
        body: JSON.stringify({
          query: {
            pages: [
              {
                pageid: 99,
                ns: 0,
                title: "Test Page",
                fullurl: "https://en.wikipedia.org/wiki/Test_Page",
              },
            ],
          },
        }),
      };
    });

    const catOut = await handleWikiGraph(wikimedia, {
      title: "Kategorie:Programmiersprache",
      lang: "de",
    });
    const catText = catOut.content[0]?.text ?? "";
    expect(catText).toContain("## Category Members (2)");
    expect(catText).toContain("Python (Programmiersprache)");
    expect(catText).not.toContain("## Outgoing Links");

    const errOut = await handleWikiGraph(wikimedia, { title: "Test Page" });
    expect(errOut.content[0]?.text).toContain("Pageviews temporarily unavailable (HTTP 503)");
  });
});

describe("MCP server registration via InMemoryTransport", () => {
  it("lists all 7 tools, 4 resource templates, and 3 prompts over MCP protocol", async () => {
    const server = createServer();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const [{ tools }, { resourceTemplates }, { prompts }] = await Promise.all([
        client.listTools(),
        client.listResourceTemplates(),
        client.listPrompts(),
      ]);

      expect(tools.map((t) => t.name).sort()).toEqual([
        "wiki_batch_summary",
        "wiki_compare",
        "wiki_facts",
        "wiki_feed",
        "wiki_graph",
        "wiki_inspect",
        "wiki_read",
        "wiki_search",
      ]);

      expect(resourceTemplates.map((r) => r.uriTemplate).sort()).toEqual([
        "wiki://{lang}/page/{title}/infobox",
        "wiki://{lang}/page/{title}/outline",
        "wiki://{lang}/page/{title}/section/{index}",
        "wiki://{lang}/page/{title}/tables",
      ]);

      expect(prompts.map((p) => p.name).sort()).toEqual([
        "compare_editions",
        "entity_dossier",
        "fact_check",
      ]);
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });
});
