import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WikimediaEnterpriseClient } from "../client/enterprise.js";
import type { WikimediaClient } from "../client/wikimedia.js";
import { parseParsoidHtml } from "../parser/parsoid.js";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const singleTitleSchema = z
  .string()
  .min(1)
  .refine((val) => !val.includes("|"), {
    message: 'Title must not contain the pipe character "|".',
  });

export const wikiSearchSchema = {
  query: z
    .string()
    .min(1)
    .optional()
    .describe("Search query string (mutually exclusive with `near`)."),
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (e.g. 'en', 'de', 'ja', 'uk', 'simple'). Defaults to 'en'."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Maximum number of results to return (1-25, default 10)."),
  near: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      radiusMeters: z.number().int().min(10).max(10_000).optional(),
    })
    .optional()
    .describe("Optional geographic coordinates to find nearby Wikipedia articles (mutually exclusive with `query`)."),
};

export const wikiInspectSchema = {
  title: singleTitleSchema.describe("Wikipedia article title to inspect."),
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (e.g. 'en', 'fr', 'uk'). Defaults to 'en'."),
  includeMedia: z
    .boolean()
    .optional()
    .describe("Also include article images/media with captions and URLs (default false)."),
  includeTalkTopics: z
    .boolean()
    .optional()
    .describe("Also include Talk page discussion topic headings to surface editorial debates (default false)."),
};

