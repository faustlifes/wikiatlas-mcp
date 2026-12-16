# wikiatlas-mcp

A token-efficient, structured **Wikipedia & Wikidata Model Context Protocol (MCP)** server designed for AI agents and research workflows.

Unlike thin wrappers that dump raw article text or strip away tables and citations, **wikiatlas-mcp** uses **progressive disclosure** (inspect structure before reading), parses **Parsoid HTML** for infoboxes/tables/inline citations, fuses **Wikidata** structured facts, and follows modern Wikimedia API etiquette (`User-Agent`, `ETag`, batching, and `429 Retry-After` backoff).

## Why `wikiatlas-mcp`?

- **Progressive disclosure (no context bloat):** Inspect an article's lead, infobox, section outline (with character budgets), disambiguation candidates, and trust signals before pulling specific sections.
- **Structured data preserved:** Extracts infoboxes, Markdown/JSON tables, and inline `[n]` citation mappings directly from Parsoid HTML rather than lossy plaintext extracts.
- **Wikipedia + Wikidata fusion:** Bridges articles to their `wikibase_item` QID for structured dates, metrics, coordinates, and identifiers.
- **Provenance & trust signals:** Returns immutable `revid` permalinks alongside quality class, maintenance banners (`disputed`, `citation needed`, `outdated`), protection status, and edit velocity.
- **Multi-language & cross-edition research:** Per-call `lang` support plus cross-language section and coverage comparisons.
- **Wikimedia-friendly networking:** Uses Action API generators and batched lookups (`titles=A|B|C`), strict `User-Agent` headers, conditional `ETag` caching, and `429` backoff.

## Planned Toolset

| Tool | Purpose |
| :--- | :--- |
| `wiki_search` | Single-round-trip search (`generator=search`) with short descriptions, snippets, disambiguation flags, optional pageview ranking, and geosearch. |
| `wiki_inspect` | Compact article overview: canonical title, redirect/disambiguation resolution, lead summary, parsed infobox, section TOC with sizes, trust signals, Wikidata QID, and `revid`. |
| `wiki_read` | Surgical reader for specific sections, parsed tables, or paginated prose with `max_chars` budgets, inline citations, and historical `revid` support. |
| `wiki_batch_summary` | Fetch summaries, metadata, and Wikidata QIDs for up to 20 titles in a single Wikimedia API call. |
| `wiki_facts` | Structured Wikidata entity claims fused with Wikipedia infobox attributes. |
| `wiki_compare` | Compare two historical revisions (diff) or compare article structure/coverage across two language editions. |
| `wiki_graph` | Explore outgoing links, backlinks (`linkshere`), category members, and pageview trends. |

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

Run locally in development mode (STDIO transport):

```bash
npm run dev
```

## MCP Client Configuration

```json
{
  "mcpServers": {
    "wikiatlas": {
      "command": "npx",
      "args": ["-y", "wikiatlas-mcp"]
    }
  }
}
```

## License

[MIT](./LICENSE)
