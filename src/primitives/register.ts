import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WikimediaClient } from "../client/wikimedia.js";
import { parseParsoidHtml } from "../parser/parsoid.js";
import { handleWikiInspect, handleWikiRead } from "../tools/register.js";

function decodeTemplateVar(raw: string | string[] | undefined): string {
  const val = Array.isArray(raw) ? raw[0] ?? "" : raw ?? "";
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function registerResourcesAndPrompts(
  server: McpServer,
  wikimedia: WikimediaClient
): void {
  // 1. Resource Template: Article Outline
  server.registerResource(
    "wiki-article-outline",
    new ResourceTemplate("wiki://{lang}/page/{title}/outline", { list: undefined }),
    {
      title: "Wikipedia Article Outline",
      description: "Compact article inspection: lead summary, infobox, section outline with token counts, and trust signals.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const lang = decodeTemplateVar(variables["lang"]);
      const title = decodeTemplateVar(variables["title"]);
      const result = await handleWikiInspect(wikimedia, { title, lang });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: result.content[0]?.text ?? "",
          },
        ],
      };
    }
  );

  // 2. Resource Template: Article Infobox (JSON)
  server.registerResource(
    "wiki-article-infobox",
    new ResourceTemplate("wiki://{lang}/page/{title}/infobox", { list: undefined }),
    {
      title: "Wikipedia Article Infobox",
      description: "Parsed key-value infobox extracted from Parsoid HTML as JSON.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const lang = decodeTemplateVar(variables["lang"]);
      const title = decodeTemplateVar(variables["title"]);
      const resolved = await wikimedia.resolvePage(title, lang);
      const html = await wikimedia.getParsoidHtml({ lang: resolved.lang, revid: resolved.revid });
      const { structure } = parseParsoidHtml(html);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(
              {
                title: resolved.title,
                lang: resolved.lang,
                revid: resolved.revid,
                permalink: resolved.permalink,
                infobox: structure.infobox,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 3. Resource Template: Article Data Tables (Markdown)
  server.registerResource(
    "wiki-article-tables",
    new ResourceTemplate("wiki://{lang}/page/{title}/tables", { list: undefined }),
    {
      title: "Wikipedia Article Tables",
      description: "Parsed Markdown data tables from a Wikipedia article.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const lang = decodeTemplateVar(variables["lang"]);
      const title = decodeTemplateVar(variables["title"]);
      const result = await handleWikiRead(wikimedia, { title, lang, tablesOnly: true });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: result.content[0]?.text ?? "",
          },
        ],
      };
    }
  );

  // 4. Resource Template: Specific Article Section
  server.registerResource(
    "wiki-article-section",
    new ResourceTemplate("wiki://{lang}/page/{title}/section/{index}", { list: undefined }),
    {
      title: "Wikipedia Article Section",
      description: "Surgical section reader by numeric index or heading name with inline citations.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const lang = decodeTemplateVar(variables["lang"]);
      const title = decodeTemplateVar(variables["title"]);
      const indexRaw = decodeTemplateVar(variables["index"]);
      const sectionSelector = /^\d+$/.test(indexRaw) ? Number(indexRaw) : indexRaw;
      const result = await handleWikiRead(wikimedia, {
        title,
        lang,
        sections: [sectionSelector],
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: result.content[0]?.text ?? "",
          },
        ],
      };
    }
  );

  // Prompts
  server.registerPrompt(
    "fact_check",
    {
      title: "Fact-Check a Claim with Wikipedia & Wikidata",
      description:
        "Verifies a factual claim using progressive disclosure, inline citation provenance, trust banners, and Wikidata structured facts.",
      argsSchema: {
        claim: z.string().min(1).describe("The factual claim to verify."),
        lang: z.string().optional().describe("Wikipedia language edition (default 'en')."),
      },
    },
    ({ claim, lang }) => {
      const edition = lang ?? wikimedia.defaultLang;
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Fact-check the following claim using wikiatlas-mcp on ${edition}.wikipedia.org:`,
                `> ${claim}`,
                "",
                "Follow this workflow:",
                "1. Use `wiki_search` to find the most relevant canonical article(s).",
                "2. Call `wiki_inspect` first to check the infobox, section outline, and any trust/freshness warnings (`[citation needed]`, disputed/outdated banners).",
                "3. Use `wiki_read` with targeted `sections` and `includeCitations: true` to read only the relevant passages.",
                "4. Cross-check key dates/numbers/entities with `wiki_facts` (Wikidata).",
                "5. Deliver a concise verdict (Supported / Refuted / Partially Supported / Unverified) with exact `revid` permalinks and the resolved primary source citations.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    "compare_editions",
    {
      title: "Compare Two Wikipedia Language Editions",
      description:
        "Compares how a topic is covered across two Wikipedia language editions, highlighting unique sections and framing differences.",
      argsSchema: {
        title: z.string().min(1).describe("Article title in the source language."),
        lang: z.string().min(2).describe("Source language code (e.g. 'en')."),
        targetLang: z.string().min(2).describe("Target language code (e.g. 'de', 'uk', 'ja')."),
      },
    },
    ({ title, lang, targetLang }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Compare Wikipedia coverage of "${title}" between ${lang}.wikipedia.org and ${targetLang}.wikipedia.org:`,
              `1. Call \`wiki_compare\` with \`mode: "languages"\`, \`title: "${title}"\`, \`lang: "${lang}"\`, \`targetLang: "${targetLang}"\`.`,
              "2. Identify notable sections present in one edition but absent in the other.",
              "3. Use `wiki_read` to inspect up to 2–3 key differing sections.",
              "4. Summarize coverage depth, unique local details, and any differences in emphasis or sources.",
            ].join("\n"),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "entity_dossier",
    {
      title: "Build a Structured Entity Dossier",
      description:
        "Builds a concise, cited dossier combining Wikipedia overview, Wikidata structured claims, and traffic/graph signals.",
      argsSchema: {
        topic: z.string().min(1).describe("Person, organization, place, or concept to profile."),
        lang: z.string().optional().describe("Wikipedia language edition (default 'en')."),
      },
    },
    ({ topic, lang }) => {
      const edition = lang ?? wikimedia.defaultLang;
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Build a concise, well-cited dossier on "${topic}" (${edition}.wikipedia.org):`,
                "1. Resolve the canonical article with `wiki_search` (if needed) and call `wiki_inspect`.",
                "2. Call `wiki_facts` to fuse Wikidata structured properties with the Wikipedia infobox.",
                "3. Call `wiki_graph` to gather recent 30-day pageview attention, categories, and a sample of outgoing/incoming links.",
                "4. Pull 1–2 essential sections via `wiki_read` if needed for context.",
                "5. Present a structured summary with key facts, notable context, traffic/graph signals, and `revid` permalink.",
              ].join("\n"),
            },
          },
        ],
      };
    }
  );
}
