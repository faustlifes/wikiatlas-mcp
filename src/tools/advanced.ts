import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WikidataClient } from "../client/wikidata.js";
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

export const wikiFactsSchema = {
  title: singleTitleSchema
    .optional()
    .describe("Wikipedia article title (mutually exclusive with `wikidataId`; resolves its Wikidata QID automatically)."),
  wikidataId: z
    .string()
    .regex(/^Q\d+$/i, 'Wikidata ID must match format "Q..." (e.g. "Q28865").')
    .optional()
    .describe("Direct Wikidata entity QID (mutually exclusive with `title`)."),
  lang: z
    .string()
    .optional()
    .describe("Language code for labels and Wikipedia lookup (default 'en')."),
  includeInfobox: z
    .boolean()
    .optional()
    .describe("When `title` is provided, also fuse the Wikipedia article's parsed Infobox (default true)."),
  maxFacts: z
    .number()
    .int()
    .min(1)
    .max(60)
    .optional()
    .describe("Maximum Wikidata claim properties to return (1-60, default 25)."),
};

export const wikiCompareSchema = {
  mode: z
    .enum(["history", "revisions", "languages"])
    .describe(
      '"history": list recent revision IDs, editors, sizes, and edit summaries for an article. "revisions": diff two historical revision IDs. "languages": compare coverage and section outlines across two Wikipedia language editions.'
    ),
  lang: z
    .string()
    .optional()
    .describe("Source Wikipedia language edition code (default configured language)."),
  // Revision diff parameters
  fromRevid: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Base revision ID (required when mode='revisions')."),
  toRevid: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Target revision ID (required when mode='revisions')."),
  maxChanges: z
    .number()
    .int()
    .min(10)
    .max(200)
    .optional()
    .describe("Maximum diff lines to return in revisions mode (default 80)."),
  // History & Cross-language comparison parameters
  title: singleTitleSchema
    .optional()
    .describe("Source article title (required when mode='history' or mode='languages')."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Maximum revisions to list when mode='history' (1-50, default 15)."),
  targetLang: z
    .string()
    .optional()
    .describe("Target Wikipedia language code to compare against (required when mode='languages')."),
};

export const wikiFeedSchema = {
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (default configured language)."),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format (e.g. "2026-12-17").')
    .optional()
    .describe("Optional UTC date in YYYY-MM-DD format (defaults to today)."),
  sections: z
    .array(z.enum(["tfa", "mostread", "news", "onthisday", "image"]))
    .optional()
    .describe(
      'Feed sections to include: "tfa" (Today\'s Featured Article), "mostread" (trending articles), "news" (In the News), "onthisday" (historical events), "image" (Picture of the Day). Defaults to ["tfa", "mostread", "news", "onthisday"].'
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Maximum items per list section (1-25, default 10)."),
};

export const wikiGraphSchema = {
  title: singleTitleSchema.describe(
    'Wikipedia article title (or "Category:..." to list category members).'
  ),
  lang: z
    .string()
    .optional()
    .describe("Wikipedia language edition code (default 'en')."),
  includeLinks: z
    .boolean()
    .optional()
    .describe("Include outgoing wiki links from this article (default true)."),
  includeBacklinks: z
    .boolean()
    .optional()
    .describe("Include incoming links (pages linking to this article, default true)."),
  includeCategories: z
    .boolean()
    .optional()
    .describe("Include article categories (default true)."),
  includePageviews: z
    .boolean()
    .optional()
    .describe("Include recent daily pageview analytics summary (default true)."),
  pageviewDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("Trailing days for pageview stats (1-365, default 30)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum items per list (links, backlinks, categories, members; 1-100, default 25)."),
};

export async function handleWikiFacts(
  wikimedia: WikimediaClient,
  wikidata: WikidataClient,
  args: {
    title?: string | undefined;
    wikidataId?: string | undefined;
    lang?: string | undefined;
    includeInfobox?: boolean | undefined;
    maxFacts?: number | undefined;
  }
) {
  if (!args.title && !args.wikidataId) {
    throw new Error("Provide either `title` or `wikidataId` to wiki_facts.");
  }
  if (args.title && args.wikidataId) {
    throw new Error(
      "Provide either `title` or `wikidataId` to wiki_facts, not both (avoids mixing an article's infobox with an unrelated Wikidata entity)."
    );
  }

  let qid = args.wikidataId;
  let wikiPage: { title: string; lang: string; revid?: number; wikidataId?: string; url: string } | undefined;
  let infobox: Record<string, string> = {};

  if (args.title) {
    wikiPage = await wikimedia.getWikidataId(args.title, args.lang);
    if (!qid) {
      qid = wikiPage.wikidataId;
    }
    if ((args.includeInfobox ?? true) && wikiPage.revid !== undefined) {
      const html = await wikimedia.getParsoidHtml({ lang: wikiPage.lang, revid: wikiPage.revid });
      infobox = parseParsoidHtml(html).structure.infobox;
    }
  }

  const lines: string[] = [];
  if (qid) {
    const entity = await wikidata.getEntityFacts(qid, {
      lang: args.lang,
      maxFacts: args.maxFacts,
    });
    lines.push(`# ${entity.label} (${entity.id})`);
    if (entity.redirectedFrom) {
      lines.push(`_Redirected from ${entity.redirectedFrom}_`);
    }
    if (entity.description) {
      lines.push(`**Description:** ${entity.description}`);
    }
    if (entity.aliases.length > 0) {
      lines.push(`**Also known as:** ${entity.aliases.join(", ")}`);
    }
    lines.push(`Wikidata URL: ${entity.url}`);
    if (wikiPage) {
      lines.push(`Wikipedia URL: ${wikiPage.url}`);
    }

    if (entity.facts.length > 0) {
      lines.push("\n## Structured Wikidata Facts");
      for (const fact of entity.facts) {
        lines.push(`- **${fact.propertyLabel} (${fact.propertyId}):** ${fact.values.join("; ")}`);
      }
    }

    if (entity.externalIds.length > 0) {
      lines.push("\n## External Identifiers");
      for (const ext of entity.externalIds) {
        lines.push(`- **${ext.propertyLabel} (${ext.propertyId}):** ${ext.value}`);
      }
    }
  } else if (wikiPage) {
    lines.push(`# ${wikiPage.title} (${wikiPage.lang}.wikipedia.org)`);
    lines.push("_No linked Wikidata entity (`wikibase_item`) was found for this article._");
    lines.push(`Wikipedia URL: ${wikiPage.url}`);
  }

  const infoboxEntries = Object.entries(infobox);
  if (infoboxEntries.length > 0) {
    lines.push("\n## Wikipedia Infobox");
    for (const [k, v] of infoboxEntries) {
      lines.push(`- **${k}:** ${v}`);
    }
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiCompare(
  wikimedia: WikimediaClient,
  args: {
    mode: "history" | "revisions" | "languages";
    lang?: string | undefined;
    fromRevid?: number | undefined;
    toRevid?: number | undefined;
    maxChanges?: number | undefined;
    title?: string | undefined;
    limit?: number | undefined;
    targetLang?: string | undefined;
  }
) {
  if (args.mode === "history") {
    if (!args.title) {
      throw new Error('`title` is required when mode="history".');
    }
    const history = await wikimedia.getRevisionHistory(args.title, args.lang, args.limit ?? 15);
    const lines: string[] = [];
    lines.push(`# Revision History: ${history.title} (${history.lang}.wikipedia.org)`);
    lines.push(`URL: ${history.url}`);
    lines.push(
      `_Pass any two revids to \`wiki_compare(mode="revisions", fromRevid=..., toRevid=...)\` or read a specific revision via \`wiki_read(revid=...)\`._`
    );

    if (history.revisions.length === 0) {
      lines.push("\n_No revisions found._");
    } else {
      lines.push("");
      for (const rev of history.revisions) {
        const delta = rev.sizeHidden
          ? " (size hidden)"
          : rev.sizeDelta !== undefined
            ? ` (${rev.sizeDelta >= 0 ? "+" : ""}${rev.sizeDelta} B)`
            : "";
        const user = rev.userHidden ? " by (hidden)" : rev.user ? ` by ${rev.user}` : "";
        const tags = rev.tags.length > 0 ? ` [${rev.tags.slice(0, 3).join(", ")}]` : "";
        const comment = rev.commentHidden
          ? " — (comment hidden)"
          : rev.comment
            ? ` — ${rev.comment}`
            : "";
        lines.push(`- **${rev.revid}** (${rev.timestamp})${user}${delta}${tags}${comment}`);
      }
    }

    return {
      content: [{ type: "text" as const, text: lines.join("\n") }],
    };
  }

  if (args.mode === "revisions") {
    if (args.fromRevid === undefined || args.toRevid === undefined) {
      throw new Error('`fromRevid` and `toRevid` are required when mode="revisions".');
    }
    const diff = await wikimedia.compareRevisions(
      args.fromRevid,
      args.toRevid,
      args.lang,
      args.maxChanges ?? 80
    );

    const lines: string[] = [];
    const titleLabel = diff.to.title ?? diff.from.title ?? "Revision comparison";
    lines.push(`# Diff: ${titleLabel} (${diff.lang}.wikipedia.org)`);
    lines.push(`From revid **${diff.from.id}** -> To revid **${diff.to.id}**`);
    lines.push(
      `Compare URL: https://${diff.lang}.wikipedia.org/w/index.php?diff=${diff.to.id}&oldid=${diff.from.id}`
    );

    if (diff.changes.length === 0) {
      lines.push("\n_No textual differences found between these revisions._");
    } else {
      lines.push("\n## Changes");
      for (const ch of diff.changes) {
        const prefix =
          ch.type === "added" ? "+" : ch.type === "removed" ? "-" : ch.type === "changed" ? "~" : " ";
        const ln = ch.lineNumber !== undefined ? `L${ch.lineNumber} ` : "";
        lines.push(`${prefix} ${ln}${ch.text}`);
      }
      if (diff.truncated) {
        lines.push("\n_(diff truncated; increase `maxChanges` to inspect more lines)_");
      }
    }

    return {
      content: [{ type: "text" as const, text: lines.join("\n") }],
    };
  }

  // mode === "languages"
  if (!args.title || !args.targetLang) {
    throw new Error('`title` and `targetLang` are required when mode="languages".');
  }
  const sourceLang = args.lang ?? wikimedia.defaultLang;
  const langlink = await wikimedia.getLanglinkTarget(args.title, sourceLang, args.targetLang);
  if (!langlink) {
    return {
      content: [
        {
          type: "text" as const,
          text: `No corresponding article for "${args.title}" (${sourceLang}.wikipedia.org) was found on ${args.targetLang}.wikipedia.org.`,
        },
      ],
    };
  }

  const [sourceMeta, targetMeta] = await Promise.all([
    wikimedia.getPageMetadata(langlink.sourceTitle, sourceLang),
    wikimedia.getPageMetadata(langlink.targetTitle, langlink.targetLang),
  ]);

  const [sourceHtml, targetHtml] = await Promise.all([
    wikimedia.getParsoidHtml(
      sourceMeta.revid !== undefined
        ? { lang: sourceMeta.lang, revid: sourceMeta.revid }
        : { title: sourceMeta.title, lang: sourceMeta.lang }
    ),
    wikimedia.getParsoidHtml(
      targetMeta.revid !== undefined
        ? { lang: targetMeta.lang, revid: targetMeta.revid }
        : { title: targetMeta.title, lang: targetMeta.lang }
    ),
  ]);

  const sourceStruct = parseParsoidHtml(sourceHtml).structure;
  const targetStruct = parseParsoidHtml(targetHtml).structure;

  const lines: string[] = [];
  lines.push(
    `# Cross-Language Comparison: ${sourceMeta.title} (${sourceMeta.lang}) vs ${targetMeta.title} (${targetMeta.lang})`
  );
  lines.push(
    `- **${sourceMeta.lang}.wikipedia:** ~${sourceStruct.estimatedTotalTokens.toLocaleString()} tokens, ${sourceStruct.outline.length} sections, ${sourceStruct.tables.length} tables, ${sourceStruct.references.size} refs (${sourceMeta.url})`
  );
  lines.push(
    `- **${targetMeta.lang}.wikipedia:** ~${targetStruct.estimatedTotalTokens.toLocaleString()} tokens, ${targetStruct.outline.length} sections, ${targetStruct.tables.length} tables, ${targetStruct.references.size} refs (${targetMeta.url})`
  );

  if (sourceMeta.leadExtract) {
    lines.push(`\n## Lead (${sourceMeta.lang})`);
    lines.push(sourceMeta.leadExtract.slice(0, 600));
  }
  if (targetMeta.leadExtract) {
    lines.push(`\n## Lead (${targetMeta.lang})`);
    lines.push(targetMeta.leadExtract.slice(0, 600));
  }

  lines.push(`\n## Section Outline (${sourceMeta.lang})`);
  for (const s of sourceStruct.outline) {
    const indent = "  ".repeat(Math.max(0, s.level - 2));
    lines.push(`${indent}- [${s.index}] ${s.heading} (~${s.estimatedTokens} tokens)`);
  }

  lines.push(`\n## Section Outline (${targetMeta.lang})`);
  for (const s of targetStruct.outline) {
    const indent = "  ".repeat(Math.max(0, s.level - 2));
    lines.push(`${indent}- [${s.index}] ${s.heading} (~${s.estimatedTokens} tokens)`);
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiGraph(
  wikimedia: WikimediaClient,
  args: {
    title: string;
    lang?: string | undefined;
    includeLinks?: boolean | undefined;
    includeBacklinks?: boolean | undefined;
    includeCategories?: boolean | undefined;
    includePageviews?: boolean | undefined;
    pageviewDays?: number | undefined;
    limit?: number | undefined;
  }
) {
  const graph = await wikimedia.getPageGraph(args);
  const lines: string[] = [];
  lines.push(`# Knowledge Graph & Signals: ${graph.title} (${graph.lang}.wikipedia.org)`);
  lines.push(`URL: ${graph.url}`);

  if (graph.pageviews) {
    const pv = graph.pageviews;
    lines.push(`\n## Pageviews (${pv.startDate} to ${pv.endDate}, ${pv.days}-day window)`);
    lines.push(`- **Total views:** ${pv.totalViews.toLocaleString("en-US")}`);
    lines.push(`- **Daily average:** ${pv.averageDailyViews.toLocaleString("en-US")}/day`);
    if (pv.peakDay) {
      lines.push(`- **Peak day:** ${pv.peakDay.date} (${pv.peakDay.views.toLocaleString("en-US")} views)`);
    }
  } else if (graph.pageviewsError) {
    lines.push(`\n## Pageviews`);
    lines.push(`_${graph.pageviewsError}_`);
  }

  if (graph.categories && graph.categories.length > 0) {
    lines.push(`\n## Categories (${graph.categories.length})`);
    lines.push(graph.categories.join(", "));
  }

  if (graph.categoryMembers && graph.categoryMembers.length > 0) {
    lines.push(`\n## Category Members (${graph.categoryMembers.length})`);
    for (const member of graph.categoryMembers) {
      lines.push(`- ${member}`);
    }
  }

  if (graph.outgoingLinks && graph.outgoingLinks.length > 0) {
    lines.push(`\n## Outgoing Links (${graph.outgoingLinks.length}, alphabetical)`);
    lines.push(graph.outgoingLinks.join(", "));
  }

  if (graph.backlinks && graph.backlinks.length > 0) {
    lines.push(`\n## Incoming Links / Backlinks (${graph.backlinks.length}, by page ID)`);
    lines.push(graph.backlinks.join(", "));
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export async function handleWikiFeed(
  wikimedia: WikimediaClient,
  args: {
    lang?: string | undefined;
    date?: string | undefined;
    sections?: Array<"tfa" | "mostread" | "news" | "onthisday" | "image"> | undefined;
    limit?: number | undefined;
  }
) {
  const feed = await wikimedia.getFeaturedFeed({
    lang: args.lang,
    date: args.date,
    limit: args.limit,
  });
  const wanted = new Set(args.sections ?? ["tfa", "mostread", "news", "onthisday"]);

  const lines: string[] = [];
  lines.push(`# Wikipedia Daily Feed (${feed.lang}.wikipedia.org | ${feed.date})`);

  if (wanted.has("tfa") && feed.tfa) {
    lines.push(`\n## Today's Featured Article: ${feed.tfa.title}`);
    if (feed.tfa.description) lines.push(`_${feed.tfa.description}_`);
    if (feed.tfa.extract) lines.push(feed.tfa.extract);
    if (feed.tfa.url) lines.push(`URL: ${feed.tfa.url}`);
  }

  if (wanted.has("mostread")) {
    if (feed.mostread.length > 0) {
      const dateNote = feed.mostreadDate ? `, data for ${feed.mostreadDate}` : "";
      lines.push(`\n## Most Read / Trending (${feed.mostread.length}${dateNote})`);
      feed.mostread.forEach((item, i) => {
        const desc = item.description ? ` — ${item.description}` : "";
        lines.push(`${i + 1}. **${item.title}** (${item.views.toLocaleString("en-US")} views)${desc}`);
      });
    } else {
      lines.push("\n## Most Read / Trending");
      lines.push("_Most Read / Trending is not yet published for this date._");
    }
  }

  if (wanted.has("news") && feed.news.length > 0) {
    lines.push(`\n## In the News (${feed.news.length})`);
    for (const item of feed.news) {
      const linkTitles = item.links.map((l) => l.title).join(", ");
      lines.push(`- ${item.story}${linkTitles ? ` [${linkTitles}]` : ""}`);
    }
  }

  if (wanted.has("onthisday") && feed.onthisday.length > 0) {
    lines.push(`\n## On This Day (${feed.onthisday.length})`);
    for (const item of feed.onthisday) {
      const pageTitles = item.pages.map((p) => p.title).join(", ");
      lines.push(`- **${item.year}:** ${item.text}${pageTitles ? ` [${pageTitles}]` : ""}`);
    }
  }

  if (wanted.has("image") && feed.image) {
    lines.push(`\n## Picture of the Day: ${feed.image.title}`);
    if (feed.image.description) lines.push(feed.image.description);
    if (feed.image.url) lines.push(`URL: ${feed.image.url}`);
  }

  return {
    content: [{ type: "text" as const, text: lines.join("\n") }],
  };
}

export function registerAdvancedTools(
  server: McpServer,
  wikimedia: WikimediaClient,
  wikidata: WikidataClient
): void {
  server.registerTool(
    "wiki_facts",
    {
      title: "Get Structured Wikipedia + Wikidata Facts",
      description:
        "Resolve a Wikipedia article's Wikidata QID (or query a QID directly) to return clean, label-resolved structured facts (dates, metrics, coordinates, official links, external IDs) optionally fused with the article's parsed Infobox.",
      inputSchema: wikiFactsSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiFacts(wikimedia, wikidata, args)
  );

  server.registerTool(
    "wiki_compare",
    {
      title: "Inspect Revision History, Diffs, or Language Editions",
      description:
        'List recent revision IDs and edit summaries (mode="history"), diff two historical revisions (mode="revisions"), or compare coverage and section outlines across two Wikipedia language editions (mode="languages").',
      inputSchema: wikiCompareSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiCompare(wikimedia, args)
  );

  server.registerTool(
    "wiki_graph",
    {
      title: "Explore Wikipedia Links, Categories & Pageviews",
      description:
        'Explore an article\'s knowledge graph: outgoing links, backlinks (incoming links), categories (or members of a "Category:..." page), and recent daily pageview traffic trends.',
      inputSchema: wikiGraphSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiGraph(wikimedia, args)
  );

  server.registerTool(
    "wiki_feed",
    {
      title: "Get Wikipedia Daily Featured, Trending & On This Day Feed",
      description:
        "Fetch Wikipedia's daily curated feed for any date and language edition: Today's Featured Article, Most Read (trending) articles with view counts, In the News, On This Day historical events, and Picture of the Day.",
      inputSchema: wikiFeedSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => handleWikiFeed(wikimedia, args)
  );
}
