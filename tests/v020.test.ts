import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/client/config.js";
import { WikimediaHttpClient } from "../src/client/http.js";
import { WikimediaClient } from "../src/client/wikimedia.js";
import { handleWikiCompare, handleWikiFeed } from "../src/tools/advanced.js";
import { handleWikiInspect } from "../src/tools/register.js";

const PARSOID_FIXTURE = readFileSync(
  fileURLToPath(new URL("./fixtures/parsoid-sample.html", import.meta.url)),
  "utf8"
);

function createMockedClient(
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
  return { client: new WikimediaClient(http, config), fetchMock };
}

describe("v0.2.0 features", () => {
  it("wiki_compare(mode='history') lists revisions with byte deltas, editors, tags, and summaries", async () => {
    const { client } = createMockedClient(() => ({
      body: JSON.stringify({
        query: {
          pages: [
            {
              pageid: 99,
              title: "Python (programming language)",
              fullurl: "https://en.wikipedia.org/wiki/Python_(programming_language)",
              revisions: [
                {
                  revid: 200,
                  parentid: 199,
                  timestamp: "2026-12-17T10:00:00Z",
                  user: "Alice",
                  size: 10500,
                  comment: "Clarify typing section",
                  tags: ["visualeditor"],
                },
                {
                  revid: 199,
                  parentid: 198,
                  timestamp: "2026-12-16T10:00:00Z",
                  user: "Bob",
                  size: 10350,
                  comment: "Fix typo",
                  tags: [],
                },
                {
                  revid: 198,
                  parentid: 197,
                  timestamp: "2026-12-15T10:00:00Z",
                  user: "Carol",
                  size: 10400,
                  comment: "Older edit",
                  tags: [],
                },
              ],
            },
          ],
        },
      }),
    }));

    const out = await handleWikiCompare(client, {
      mode: "history",
      title: "Python (programming language)",
      limit: 2,
    });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("# Revision History: Python (programming language)");
    expect(text).toContain("**200** (2026-12-17T10:00:00Z) by Alice (+150 B) [visualeditor] — Clarify typing section");
    expect(text).toContain("**199** (2026-12-16T10:00:00Z) by Bob (-50 B) — Fix typo");
    expect(text).not.toContain("**198**");

    await expect(handleWikiCompare(client, { mode: "history" })).rejects.toThrow(/title/);
  });

  it("wiki_inspect includes normalized media list and localized Talk page topics when requested", async () => {
    const { client } = createMockedClient((url) => {
      if (url.includes("/api/rest_v1/page/media-list/")) {
        return {
          body: JSON.stringify({
            items: [
              {
                title: "File:Python-logo.svg",
                type: "image",
                showInGallery: true,
                section_id: 0,
                caption: { text: "Official Python logo" },
                srcset: [{ src: "//upload.wikimedia.org/python-logo.png", scale: "1x" }],
              },
              {
                title: "File:Tiny-icon.svg",
                type: "image",
                showInGallery: false,
              },
            ],
          }),
        };
      }
      if (url.includes("action=parse") && url.includes("Talk")) {
        return {
          body: JSON.stringify({
            parse: {
              title: "Diskussion:Python (Programmiersprache)",
              sections: [
                { index: "1", level: "2", line: "<i>Neutralität</i> &amp; Quellen", anchor: "Neutral" },
                { index: "2", level: "2", line: "Python 3.15", anchor: "Python_3.15" },
              ],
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
                  pageid: 42,
                  title: "Python (Programmiersprache)",
                  lastrevid: 300,
                  fullurl: "https://de.wikipedia.org/wiki/Python_(Programmiersprache)",
                  revisions: [{ revid: 300, timestamp: "2026-12-10T00:00:00Z" }],
                },
              ],
            },
          }),
        };
      }
      return { contentType: "text/html", body: PARSOID_FIXTURE };
    });

    const out = await handleWikiInspect(client, {
      title: "Python (Programmiersprache)",
      lang: "de",
      includeMedia: true,
      includeTalkTopics: true,
    });
    const text = out.content[0]?.text ?? "";

    expect(text).toContain("## Media & Images");
    expect(text).toContain("File:Python-logo.svg");
    expect(text).toContain("https://upload.wikimedia.org/python-logo.png");
    expect(text).not.toContain("File:Tiny-icon.svg");

    expect(text).toContain("## Talk Page Discussion Topics");
    expect(text).toContain("Diskussion:Python (Programmiersprache)");
    expect(text).toContain("- Neutralität & Quellen");
    expect(text).toContain("- Python 3.15");
  });

  it("wiki_feed returns featured, trending, news, onthisday, and validates calendar dates", async () => {
    const { client } = createMockedClient(() => ({
      body: JSON.stringify({
        tfa: {
          titles: { normalized: "Apollo 11" },
          description: "First crewed Moon landing",
          extract: "Apollo 11 was the American spaceflight that first landed humans on the Moon.",
          content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Apollo_11" } },
        },
        mostread: {
          articles: [
            { titles: { normalized: "Python" }, views: 250000, description: "Programming language" },
          ],
        },
        news: [
          {
            story: "A major <b>science</b> milestone is announced.",
            links: [{ titles: { normalized: "Science" } }],
          },
        ],
        onthisday: [
          {
            year: 1903,
            text: "The Wright brothers make the first controlled powered flight.",
            pages: [{ titles: { normalized: "Wright Flyer" } }],
          },
        ],
        image: {
          title: "File:Moon.jpg",
          description: { text: "Full Moon" },
          image: { source: "https://upload.wikimedia.org/moon.jpg" },
        },
      }),
    }));

    const out = await handleWikiFeed(client, {
      date: "2026-12-17",
      sections: ["tfa", "mostread", "news", "onthisday", "image"],
    });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("# Wikipedia Daily Feed (en.wikipedia.org | 2026-12-17)");
    expect(text).toContain("## Today's Featured Article: Apollo 11");
    expect(text).toContain("**Python** (250,000 views)");
    expect(text).toContain("A major science milestone is announced. [Science]");
    expect(text).toContain("**1903:** The Wright brothers");
    expect(text).toContain("## Picture of the Day: File:Moon.jpg");

    await expect(handleWikiFeed(client, { date: "2026-02-31" })).rejects.toThrow(
      /Invalid calendar date/
    );
  });
});
