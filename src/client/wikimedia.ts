import { normalizeLang, validateSingleTitle, type ClientConfig } from "./config.js";
import { WikimediaHttpClient, WikimediaHttpError } from "./http.js";

export interface SearchResultItem {
  pageId: number;
  title: string;
  description?: string;
  snippet?: string;
  isDisambiguation: boolean;
  wikidataId?: string;
  url: string;
  distanceMeters?: number;
  coordinates?: { lat: number; lon: number };
}

export interface SearchResponse {
  lang: string;
  query?: string;
  totalHits?: number;
  suggestion?: string;
  results: SearchResultItem[];
}

export interface ResolvedPage {
  lang: string;
  pageId: number;
  title: string;
  requestedTitle: string;
  redirectedFrom?: string;
  revid: number;
  url: string;
  permalink: string;
}

export interface PageMetadata {
  lang: string;
  pageId: number;
  title: string;
  requestedTitle: string;
  redirectedFrom?: string;
  description?: string;
  leadExtract?: string;
  isDisambiguation: boolean;
  wikidataId?: string;
  revid?: number;
  lastModified?: string;
  permalink?: string;
  url: string;
  coordinates?: { lat: number; lon: number };
  protection: Array<{ type: string; level: string; expiry: string }>;
  recentRevisionsCount: number;
  recentEditsWindowDays?: number;
  languageCount: number;
  categories: string[];
  disambiguationCandidates?: Array<{
    title: string;
    description?: string;
    url: string;
  }>;
}

export interface BatchSummaryItem {
  requestedTitle: string;
  title?: string;
  pageId?: number;
  found: boolean;
  redirectedFrom?: string;
  description?: string;
  summary?: string;
  isDisambiguation: boolean;
  wikidataId?: string;
  coordinates?: { lat: number; lon: number };
  url?: string;
}

interface ActionApiQueryPage {
  pageid?: number;
  ns?: number;
  title: string;
  missing?: boolean;
  index?: number;
  description?: string;
  extract?: string;
  fullurl?: string;
  lastrevid?: number;
  touched?: string;
  pageprops?: {
    disambiguation?: string;
    wikibase_item?: string;
    [key: string]: string | undefined;
  };
  coordinates?: Array<{ lat: number; lon: number }>;
  protection?: Array<{ type: string; level: string; expiry: string }>;
  revisions?: Array<{ revid: number; timestamp: string; user?: string; comment?: string }>;
  langlinks?: Array<{ lang: string; title: string }>;
  categories?: Array<{ title: string }>;
}

interface ActionApiResponse {
  query?: {
    searchinfo?: {
      totalhits?: number;
      suggestion?: string;
    };
    search?: Array<{
      pageid: number;
      title: string;
      snippet?: string;
    }>;
    geosearch?: Array<{
      pageid: number;
      title: string;
      lat: number;
      lon: number;
      dist: number;
    }>;
    redirects?: Array<{ from: string; to: string }>;
    normalized?: Array<{ from: string; to: string }>;
    pages?: ActionApiQueryPage[];
  };
}

function encodeWikiTitle(title: string): string {
  return encodeURIComponent(title.trim().replace(/\s+/g, "_"));
}

/**
 * Strips HTML tags from MediaWiki search snippets and decodes entities in a single pass
 * so `&amp;lt;` becomes `&lt;` instead of being double-decoded to `<`.
 */