export const wikiReadSchema = {
  title: singleTitleSchema.describe("Wikipedia article title to read."),
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (e.g. 'en', 'de'). Defaults to 'en'."),
  sections: z
    .array(z.union([z.number().int().min(0), z.string().min(1)]))
    .optional()
    .describe(
      "Specific section indices (from wiki_inspect) or heading names/substrings to read. Omit to read main body sections."
    ),
  includeTables: z
    .boolean()
    .optional()
    .describe("Include parsed Markdown tables in the returned sections (default true)."),
  tablesOnly: z
    .boolean()
    .optional()
    .describe("Return only parsed data tables from the selected sections (default false)."),
  includeCitations: z
    .boolean()
    .optional()
    .describe("Preserve inline citation markers and append resolved references for the returned slice (default true)."),
  maxChars: z
    .number()
    .int()
    .min(500)
    .max(60_000)
    .optional()
    .describe("Maximum characters to return (500-60000, default 12000)."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Character offset for paginating long content (default 0)."),
  revid: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Optional historical revision ID for immutable/time-travel reads (validated against title)."),
};

export const wikiBatchSummarySchema = {
  titles: z
    .array(singleTitleSchema)
    .min(1)
    .max(20)
    .describe("List of 1 to 20 Wikipedia article titles to summarize in a single API call."),
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (default 'en')."),
};

export async function handleWikiSearch(
  client: WikimediaClient,
  args: {
    query?: string | undefined;
    lang?: string | undefined;
    limit?: number | undefined;
    near?: { lat: number; lon: number; radiusMeters?: number | undefined } | undefined;
  }
) {
  const result = await client.search(args);
  const lines: string[] = [];

  if (result.query) {
    const hitsNote =
      result.totalHits !== undefined ? ` (${result.totalHits.toLocaleString()} total hits)` : "";
    lines.push(`# Search results on ${result.lang}.wikipedia.org for "${result.query}"${hitsNote}`);
  } else {
    lines.push(`# Nearby articles on ${result.lang}.wikipedia.org`);
  }

  if (result.suggestion) {
    lines.push(`Did you mean: **${result.suggestion}**?`);
  }

  if (result.results.length === 0) {
    lines.push("No matching articles found.");
  } else {
    result.results.forEach((item, i) => {
      const badges: string[] = [];
      if (item.isDisambiguation) badges.push("disambiguation");
      if (item.wikidataId) badges.push(item.wikidataId);
      if (item.distanceMeters !== undefined) badges.push(`${item.distanceMeters}m away`);
      const badgeText = badges.length > 0 ? ` [${badges.join(" | ")}]` : "";
      lines.push(`${i + 1}. **${item.title}**${badgeText}`);
      if (item.description) {
        lines.push(`   _${item.description}_`);
      }
      if (item.snippet) {
        lines.push(`   ${item.snippet}`);
      }
      lines.push(`   URL: ${item.url}`);
    });
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiInspect(
  client: WikimediaClient,
  args: {
    title: string;
    lang?: string | undefined;
    includeMedia?: boolean | undefined;
    includeTalkTopics?: boolean | undefined;
  },
  enterprise?: WikimediaEnterpriseClient
) {
  const metadata = await client.getPageMetadata(args.title, args.lang);

  const lines: string[] = [];
  lines.push(`# ${metadata.title} (${metadata.lang}.wikipedia.org)`);
  if (metadata.redirectedFrom) {
    lines.push(`_Redirected from "${metadata.redirectedFrom}"_`);
  }
  if (metadata.description) {
    lines.push(`**Description:** ${metadata.description}`);
  }

  const metaBits: string[] = [];
  if (metadata.wikidataId) metaBits.push(`Wikidata: ${metadata.wikidataId}`);
  if (metadata.revid) metaBits.push(`RevID: ${metadata.revid}`);
  if (metadata.lastModified) metaBits.push(`Updated: ${metadata.lastModified}`);
  metaBits.push(`Languages: ${metadata.languageCount}`);

  if (metadata.isDisambiguation) {
    lines.push(metaBits.join(" | "));
    lines.push(`URL: ${metadata.url}`);
    if (metadata.permalink) {
      lines.push(`Permalink: ${metadata.permalink}`);
    }
    lines.push("\n## Disambiguation Page");
    lines.push("This title is ambiguous. Choose one of the specific articles below:");
    for (const candidate of metadata.disambiguationCandidates ?? []) {
      const desc = candidate.description ? ` — ${candidate.description}` : "";
      lines.push(`- **${candidate.title}**${desc}`);
    }
    return {
      content: [{ type: "text" as const, text: lines.join("\n") }],
    };
  }

  // Fetch immutable revision HTML (plus optional WME, media, and Talk topics) in parallel
  const [html, wmeArticle, mediaResult, talkResult] = await Promise.all([
    client.getParsoidHtml(
      metadata.revid !== undefined
        ? { lang: metadata.lang, revid: metadata.revid }
        : { title: metadata.title, lang: metadata.lang }
    ),
    enterprise
      ? enterprise
          .getStructuredArticle(metadata.title, metadata.lang, metadata.revid)
          .catch((error: unknown) => {
            console.error(
              `[wikiatlas-mcp] Wikimedia Enterprise enrichment failed for "${metadata.title}", falling back to Parsoid:`,
              error instanceof Error ? error.message : error
            );
            return undefined;
          })
      : Promise.resolve(undefined),
    args.includeMedia
      ? client
          .getPageMedia(metadata.title, metadata.lang)
          .then((items) => ({ ok: true as const, items }))
          .catch((error: unknown) => {
            const msg = error instanceof Error ? error.message : String(error);
            console.error(`[wikiatlas-mcp] Media list fetch failed for "${metadata.title}":`, msg);
            return { ok: false as const, error: msg };
          })
      : Promise.resolve(undefined),
    args.includeTalkTopics
      ? metadata.talkId !== undefined
        ? client
            .getTalkTopics({ talkPageId: metadata.talkId, lang: metadata.lang })
            .then((topics) => ({ ok: true as const, topics }))
            .catch((error: unknown) => {
              const msg = error instanceof Error ? error.message : String(error);
              console.error(`[wikiatlas-mcp] Talk topics fetch failed for "${metadata.title}":`, msg);
              return { ok: false as const, error: msg };
            })
        : Promise.resolve({ ok: true as const, topics: undefined })
      : Promise.resolve(undefined),
  ]);
  const { structure } = parseParsoidHtml(html);

  metaBits.push(`Est. total tokens: ~${structure.estimatedTotalTokens.toLocaleString()}`);
  lines.push(metaBits.join(" | "));
  lines.push(`URL: ${metadata.url}`);
  if (metadata.permalink) {
    lines.push(`Permalink: ${metadata.permalink}`);
  }

  if (metadata.leadExtract) {
    lines.push("\n## Lead Summary");
    lines.push(metadata.leadExtract);
  }

  // Only use WME infobox when it matches the exact reported revid; take the whole infobox from one source
  const useWmeInfobox =
    wmeArticle !== undefined &&
    metadata.revid !== undefined &&
    wmeArticle.revid === metadata.revid &&
    Object.keys(wmeArticle.infobox).length > 0;
  const infoboxEntries = Object.entries(useWmeInfobox ? wmeArticle.infobox : structure.infobox);
  if (infoboxEntries.length > 0) {
    lines.push(
      useWmeInfobox ? "\n## Infobox (Wikimedia Enterprise)" : "\n## Infobox"
    );
    for (const [key, val] of infoboxEntries) {
      lines.push(`- **${key}:** ${val}`);
    }
  }

  if (structure.outline.length > 0) {
    lines.push("\n## Section Outline (use indices or names in `wiki_read`)");
    for (const sec of structure.outline) {
      const indent = "  ".repeat(Math.max(0, sec.level - 2));
      const tableNote = sec.tableCount > 0 ? `, ${sec.tableCount} table(s)` : "";
      lines.push(
        `${indent}- [${sec.index}] **${sec.heading}** (~${sec.estimatedTokens} tokens, ${sec.charCount} chars${tableNote})`
      );
    }
  }

  const trustNotes: string[] = [];
  if (structure.trust.citationNeededCount > 0) {
    trustNotes.push(`${structure.trust.citationNeededCount} inline [citation needed] tag(s)`);
  }
  if (metadata.protection.length > 0) {
    const prot = metadata.protection.map((p) => `${p.type}:${p.level}`).join(", ");
    trustNotes.push(`Protection: ${prot}`);
  }
  if (metadata.recentEditsWindowDays !== undefined) {
    trustNotes.push(
      `Edit velocity: ${metadata.recentRevisionsCount} recent edits in ${metadata.recentEditsWindowDays} day(s)`
    );
  }
  if (trustNotes.length > 0 || structure.trust.banners.length > 0) {
    lines.push("\n## Trust & Freshness Signals");
    for (const note of trustNotes) {
      lines.push(`- ${note}`);
    }
    for (const banner of structure.trust.banners) {
      lines.push(`- Banner: ${banner}`);
    }
  }

  if (args.includeMedia && mediaResult) {
    lines.push("\n## Media & Images");
    if (!mediaResult.ok) {
      lines.push(`_Media list unavailable (fetch failed: ${mediaResult.error})._`);
    } else if (mediaResult.items.length === 0) {
      lines.push("_No gallery media items found._");
    } else {
      for (const item of mediaResult.items) {
        const cap = item.caption ? ` — ${item.caption}` : "";
        const urlPart = item.url ? ` (${item.url})` : "";
        lines.push(`- **${item.title}** [${item.type}]${cap}${urlPart}`);
      }
    }
  }

  if (args.includeTalkTopics && talkResult) {
    lines.push("\n## Talk Page Discussion Topics");
    if (!talkResult.ok) {
      lines.push(`_Talk page topics unavailable (fetch failed: ${talkResult.error})._`);
    } else if (!talkResult.topics || talkResult.topics.topics.length === 0) {
      lines.push("_No Talk page discussions found._");
    } else {
      lines.push(
        `Talk page: ${talkResult.topics.talkTitle} (${talkResult.topics.totalTopics} discussion topics) — ${talkResult.topics.url}`
      );
      for (const topic of talkResult.topics.topics) {
        const indent = "  ".repeat(Math.max(0, topic.level - 2));
        lines.push(`${indent}- ${topic.heading}`);
      }
    }
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiRead(
  client: WikimediaClient,
  args: {
    title: string;
    lang?: string | undefined;
    sections?: Array<string | number> | undefined;
    includeTables?: boolean | undefined;
    tablesOnly?: boolean | undefined;
    includeCitations?: boolean | undefined;
    maxChars?: number | undefined;
    offset?: number | undefined;
    revid?: number | undefined;
  }
) {
  const resolved = await client.resolvePage(args.title, args.lang, args.revid);
  const html = await client.getParsoidHtml({
    lang: resolved.lang,
    revid: resolved.revid,
  });

  const { readSlice } = parseParsoidHtml(html);
  const sliceOptions: Parameters<typeof readSlice>[0] = {};
  if (args.sections !== undefined) sliceOptions.sections = args.sections;
  if (args.includeTables !== undefined) sliceOptions.includeTables = args.includeTables;
  if (args.tablesOnly !== undefined) sliceOptions.tablesOnly = args.tablesOnly;
  if (args.includeCitations !== undefined) sliceOptions.includeCitations = args.includeCitations;
  if (args.maxChars !== undefined) sliceOptions.maxChars = args.maxChars;
  if (args.offset !== undefined) sliceOptions.offset = args.offset;

  const slice = readSlice(sliceOptions);

  const lines: string[] = [];
  lines.push(`# ${resolved.title} (${resolved.lang}.wikipedia.org | revid ${resolved.revid})`);
  if (resolved.redirectedFrom) {
    lines.push(`_Redirected from "${resolved.redirectedFrom}"_`);
  }
  lines.push(`Permalink: ${resolved.permalink}`);

  if (slice.sectionsIncluded.length > 0) {
    lines.push(
      `Sections: ${slice.sectionsIncluded.map((s) => `[${s.index}] ${s.heading}`).join(", ")}`
    );
  }

  lines.push(
    `Slice: ${slice.returnedChars}/${slice.totalChars} chars (offset ${slice.offset}${
      slice.hasMore ? `, nextOffset ${slice.nextOffset}` : ", end of selection"
    })`
  );

  lines.push("");
  lines.push(slice.content || "_No matching content found for the requested sections._");

  if (slice.references.length > 0) {
    lines.push("\n## Cited References in This Slice");
    for (const ref of slice.references) {
      const linkPart = ref.url ? ` (${ref.url})` : "";
      const doiPart = ref.doi ? ` [DOI: ${ref.doi}]` : "";
      lines.push(`[${ref.label}] ${ref.text}${doiPart}${linkPart}`);
    }
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiBatchSummary(
  client: WikimediaClient,
  args: { titles: string[]; lang?: string | undefined }
) {
  const items = await client.batchSummaries(args.titles, args.lang);
  const lines: string[] = [];
  lines.push(`# Batch Summaries (${items.length} requested)`);

  for (const item of items) {
    if (!item.found) {
      lines.push(`\n## ${item.requestedTitle} — NOT FOUND`);
      continue;
    }
    const badges: string[] = [];
    if (item.isDisambiguation) badges.push("disambiguation");
    if (item.wikidataId) badges.push(item.wikidataId);
    const badgeStr = badges.length > 0 ? ` [${badges.join(" | ")}]` : "";
    lines.push(`\n## ${item.title}${badgeStr}`);
    if (item.redirectedFrom) {
      lines.push(`_Redirected from "${item.redirectedFrom}"_`);
    }
    if (item.description) {
      lines.push(`**Description:** ${item.description}`);
    }
    if (item.summary) {
      lines.push(item.summary);
    }
    if (item.url) {
      lines.push(`URL: ${item.url}`);
    }
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export function registerCoreTools(
  server: McpServer,
  client: WikimediaClient,
  enterprise?: WikimediaEnterpriseClient
): void {
  server.registerTool(
    "wiki_search",
    {
      title: "Search Wikipedia",
      description:
        "Search Wikipedia articles in a single round trip with short descriptions, snippets, disambiguation flags, Wikidata QIDs, or geographic proximity search.",
      inputSchema: wikiSearchSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiSearch(client, args)
  );

  server.registerTool(
    "wiki_inspect",
    {
      title: "Inspect Wikipedia Article Structure",
      description:
        "Inspect a Wikipedia article BEFORE reading it in full. Returns canonical title, disambiguation candidates (if ambiguous), lead summary, parsed Infobox, nested section outline with token budgets & table counts, Wikidata QID, revid permalink, trust/freshness signals, and optional media list or Talk page discussion topics.",
      inputSchema: wikiInspectSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiInspect(client, args, enterprise)
  );

  server.registerTool(
    "wiki_read",
    {
      title: "Read Wikipedia Sections & Tables",
      description:
        "Surgically read specific Wikipedia sections or parsed Markdown tables with character budgets, pagination, verified revid support, and inline citations mapped to exact resolved references for only the returned slice.",
      inputSchema: wikiReadSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiRead(client, args)
  );

  server.registerTool(
    "wiki_batch_summary",
    {
      title: "Batch Summarize Wikipedia Articles",
      description:
        "Fetch concise summaries, descriptions, coordinates, disambiguation flags, and Wikidata QIDs for up to 20 Wikipedia titles in a single Wikimedia API call.",
      inputSchema: wikiBatchSummarySchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiBatchSummary(client, args)
  );
}
