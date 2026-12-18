# wikiatlas-mcp

A token-efficient, structured **Wikipedia & Wikidata Model Context Protocol (MCP)** server designed for AI agents and research workflows.

Unlike thin wrappers that dump raw article text or strip away tables and citations, **wikiatlas-mcp** uses **progressive disclosure** (inspect structure before reading), parses **Parsoid HTML** for infoboxes/tables/inline citations, fuses **Wikidata** structured facts, and follows modern Wikimedia API etiquette (`User-Agent`, byte-bounded LRU + `ETag` cache, batching, and `429 Retry-After` backoff).

## Why `wikiatlas-mcp`?

- **Progressive disclosure (no context bloat):** Inspect an article's lead, infobox, nested section outline (with token budgets & table counts), disambiguation candidates, and trust signals before pulling specific sections.
- **Structured data preserved:** Extracts infoboxes, Markdown/JSON tables, and exact inline citation mappings (`a[href]` fragment -> `li#cite_note-...`) directly from Parsoid HTML rather than lossy plaintext extracts.
- **Wikipedia + Wikidata fusion:** Bridges articles to their `wikibase_item` QID and resolves property/entity labels in batched calls for clean dates, metrics, coordinates, and identifiers.
- **Provenance & trust signals:** Returns immutable `revid` permalinks matching the exact fetched revision alongside protection status, maintenance banners, `[citation needed]` counts, and edit velocity.
- **Multi-language & cross-edition research:** Per-call `lang` support plus cross-language section and coverage comparisons.
- **Wikimedia-friendly networking:** Uses Action API generators and batched lookups (`titles=A|B|C`), strict `User-Agent` headers, byte-bounded `ETag` caching, and capped `429`/network-error retries.

## Tools (8 Read-Only Tools)

| Tool | Purpose |
| :--- | :--- |
| `wiki_search` | Single-round-trip search (`generator=search`) with short descriptions, snippets, disambiguation flags, Wikidata QIDs, or geographic proximity search (`near`). |
| `wiki_inspect` | Compact article overview: canonical title, redirect/disambiguation resolution, lead summary, parsed infobox, nested section outline with token budgets, trust signals, Wikidata QID, `revid`, plus optional `includeMedia` (images/captions) and `includeTalkTopics` (Talk page discussions). |
| `wiki_read` | Surgical reader for specific sections or parsed Markdown tables with `maxChars`/offset pagination, verified immutable `revid` reads, and slice-scoped inline citations. |
| `wiki_batch_summary` | Fetch summaries, descriptions, coordinates, disambiguation flags, and Wikidata QIDs for up to 20 titles in a single Wikimedia API call. |
| `wiki_facts` | Resolve a Wikipedia article's Wikidata QID (or query a QID directly) for label-resolved structured facts optionally fused with the article's parsed Infobox. |
| `wiki_compare` | List recent revision history with byte deltas & edit summaries (`mode="history"`), diff two historical revisions (`mode="revisions"`), or compare coverage and section outlines across two Wikipedia language editions (`mode="languages"`). |
| `wiki_graph` | Explore outgoing links, backlinks (`linkshere`), categories (or `Category:...` members), and recent Wikimedia Analytics daily pageview trends. |
| `wiki_feed` | Fetch Wikipedia's daily curated feed for any date and language edition: Today's Featured Article, Most Read (trending) articles with views, In the News, On This Day, and Picture of the Day. |

## MCP Resource Templates

- `wiki://{lang}/page/{title}/outline` — Compact article outline, metadata, and trust signals (`text/markdown`)
- `wiki://{lang}/page/{title}/infobox` — Parsed infobox key-value pairs (`application/json`)
- `wiki://{lang}/page/{title}/tables` — Parsed Markdown data tables (`text/markdown`)
- `wiki://{lang}/page/{title}/section/{index}` — Specific section content with inline citations (`text/markdown`)

## MCP Prompts

- `fact_check` — Guided claim verification with progressive disclosure, trust banners, inline citations, and Wikidata cross-checks.
- `compare_editions` — Structured comparison across two Wikipedia language editions.
- `entity_dossier` — Concise cited dossier fusing Wikipedia overview, Wikidata facts, and traffic/graph signals.