export function stripHtmlTags(html: string): string {
  const withoutTags = html.replace(/<[^>]+>/g, "");
  const decoded = withoutTags.replace(
    /&(quot|amp|lt|gt|#0?39|apos);/g,
    (_match, entity: string) => {
      switch (entity) {
        case "quot":
          return '"';
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "#039":
        case "#39":
        case "apos":
          return "'";
        default:
          return _match;
      }
    }
  );
  return decoded.replace(/\s+/g, " ").trim();
}

export class WikimediaClient {
  constructor(
    private readonly http: WikimediaHttpClient,
    private readonly config: ClientConfig
  ) {}

  private actionApiUrl(lang: string, params: Record<string, string | number | boolean | undefined>): string {
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const searchParams = new URLSearchParams({
      format: "json",
      formatversion: "2",
    });
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== false) {
        searchParams.set(key, value === true ? "1" : String(value));
      }
    }
    return `https://${safeLang}.wikipedia.org/w/api.php?${searchParams.toString()}`;
  }

  async search(options: {
    query?: string | undefined;
    lang?: string | undefined;
    limit?: number | undefined;
    namespace?: number | undefined;
    near?: { lat: number; lon: number; radiusMeters?: number | undefined } | undefined;
  }): Promise<SearchResponse> {
    const lang = normalizeLang(options.lang, this.config.defaultLang);
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 25);
    const trimmedQuery = options.query?.trim();

    if (trimmedQuery && options.near) {
      throw new Error(
        "Provide either `query` (full-text search) or `near` (geographic proximity search), not both."
      );
    }

    if (options.near) {
      const radius = Math.min(Math.max(options.near.radiusMeters ?? 10_000, 10), 10_000);
      const geoUrl = this.actionApiUrl(lang, {
        action: "query",
        list: "geosearch",
        gscoord: `${options.near.lat}|${options.near.lon}`,
        gsradius: radius,
        gslimit: limit,
        gsnamespace: options.namespace ?? 0,
      });
      const geoData = await this.http.getJson<ActionApiResponse>(geoUrl);
      const geoItems = geoData.query?.geosearch ?? [];
      if (geoItems.length === 0) {
        return { lang, results: [] };
      }

      const enrichUrl = this.actionApiUrl(lang, {
        action: "query",
        pageids: geoItems.map((g) => g.pageid).join("|"),
        prop: "description|pageprops|info",
        inprop: "url",
        ppprop: "disambiguation|wikibase_item",
      });
      const enrichData = await this.http.getJson<ActionApiResponse>(enrichUrl);
      const byId = new Map<number, ActionApiQueryPage>();
      for (const page of enrichData.query?.pages ?? []) {
        if (page.pageid !== undefined) {
          byId.set(page.pageid, page);
        }
      }

      return {
        lang,
        results: geoItems.map((item) => {
          const enriched = byId.get(item.pageid);
          const result: SearchResultItem = {
            pageId: item.pageid,
            title: item.title,
            isDisambiguation: enriched?.pageprops?.disambiguation !== undefined,
            url: enriched?.fullurl ?? `https://${lang}.wikipedia.org/wiki/${encodeWikiTitle(item.title)}`,
            distanceMeters: Math.round(item.dist),
            coordinates: { lat: item.lat, lon: item.lon },
          };
          if (enriched?.description) {
            result.description = enriched.description;
          }
          if (enriched?.pageprops?.wikibase_item) {
            result.wikidataId = enriched.pageprops.wikibase_item;
          }
          return result;
        }),
      };
    }

    if (!trimmedQuery) {
      throw new Error("Either `query` or `near` coordinates must be provided to wiki_search.");
    }

    // Single-round-trip generator search + searchinfo/snippets via list=search in the same query
    const url = this.actionApiUrl(lang, {
      action: "query",
      list: "search",
      srsearch: trimmedQuery,
      srlimit: limit,
      srnamespace: options.namespace ?? 0,
      srinfo: "totalhits|suggestion",
      srprop: "snippet",
      generator: "search",
      gsrsearch: trimmedQuery,
      gsrlimit: limit,
      gsrnamespace: options.namespace ?? 0,
      prop: "description|pageprops|info|coordinates",
      inprop: "url",
      ppprop: "disambiguation|wikibase_item",
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    const snippetsById = new Map<number, string>();
    const orderById = new Map<number, number>();
    (data.query?.search ?? []).forEach((item, idx) => {
      orderById.set(item.pageid, idx);
      if (item.snippet) {
        snippetsById.set(item.pageid, stripHtmlTags(item.snippet));
      }
    });

    const pages = (data.query?.pages ?? []).filter((p) => !p.missing && p.pageid !== undefined);
    pages.sort((a, b) => {
      const aOrder = orderById.get(a.pageid ?? -1) ?? a.index ?? 999;
      const bOrder = orderById.get(b.pageid ?? -1) ?? b.index ?? 999;
      return aOrder - bOrder;
    });

    const response: SearchResponse = {
      lang,
      query: trimmedQuery,
      results: pages.map((page) => {
        const pageId = page.pageid as number;
        const result: SearchResultItem = {
          pageId,
          title: page.title,
          isDisambiguation: page.pageprops?.disambiguation !== undefined,
          url: page.fullurl ?? `https://${lang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
        };
        if (page.description) {
          result.description = page.description;
        }
        const snippet = snippetsById.get(pageId);
        if (snippet) {
          result.snippet = snippet;
        }
        if (page.pageprops?.wikibase_item) {
          result.wikidataId = page.pageprops.wikibase_item;
        }
        const coord = page.coordinates?.[0];
        if (coord) {
          result.coordinates = { lat: coord.lat, lon: coord.lon };
        }
        return result;
      }),
    };

    if (data.query?.searchinfo?.totalhits !== undefined) {
      response.totalHits = data.query.searchinfo.totalhits;
    }
    if (data.query?.searchinfo?.suggestion) {
      response.suggestion = data.query.searchinfo.suggestion;
    }
    return response;
  }

  /**
   * Lightweight title + revid resolver for `wiki_read`.
   * When `revid` is supplied, validates that the revision actually belongs to the resolved page.
   */
  async resolvePage(title: string, lang?: string, revid?: number): Promise<ResolvedPage> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);

    const url = this.actionApiUrl(safeLang, {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: "info",
      inprop: "url",
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    const page = data.query?.pages?.[0];
    if (!page || page.missing || page.pageid === undefined || page.lastrevid === undefined) {
      throw new WikimediaHttpError(
        `Wikipedia page "${safeTitle}" was not found on ${safeLang}.wikipedia.org.`,
        404,
        url
      );
    }

    let targetRevid = page.lastrevid;
    if (revid !== undefined) {
      const revUrl = this.actionApiUrl(safeLang, {
        action: "query",
        revids: revid,
        prop: "info",
      });
      const revData = await this.http.getJson<ActionApiResponse>(revUrl);
      const revPage = revData.query?.pages?.[0];
      if (!revPage || revPage.missing || revPage.pageid === undefined) {
        throw new WikimediaHttpError(
          `Revision ${revid} was not found on ${safeLang}.wikipedia.org.`,
          404,
          revUrl
        );
      }
      if (revPage.pageid !== page.pageid) {
        throw new Error(
          `Revision ${revid} belongs to "${revPage.title}" (pageId ${revPage.pageid}), not "${page.title}" (pageId ${page.pageid}).`
        );
      }
      targetRevid = revid;
    }

    const redirect = data.query?.redirects?.[0];
    const resolved: ResolvedPage = {
      lang: safeLang,
      pageId: page.pageid,
      title: page.title,
      requestedTitle: safeTitle,
      revid: targetRevid,
      url: page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
      permalink: `https://${safeLang}.wikipedia.org/w/index.php?oldid=${targetRevid}`,
    };
    if (redirect) {
      resolved.redirectedFrom = redirect.from;
    }
    return resolved;
  }

  async getPageMetadata(title: string, lang?: string): Promise<PageMetadata> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const url = this.actionApiUrl(safeLang, {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: "description|extracts|pageprops|info|revisions|coordinates|categories|langlinks",
      exintro: true,
      explaintext: true,
      exchars: 1200,
      inprop: "url|protection",
      ppprop: "disambiguation|wikibase_item",
      rvprop: "ids|timestamp",
      rvlimit: 20,
      cllimit: 20,
      clshow: "!hidden",
      lllimit: 500,
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    const page = data.query?.pages?.[0];
    if (!page || page.missing || page.pageid === undefined) {
      throw new WikimediaHttpError(
        `Wikipedia page "${safeTitle}" was not found on ${safeLang}.wikipedia.org.`,
        404,
        url
      );
    }

    const redirect = data.query?.redirects?.[0];
    const revisions = page.revisions ?? [];
    const latestRev = revisions[0];
    const oldestSampledRev = revisions[revisions.length - 1];
    let recentEditsWindowDays: number | undefined;
    if (latestRev && oldestSampledRev && revisions.length > 1) {
      const spanMs = Date.parse(latestRev.timestamp) - Date.parse(oldestSampledRev.timestamp);
      recentEditsWindowDays = Math.max(1, Math.round(spanMs / (1000 * 60 * 60 * 24)));
    }

    const isDisambiguation = page.pageprops?.disambiguation !== undefined;
    const revid = latestRev?.revid ?? page.lastrevid;
    const canonicalUrl =
      page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`;

    const metadata: PageMetadata = {
      lang: safeLang,
      pageId: page.pageid,
      title: page.title,
      requestedTitle: safeTitle,
      isDisambiguation,
      url: canonicalUrl,
      protection: (page.protection ?? []).map((p) => ({
        type: p.type,
        level: p.level,
        expiry: p.expiry,
      })),
      recentRevisionsCount: revisions.length,
      languageCount: (page.langlinks?.length ?? 0) + 1,
      categories: (page.categories ?? []).map((c) => c.title.replace(/^[^:]+:/, "")),
    };

    if (redirect) {
      metadata.redirectedFrom = redirect.from;
    }
    if (page.description) {
      metadata.description = page.description;
    }
    if (page.extract) {
      metadata.leadExtract = page.extract.trim();
    }
    if (page.pageprops?.wikibase_item) {
      metadata.wikidataId = page.pageprops.wikibase_item;
    }
    if (revid !== undefined) {
      metadata.revid = revid;
      metadata.permalink = `https://${safeLang}.wikipedia.org/w/index.php?oldid=${revid}`;
    }
    const lastModified = latestRev?.timestamp ?? page.touched;
    if (lastModified) {
      metadata.lastModified = lastModified;
    }
    const coord = page.coordinates?.[0];
    if (coord) {
      metadata.coordinates = { lat: coord.lat, lon: coord.lon };
    }
    if (recentEditsWindowDays !== undefined) {
      metadata.recentEditsWindowDays = recentEditsWindowDays;
    }

    if (isDisambiguation) {
      metadata.disambiguationCandidates = await this.getDisambiguationCandidates(page.title, safeLang);
    }

    return metadata;
  }

  async getDisambiguationCandidates(
    title: string,
    lang: string,
    limit = 15
  ): Promise<Array<{ title: string; description?: string; url: string }>> {
    const url = this.actionApiUrl(lang, {
      action: "query",
      generator: "links",
      titles: validateSingleTitle(title),
      gplnamespace: 0,
      gpllimit: limit,
      prop: "description|info",
      inprop: "url",
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    return (data.query?.pages ?? [])
      .filter((p) => !p.missing)
      .map((p) => {
        const candidate: { title: string; description?: string; url: string } = {
          title: p.title,
          url: p.fullurl ?? `https://${lang}.wikipedia.org/wiki/${encodeWikiTitle(p.title)}`,
        };
        if (p.description) {
          candidate.description = p.description;
        }
        return candidate;
      });
  }

  async getParsoidHtml(options: { title?: string; lang?: string; revid?: number }): Promise<string> {
    const safeLang = normalizeLang(options.lang, this.config.defaultLang);
    let url: string;
    if (options.revid !== undefined) {
      url = `https://${safeLang}.wikipedia.org/w/rest.php/v1/revision/${options.revid}/html`;
    } else if (options.title) {
      url = `https://${safeLang}.wikipedia.org/w/rest.php/v1/page/${encodeWikiTitle(validateSingleTitle(options.title))}/html`;
    } else {
      throw new Error("Either `revid` or `title` must be provided to getParsoidHtml.");
    }

    return this.http.getText(url, {
      accept: "text/html; charset=utf-8",
      ttlMs: options.revid !== undefined ? 60 * 60_000 : this.config.defaultCacheTtlMs,
    });
  }

  async batchSummaries(titles: string[], lang?: string): Promise<BatchSummaryItem[]> {
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const cleaned = titles.slice(0, 20).map((t) => validateSingleTitle(t));
    if (cleaned.length === 0) {
      return [];
    }

    const url = this.actionApiUrl(safeLang, {
      action: "query",
      titles: cleaned.join("|"),
      redirects: true,
      prop: "description|extracts|pageprops|info|coordinates",
      exintro: true,
      explaintext: true,
      exchars: 600,
      inprop: "url",
      ppprop: "disambiguation|wikibase_item",
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    const normalizedMap = new Map<string, string>();
    for (const item of data.query?.normalized ?? []) {
      normalizedMap.set(item.from, item.to);
    }
    const redirectMap = new Map<string, string>();
    for (const item of data.query?.redirects ?? []) {
      redirectMap.set(item.from, item.to);
    }
    const pagesByTitle = new Map<string, ActionApiQueryPage>();
    for (const page of data.query?.pages ?? []) {
      pagesByTitle.set(page.title, page);
    }

    return cleaned.map((requestedTitle) => {
      const normalized = normalizedMap.get(requestedTitle) ?? requestedTitle;
      const redirected = redirectMap.get(normalized);
      const resolvedTitle = redirected ?? normalized;
      const page = pagesByTitle.get(resolvedTitle);

      if (!page || page.missing || page.pageid === undefined) {
        return {
          requestedTitle,
          found: false,
          isDisambiguation: false,
        };
      }

      const item: BatchSummaryItem = {
        requestedTitle,
        title: page.title,
        pageId: page.pageid,
        found: true,
        isDisambiguation: page.pageprops?.disambiguation !== undefined,
        url: page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
      };
      if (redirected) {
        item.redirectedFrom = normalized;
      }
      if (page.description) {
        item.description = page.description;
      }
      if (page.extract) {
        item.summary = page.extract.trim();
      }
      if (page.pageprops?.wikibase_item) {
        item.wikidataId = page.pageprops.wikibase_item;
      }
      const coord = page.coordinates?.[0];
      if (coord) {
        item.coordinates = { lat: coord.lat, lon: coord.lon };
      }
      return item;
    });
  }
}
