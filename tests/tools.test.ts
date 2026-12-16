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
  it("wiki_search executes single-round-trip generator search", async () => {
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
    expect(out.content[0]?.text).toContain("Smallest planet");
  });

  it("wiki_inspect returns outline, infobox, and provenance metadata", async () => {
    const { client } = createMockedClient((url) => {
      if (url.includes("/w/api.php")) {
        return {
          body: JSON.stringify({
            query: {
              pages: [
                {
                  pageid: 99,
                  title: "Rust (programming language)",
                  description: "General-purpose programming language",
                  extract: "Rust is a multi-paradigm programming language.",
                  fullurl: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
                  lastrevid: 123456,
                  pageprops: { wikibase_item: "Q575650" },
                  revisions: [
                    { revid: 123456, timestamp: "2026-12-10T00:00:00Z" },
                    { revid: 123450, timestamp: "2026-12-01T00:00:00Z" },
                  ],
                  langlinks: [{ lang: "de", title: "Rust (Programmiersprache)" }],
                },
              ],
            },
          }),
        };
      }
      return {
        contentType: "text/html",
        body: `<html><body>
          <section data-mw-section-id="0">
            <table class="infobox"><tr><th>Designed by</th><td>Graydon Hoare</td></tr></table>
            <p>Rust is a systems language.<sup class="reference">[1]</sup></p>
          </section>
          <section data-mw-section-id="1">
            <h2 id="Design">Design</h2>
            <p>Ownership guarantees memory safety.<sup class="reference">[1]</sup></p>
          </section>
          <section data-mw-section-id="2">
            <h2 id="References">References</h2>
            <ol class="references"><li id="cite_note-1"><a href="https://www.rust-lang.org">Rust Website</a></li></ol>
          </section>
        </body></html>`,
      };
    });

    const inspectOut = await handleWikiInspect(client, { title: "Rust (programming language)" });
    const inspectText = inspectOut.content[0]?.text ?? "";
    expect(inspectText).toContain("Q575650");
    expect(inspectText).toContain("RevID: 123456");
    expect(inspectText).toContain("Graydon Hoare");
    expect(inspectText).toContain("[1] **Design**");

    const readOut = await handleWikiRead(client, {
      title: "Rust (programming language)",
      sections: ["Design"],
    });
    const readText = readOut.content[0]?.text ?? "";
    expect(readText).toContain("Ownership guarantees memory safety.[1]");
    expect(readText).toContain("https://www.rust-lang.org");
  });

  it("wiki_batch_summary resolves multiple titles in 1 request", async () => {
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
  });
});
