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
    .enum(["revisions", "languages"])
    .describe(
      '"revisions": diff two historical revision IDs. "languages": compare coverage and section outlines across two Wikipedia language editions.'
    ),
  lang: z
    .string()
    .optional()
    .describe("Source Wikipedia language edition code (default 'en')."),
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
  // Cross-language comparison parameters
  title: singleTitleSchema
    .optional()
    .describe("Source article title (required when mode='languages')."),
  targetLang: z
    .string()
    .optional()
    .describe("Target Wikipedia language code to compare against (required when mode='languages')."),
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
    mode: "revisions" | "languages";
    lang?: string | undefined;
    fromRevid?: number | undefined;
    toRevid?: number | undefined;
    maxChanges?: number | undefined;
    title?: string | undefined;
    targetLang?: string | undefined;
  }
) {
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
      title: "Compare Wikipedia Revisions or Language Editions",
      description:
        'Compare either two historical revisions (mode="revisions" with fromRevid/toRevid) or two Wikipedia language editions of the same topic (mode="languages" with title/lang/targetLang) to inspect coverage and section differences.',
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
}
