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
  it("wiki_compare(mode='history') lists revisions with deltas, tags, and hidden markers", async () => {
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
                  userhidden: true,
                  commenthidden: true,
                  sizehidden: true,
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
    expect(text).toContain("**200** (2026-12-17T10:00:00Z) by Alice [visualeditor] — Clarify typing section");
    expect(text).toContain("**199** (2026-12-16T10:00:00Z) by (hidden) (size hidden) — (comment hidden)");
    expect(text).not.toContain("**198**");

    await expect(handleWikiCompare(client, { mode: "history" })).rejects.toThrow(/title/);
  });

  it("wiki_inspect resolves Talk topics by talkid for titles containing colons and counts only level-2 topics", async () => {
    const { client, fetchMock } = createMockedClient((url) => {
      if (url.includes("/api/rest_v1/page/media-list/")) {
        return {
          body: JSON.stringify({
            items: [
              {
                title: "File:Monolith.jpg",
                type: "image",
                showInGallery: true,
                caption: { text: "The Monolith" },
                srcset: [{ src: "//upload.wikimedia.org/monolith.jpg", scale: "1x" }],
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
      if (url.includes("action=parse") && url.includes("pageid=7777")) {
        return {
          body: JSON.stringify({
            parse: {
              title: "Talk:2001: A Space Odyssey",
              sections: [
                { index: "1", level: "2", line: "<i>Neutrality</i> &amp; Sources", anchor: "Neutral" },
                { index: "2", level: "3", line: "Sub-thread reply", anchor: "Sub" },
                { index: "3", level: "2", line: "Ending interpretation", anchor: "Ending" },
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
                  talkid: 7777,
                  title: "2001: A Space Odyssey",
                  lastrevid: 300,
                  fullurl: "https://en.wikipedia.org/wiki/2001:_A_Space_Odyssey",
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
      title: "2001: A Space Odyssey",
      includeMedia: true,
      includeTalkTopics: true,
    });
    const text = out.content[0]?.text ?? "";

    // Must have parsed by talkid=7777, not by article title
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("action=parse") && u.includes("pageid=7777"))).toBe(true);

    expect(text).toContain("## Media & Images");
    expect(text).toContain("File:Monolith.jpg");
    expect(text).toContain("https://upload.wikimedia.org/monolith.jpg");
    expect(text).not.toContain("File:Tiny-icon.svg");

    expect(text).toContain("## Talk Page Discussion Topics");
    expect(text).toContain("Talk:2001: A Space Odyssey (2 discussion topics)");
    expect(text).toContain("- Neutrality & Sources");
    expect(text).toContain("  - Sub-thread reply");
  });

  it("wiki_inspect distinguishes failed media/Talk fetches from empty gallery results", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { client } = createMockedClient((url) => {
        if (url.includes("/api/rest_v1/page/media-list/")) {
          return { status: 503, body: "Service Unavailable" };
        }
        if (url.includes("action=parse")) {
          return { status: 500, body: "Internal Error" };
        }
        if (url.includes("/w/api.php")) {
          return {
            body: JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: 10,
                    talkid: 11,
                    title: "Test Article",
                    lastrevid: 100,
                    fullurl: "https://en.wikipedia.org/wiki/Test_Article",
                    revisions: [{ revid: 100, timestamp: "2026-12-10T00:00:00Z" }],
                  },
                ],
              },
            }),
          };
        }
        return { contentType: "text/html", body: PARSOID_FIXTURE };
      });

      const out = await handleWikiInspect(client, {
        title: "Test Article",
        includeMedia: true,
        includeTalkTopics: true,
      });
      const text = out.content[0]?.text ?? "";
      expect(text).toContain("_Media list unavailable (fetch failed:");
      expect(text).toContain("_Talk page topics unavailable (fetch failed:");
      expect(text).not.toContain("_No gallery media items found._");
      expect(text).not.toContain("_No Talk page discussions found._");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("wiki_feed reports mostread date, handles missing mostread, and maps 404 unsupported dates cleanly", async () => {
    const { client } = createMockedClient((url) => {
      if (url.includes("/2000/01/01")) {
        return { status: 404, body: '{"title":"Not found"}' };
      }
      if (url.includes("/2026/12/18")) {
        // Simulate today's feed before mostread is published
        return {
          body: JSON.stringify({
            tfa: { titles: { normalized: "Apollo 11" } },
            onthisday: [{ year: 1903, text: "First flight." }],
          }),
        };
      }
      return {
        body: JSON.stringify({
          tfa: {
            titles: { normalized: "Apollo 11" },
            description: "First crewed Moon landing",
            extract: "Apollo 11 was the American spaceflight that first landed humans on the Moon.",
            content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Apollo_11" } },
          },
          mostread: {
            date: "2026-12-16Z",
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
      };
    });

    const out = await handleWikiFeed(client, {
      date: "2026-12-17",
      sections: ["tfa", "mostread", "news", "onthisday", "image"],
    });
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("## Most Read / Trending (1, data for 2026-12-16)");
    expect(text).toContain("**Python** (250,000 views)");

    const noMostRead = await handleWikiFeed(client, { date: "2026-12-18" });
    expect(noMostRead.content[0]?.text).toContain("_Most Read / Trending is not yet published for this date._");

    await expect(handleWikiFeed(client, { date: "2000-01-01" })).rejects.toThrow(
      /Featured feed is not available for 2000-01-01/
    );
    await expect(handleWikiFeed(client, { date: "2026-02-31" })).rejects.toThrow(
      /Invalid calendar date/
    );
  });
});
