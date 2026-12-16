import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import { WikimediaHttpClient } from "../src/client/http.js";
import { formatWikidataTime, validateWikidataId, WikidataClient } from "../src/client/wikidata.js";
import { WikimediaClient } from "../src/client/wikimedia.js";
import { createServer } from "../src/server.js";
import { handleWikiCompare, handleWikiFacts, handleWikiGraph } from "../src/tools/advanced.js";

const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url));
const PARSOID_FIXTURE = readFileSync(FIXTURE_PATH, "utf8");

function createMockClients(responder: (url: string) => { body: string; status?: number; contentType?: string }) {
  const config = loadConfig({ WIKIATLAS_CACHE_TTL_MS: "0" });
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
  it("validates QIDs and formats Wikidata timestamps across precisions", () => {
    expect(validateWikidataId("q28865")).toBe("Q28865");
    expect(() => validateWikidataId("P31")).toThrow();
    expect(() => validateWikidataId("Q12|Q34")).toThrow();

    expect(formatWikidataTime({ time: "+1991-02-20T00:00:00Z", precision: 11 })).toBe("1991-02-20");
    expect(formatWikidataTime({ time: "+1991-02-00T00:00:00Z", precision: 10 })).toBe("1991-02");
    expect(formatWikidataTime({ time: "+1991-00-00T00:00:00Z", precision: 9 })).toBe("1991");
    expect(formatWikidataTime({ time: "-0044-03-15T00:00:00Z", precision: 11 })).toBe("44-03-15 BCE");
  });
});

describe("wiki_facts", () => {
  it("fuses Wikipedia infobox with label-resolved Wikidata claims and skips deprecated statements", async () => {
    const { wikimedia, wikidata } = createMockClients((url) => {
      if (url.includes("en.wikipedia.org/w/api.php")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 99,
                  title: "Python (programming language)",
                  lastrevid: 555,
                  fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
                  pageprops: { wikibase_item: "Q28865" },
                },
              ],
            },
          }),
        };
      }
      if (url.includes("/w/rest.php/v1/revision/555/html")) {
        return { contentType: "text/html", body: PARSOID_FIXTURE };
      }
      if (url.includes("wikidata.org") && url.includes("props=labels%7Cdescriptions")) {
        return {
          body: JSON.stringify({
            entities: {
              Q28865: {
                id: "Q28865",
                labels: { en: { language: "en", value: "Python" } },
                descriptions: { en: { language: "en", value: "general-purpose programming language" } },
                aliases: { en: [{ language: "en", value: "Python language" }] },
                claims: {
                  P170: [
                    {
                      rank: "normal",
                      mainsnak: {
                        snaktype: "value",
                        property: "P170",
                        datatype: "wikibase-item",
                        datavalue: { type: "wikibase-entityid", value: { id: "Q30106" } },
                      },
                    },
                    {
                      rank: "deprecated",
                      mainsnak: {
                        snaktype: "value",
                        property: "P170",
                        datatype: "wikibase-item",
                        datavalue: { type: "wikibase-entityid", value: { id: "Q99999" } },
                      },
                    },
                  ],
                  P571: [
                    {
                      rank: "normal",
                      mainsnak: {
                        snaktype: "value",
                        property: "P571",
                        datatype: "time",
                        datavalue: {
                          type: "time",
                          value: { time: "+1991-02-20T00:00:00Z", precision: 11 },
                        },
                      },
                    },
                  ],
                  P856: [
                    {
                      rank: "normal",
                      mainsnak: {
                        snaktype: "value",
                        property: "P856",
                        datatype: "url",
                        datavalue: { type: "string", value: "https://www.python.org/" },
                      },
                    },
                  ],
                },
              },
            },
          }),
        };
      }
      // Batched label resolution
      return {
        body: JSON.stringify({
          entities: {
            P170: { id: "P170", labels: { en: { language: "en", value: "creator" } } },
            P571: { id: "P571", labels: { en: { language: "en", value: "inception" } } },
            P856: { id: "P856", labels: { en: { language: "en", value: "official website" } } },
            Q30106: { id: "Q30106", labels: { en: { language: "en", value: "Guido van Rossum" } } },
          },
        }),
      };
    });

    const out = await handleWikiFacts(wikimedia, wikidata, {
      title: "Python (programming language)",
    });
    const text = out.content[0]?.text ?? "";

    expect(text).toContain("# Python (Q28865)");
    expect(text).toContain("**creator (P170):** Guido van Rossum (Q30106)");
    expect(text).not.toContain("Q99999");
    expect(text).toContain("**inception (P571):** 1991-02-20");
    expect(text).toContain("**official website (P856):** https://www.python.org/");
    expect(text).toContain("## Wikipedia Infobox");
    expect(text).toContain("**Stable release:** 3.15.3 / 8 December 2026");
  });
});

describe("wiki_compare", () => {
  it("compares two historical revisions cleanly", async () => {
    const { wikimedia } = createMockClients(() => ({
      body: JSON.stringify({
        from: { id: 100, title: "Python" },
        to: { id: 101, title: "Python" },
        diff: [
          { type: 2, lineNumber: 5, text: "Old sentence." },
          { type: 1, lineNumber: 5, text: "Updated sentence." },
        ],
      }),
    }));

    const out = await handleWikiCompare(wikimedia, {
      mode: "revisions",
      fromRevid: 100,
      toRevid: 101,
    });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("From revid **100** -> To revid **101**");
    expect(text).toContain("- L5 Old sentence.");
    expect(text).toContain("+ L5 Updated sentence.");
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
  it("returns outgoing links, backlinks, categories, and pageviews", async () => {
    const { wikimedia } = createMockClients((url) => {
      if (url.includes("wikimedia.org/api/rest_v1/metrics/pageviews")) {
        return {
          body: JSON.stringify({
            items: [
              { timestamp: "2026121400", views: 10_000 },
              { timestamp: "2026121500", views: 15_000 },
            ],
          }),
        };
      }
      return {
        body: JSON.stringify({
          query: {
            pages: [
              {
                pageid: 99,
                title: "Python (programming language)",
                fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
                links: [{ title: "Guido van Rossum" }, { title: "ABC (programming language)" }],
                categories: [{ title: "Category:Python (programming language)" }],
              },
            ],
            backlinks: [{ pageid: 10, title: "Django (web framework)" }],
          },
        }),
      };
    });

    const out = await handleWikiGraph(wikimedia, { title: "Python (programming language)" });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("Total views:** 25,000");
    expect(text).toContain("Peak day:** 2026-12-15 (15,000 views)");
    expect(text).toContain("Guido van Rossum");
    expect(text).toContain("Django (web framework)");
    expect(text).toContain("Python (programming language)");
  });
});

describe("createServer registration", () => {
  it("initializes MCP server with all tools, resource templates, and prompts cleanly", () => {
    const server = createServer();
    expect(server).toBeDefined();
  });
});