## Configuration (Optional Environment Variables)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `WIKIATLAS_USER_AGENT` | `wikiatlas-mcp/0.1.0 (...)` | Custom Wikimedia-compliant `User-Agent` header. |
| `WIKIATLAS_CONTACT` | Repo URL | Contact email or URL embedded in the default `User-Agent`. |
| `WIKIATLAS_DEFAULT_LANG` | `en` | Default Wikipedia language edition. |
| `WIKIATLAS_MAX_RPM` | `150` | Client-side rate limit (requests/min, `1`–`10000`). |
| `WIKIATLAS_TIMEOUT_MS` | `15000` (15 s) | Per-request HTTP timeout in milliseconds (`100`–`120000`). |
| `WIKIATLAS_CACHE_MAX_ENTRIES` | `250` | Maximum cached entries in the in-memory LRU/`ETag` cache (`1`–`10000`). |
| `WIKIATLAS_CACHE_MAX_BYTES` | `33554432` (32 MB) | Byte-size budget for the in-memory LRU/`ETag` cache. |
| `WIKIATLAS_CACHE_TTL_MS` | `300000` (5 min) | Default cache TTL (`0` disables caching). |
| `WIKIATLAS_MAX_RETRY_WAIT_MS` | `10000` (10 s) | Maximum cumulative retry backoff across `429`/5xx/network retries (`0`–`60000`). |
| `WIKIATLAS_TRANSPORT` | `stdio` | Transport mode (`stdio` or `http`). |
| `WIKIATLAS_HOST` | `127.0.0.1` | Bind host in HTTP mode. |
| `WIKIATLAS_PORT` | `3000` | Bind port in HTTP mode (`0`–`65535`). |
| `WIKIATLAS_MCP_PATH` | `/mcp` | MCP endpoint path in HTTP mode. |
| `WIKIATLAS_AUTH_TOKEN` | _(unset)_ | Optional Bearer token required on HTTP MCP requests. |
| `WIKIATLAS_ALLOWED_ORIGINS` | _(loopback)_ | Comma-separated allowed `Origin` headers in HTTP mode. |
| `WME_USERNAME` | _(unset)_ | Optional Wikimedia Enterprise username for Structured Contents infobox enrichment (free tier: 50k req/mo). |
| `WME_PASSWORD` | _(unset)_ | Optional Wikimedia Enterprise password (required when `WME_USERNAME` is set). |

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

### Local STDIO (Claude Desktop, Cursor, VS Code)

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

### Streamable HTTP (Remote / Shared Server)

```bash
WIKIATLAS_AUTH_TOKEN="your-secret-token" \
  npx -y wikiatlas-mcp --transport http --host 127.0.0.1 --port 3000 --path /mcp
```

- **MCP endpoint:** `POST http://127.0.0.1:3000/mcp` (supports `OPTIONS` CORS preflight for allowed origins)
- **Health check:** `GET http://127.0.0.1:3000/health`
- **Security:** Non-loopback binds (e.g., `--host 0.0.0.0`) require `WIKIATLAS_AUTH_TOKEN` unless `--insecure` is explicitly passed. Always place a **TLS reverse proxy** (Caddy, nginx, Cloud Run, Cloudflare, etc.) in front of remote HTTP deployments so Bearer tokens are never transmitted over plain HTTP.

```json
{
  "servers": {
    "wikiatlas": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer your-secret-token"
      }
    }
  }
}
```

### Docker (Cloud Run / Fly.io / Self-Hosted)

```bash
docker build -t wikiatlas-mcp .
docker run --rm -p 3000:3000 \
  -e WIKIATLAS_AUTH_TOKEN="your-secret-token" \
  wikiatlas-mcp
```

In HTTP mode, `wikiatlas-mcp` also honors the standard `PORT` environment variable (e.g. Cloud Run) when `WIKIATLAS_PORT` is unset.

## Publishing & Releases

- Tagging a release (`git tag v0.1.0 && git push origin v0.1.0`) triggers [`.github/workflows/release.yml`](./.github/workflows/release.yml), which verifies that the tag matches `package.json` and `server.json`, runs typecheck/build/tests, publishes `wikiatlas-mcp` to npm via **Trusted Publishing (OIDC)** with provenance (no stored `NPM_TOKEN` needed), and creates a GitHub Release.
- [`server.json`](./server.json) provides the Official MCP Registry manifest (`io.github.faustlifes/wikiatlas-mcp`). After publishing to npm, submit to the registry with `mcp-publisher publish`.

## License

[MIT](./LICENSE)
