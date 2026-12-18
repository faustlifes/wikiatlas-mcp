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
  talkId?: number;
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

export interface RevisionDiffChange {
  type: "context" | "added" | "removed" | "changed";
  lineNumber?: number;
  text: string;
}

export interface RevisionDiffResult {
  lang: string;
  from: { id: number; title?: string };
  to: { id: number; title?: string };
  changes: RevisionDiffChange[];
  truncated: boolean;
}

export interface PageviewsSummary {
  lang: string;
  title: string;
  days: number;
  startDate: string;
  endDate: string;
  totalViews: number;
  averageDailyViews: number;
  peakDay?: { date: string; views: number };
}

export interface PageGraphResult {
  lang: string;
  title: string;
  url: string;
  outgoingLinks?: string[];
  backlinks?: string[];
  categories?: string[];
  categoryMembers?: string[];
  pageviews?: PageviewsSummary;
  pageviewsError?: string;
}

export interface RevisionHistoryEntry {
  revid: number;
  parentid: number;
  timestamp: string;
  user?: string;
  userHidden?: boolean;
  size?: number;
  sizeHidden?: boolean;
  sizeDelta?: number;
  comment?: string;
  commentHidden?: boolean;
  tags: string[];
}

export interface RevisionHistoryResult {
  lang: string;
  title: string;
  url: string;
  revisions: RevisionHistoryEntry[];
}

export interface TalkTopic {
  index: string;
  level: number;
  heading: string;
  anchor: string;
}

export interface TalkTopicsResult {
  lang: string;
  talkTitle: string;
  url: string;
  totalTopics: number;
  topics: TalkTopic[];
}

export interface PageMediaItem {
  title: string;
  type: string;
  caption?: string;
  url?: string;
  sectionId?: number;
}

export interface FeaturedFeedResult {
  lang: string;
  date: string;
  mostreadDate?: string;
  tfa?: {
    title: string;
    description?: string;
    extract?: string;
    url?: string;
  };
  mostread: Array<{
    title: string;
    views: number;
    description?: string;
    url?: string;
  }>;
  news: Array<{
    story: string;
    links: Array<{ title: string; description?: string; url?: string }>;
  }>;
  onthisday: Array<{
    year: number;
    text: string;
    pages: Array<{ title: string; url?: string }>;
  }>;
  image?: {
    title: string;
    description?: string;
    url?: string;
  };
}

interface ActionApiQueryPage {
  pageid?: number;
  talkid?: number;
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
  revisions?: Array<{
    revid: number;
    parentid?: number;
    timestamp: string;
    user?: string;
    userhidden?: boolean;
    size?: number;
    sizehidden?: boolean;
    comment?: string;
    commenthidden?: boolean;
    tags?: string[];
  }>;
  langlinks?: Array<{ lang: string; title: string }>;
  categories?: Array<{ title: string }>;
  links?: Array<{ title: string }>;
  linkshere?: Array<{ pageid: number; title: string }>;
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
    backlinks?: Array<{ pageid: number; title: string }>;
    categorymembers?: Array<{ pageid: number; title: string }>;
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

  get defaultLang(): string {
    return this.config.defaultLang;
  }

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
      inprop: "url|protection|talkid",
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
    if (page.talkid !== undefined) {
      metadata.talkId = page.talkid;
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

  async getWikidataId(
    title: string,
    lang?: string
  ): Promise<{ title: string; lang: string; revid?: number; wikidataId?: string; url: string }> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const url = this.actionApiUrl(safeLang, {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: "pageprops|info",
      inprop: "url",
      ppprop: "wikibase_item",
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

    const res: { title: string; lang: string; revid?: number; wikidataId?: string; url: string } = {
      title: page.title,
      lang: safeLang,
      url: page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
    };
    if (page.lastrevid !== undefined) {
      res.revid = page.lastrevid;
    }
    if (page.pageprops?.wikibase_item) {
      res.wikidataId = page.pageprops.wikibase_item;
    }
    return res;
  }

  async getLanglinkTarget(
    title: string,
    fromLang: string,
    toLang: string
  ): Promise<{ sourceTitle: string; targetLang: string; targetTitle: string } | undefined> {
    const safeTitle = validateSingleTitle(title);
    const safeFrom = normalizeLang(fromLang, this.config.defaultLang);
    const safeTo = normalizeLang(toLang);

    const url = this.actionApiUrl(safeFrom, {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: "langlinks",
      lllang: safeTo,
    });

    const data = await this.http.getJson<ActionApiResponse>(url);
    const page = data.query?.pages?.[0];
    if (!page || page.missing) {
      throw new WikimediaHttpError(
        `Wikipedia page "${safeTitle}" was not found on ${safeFrom}.wikipedia.org.`,
        404,
        url
      );
    }

    const link = page.langlinks?.[0];
    if (!link) {
      return undefined;
    }
    return {
      sourceTitle: page.title,
      targetLang: safeTo,
      targetTitle: link.title,
    };
  }

  async compareRevisions(
    fromRevid: number,
    toRevid: number,
    lang?: string,
    maxChanges = 80
  ): Promise<RevisionDiffResult> {
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const compareUrl = `https://${safeLang}.wikipedia.org/w/rest.php/v1/revision/${fromRevid}/compare/${toRevid}`;
    const titleUrl = this.actionApiUrl(safeLang, {
      action: "query",
      revids: `${fromRevid}|${toRevid}`,
      prop: "info",
    });

    interface HighlightRange {
      start: number;
      length: number;
      type: number; // 0 = added, 1 = removed
    }

    interface RestCompareResponse {
      from?: { id?: number; title?: string };
      to?: { id?: number; title?: string };
      diff?: Array<{
        type: number; // 0=context, 1=add, 2=remove, 3=change, 4=move-source, 5=move-dest
        lineNumber?: number;
        text?: string;
        highlightRanges?: HighlightRange[];
      }>;
    }

    const [data, titleData] = await Promise.all([
      this.http.getJson<RestCompareResponse>(compareUrl, { ttlMs: 60 * 60_000 }),
      this.http.getJson<ActionApiResponse>(titleUrl, { ttlMs: 60 * 60_000 }).catch(() => undefined),
    ]);

    const resolvedTitle = titleData?.query?.pages?.find((p) => !p.missing)?.title;

    const extractExcerpt = (
      fullText: string,
      editStartChar: number,
      editEndChar: number,
      maxLen = 400
    ): string => {
      if (fullText.length <= maxLen) {
        return fullText;
      }
      const editLen = Math.max(0, editEndChar - editStartChar);
      const contextPad = Math.max(40, Math.floor((maxLen - Math.min(editLen, maxLen - 80)) / 2));
      const sliceStart = Math.max(0, editStartChar - contextPad);
      const sliceEnd = Math.min(fullText.length, sliceStart + maxLen);
      const prefix = sliceStart > 0 ? "…" : "";
      const suffix = sliceEnd < fullText.length ? "…" : "";
      return `${prefix}${fullText.slice(sliceStart, sliceEnd)}${suffix}`;
    };

    const splitChangedLine = (
      text: string,
      ranges: HighlightRange[]
    ): { oldExcerpt: string; newExcerpt: string } => {
      const buf = Buffer.from(text, "utf8");
      const sorted = [...ranges].sort((a, b) => a.start - b.start);

      const oldChunks: Buffer[] = [];
      const newChunks: Buffer[] = [];
      let cursor = 0;
      let oldEditStart = -1;
      let oldEditEnd = 0;
      let newEditStart = -1;
      let newEditEnd = 0;
      let oldByteLen = 0;
      let newByteLen = 0;

      for (const range of sorted) {
        const start = Math.max(cursor, Math.min(range.start, buf.length));
        const end = Math.max(start, Math.min(range.start + range.length, buf.length));

        if (start > cursor) {
          const unchanged = buf.subarray(cursor, start);
          oldChunks.push(unchanged);
          newChunks.push(unchanged);
          oldByteLen += unchanged.length;
          newByteLen += unchanged.length;
        }

        const segment = buf.subarray(start, end);
        if (range.type === 1) {
          // Removed text (belongs to old version)
          if (oldEditStart === -1) oldEditStart = oldByteLen;
          oldChunks.push(segment);
          oldByteLen += segment.length;
          oldEditEnd = oldByteLen;
          if (newEditStart === -1) newEditStart = newByteLen;
          newEditEnd = Math.max(newEditEnd, newByteLen);
        } else if (range.type === 0) {
          // Added text (belongs to new version)
          if (newEditStart === -1) newEditStart = newByteLen;
          newChunks.push(segment);
          newByteLen += segment.length;
          newEditEnd = newByteLen;
          if (oldEditStart === -1) oldEditStart = oldByteLen;
          oldEditEnd = Math.max(oldEditEnd, oldByteLen);
        } else {
          oldChunks.push(segment);
          newChunks.push(segment);
          oldByteLen += segment.length;
          newByteLen += segment.length;
        }

        cursor = end;
      }

      if (cursor < buf.length) {
        const tail = buf.subarray(cursor);
        oldChunks.push(tail);
        newChunks.push(tail);
      }

      const oldFullBuf = Buffer.concat(oldChunks);
      const newFullBuf = Buffer.concat(newChunks);
      const oldFull = oldFullBuf.toString("utf8");
      const newFull = newFullBuf.toString("utf8");

      const oldStartChar =
        oldEditStart >= 0 ? oldFullBuf.subarray(0, oldEditStart).toString("utf8").length : 0;
      const oldEndChar =
        oldEditEnd >= 0 ? oldFullBuf.subarray(0, oldEditEnd).toString("utf8").length : oldFull.length;
      const newStartChar =
        newEditStart >= 0 ? newFullBuf.subarray(0, newEditStart).toString("utf8").length : 0;
      const newEndChar =
        newEditEnd >= 0 ? newFullBuf.subarray(0, newEditEnd).toString("utf8").length : newFull.length;

      return {
        oldExcerpt: extractExcerpt(oldFull, oldStartChar, oldEndChar),
        newExcerpt: extractExcerpt(newFull, newStartChar, newEndChar),
      };
    };

    const rawDiff = data.diff ?? [];
    const mapped: RevisionDiffChange[] = [];
    let truncated = false;

    for (const item of rawDiff) {
      if (item.type === 0 && rawDiff.length > 30) {
        continue;
      }

      if (item.type === 3 && item.highlightRanges && item.highlightRanges.length > 0) {
        if (mapped.length + 2 > maxChanges) {
          truncated = true;
          break;
        }
        const { oldExcerpt, newExcerpt } = splitChangedLine(item.text ?? "", item.highlightRanges);
        const removedEntry: RevisionDiffChange = { type: "removed", text: oldExcerpt };
        const addedEntry: RevisionDiffChange = { type: "added", text: newExcerpt };
        if (item.lineNumber !== undefined) {
          removedEntry.lineNumber = item.lineNumber;
          addedEntry.lineNumber = item.lineNumber;
        }
        mapped.push(removedEntry, addedEntry);
        continue;
      }

      if (mapped.length >= maxChanges) {
        truncated = true;
        break;
      }

      const type: RevisionDiffChange["type"] =
        item.type === 1
          ? "added"
          : item.type === 2
            ? "removed"
            : item.type === 3
              ? "changed"
              : "context";
      const entry: RevisionDiffChange = {
        type,
        text: (item.text ?? "").slice(0, 400),
      };
      if (item.lineNumber !== undefined) {
        entry.lineNumber = item.lineNumber;
      }
      mapped.push(entry);
    }

    const fromObj: { id: number; title?: string } = { id: data.from?.id ?? fromRevid };
    const fromTitle = data.from?.title ?? resolvedTitle;
    if (fromTitle) fromObj.title = fromTitle;
    const toObj: { id: number; title?: string } = { id: data.to?.id ?? toRevid };
    const toTitle = data.to?.title ?? resolvedTitle;
    if (toTitle) toObj.title = toTitle;

    return {
      lang: safeLang,
      from: fromObj,
      to: toObj,
      changes: mapped,
      truncated,
    };
  }

  async getPageviews(title: string, lang?: string, days = 30): Promise<PageviewsSummary> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const clampedDays = Math.min(Math.max(days, 1), 365);

    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 1); // Yesterday is the latest complete UTC day
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - (clampedDays - 1));

    const fmt = (d: Date) =>
      `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(
        d.getUTCDate()
      ).padStart(2, "0")}`;

    const startStr = fmt(start);
    const endStr = fmt(end);
    const encoded = encodeWikiTitle(safeTitle);
    const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/${safeLang}.wikipedia/all-access/user/${encoded}/daily/${startStr}/${endStr}`;

    interface AnalyticsResponse {
      items?: Array<{ timestamp: string; views: number }>;
    }

    const data = await this.http.getJson<AnalyticsResponse>(url, {
      ttlMs: 30 * 60_000,
    });
    const items = data.items ?? [];
    let totalViews = 0;
    let peakDay: { date: string; views: number } | undefined;

    for (const item of items) {
      totalViews += item.views;
      const dateStr = `${item.timestamp.slice(0, 4)}-${item.timestamp.slice(4, 6)}-${item.timestamp.slice(6, 8)}`;
      if (!peakDay || item.views > peakDay.views) {
        peakDay = { date: dateStr, views: item.views };
      }
    }

    const summary: PageviewsSummary = {
      lang: safeLang,
      title: safeTitle,
      days: clampedDays,
      startDate: `${startStr.slice(0, 4)}-${startStr.slice(4, 6)}-${startStr.slice(6, 8)}`,
      endDate: `${endStr.slice(0, 4)}-${endStr.slice(4, 6)}-${endStr.slice(6, 8)}`,
      totalViews,
      // Divide by requested window because Analytics API omits zero-view days
      averageDailyViews: Math.round(totalViews / clampedDays),
    };
    if (peakDay) {
      summary.peakDay = peakDay;
    }
    return summary;
  }

  async getPageGraph(options: {
    title: string;
    lang?: string | undefined;
    includeLinks?: boolean | undefined;
    includeBacklinks?: boolean | undefined;
    includeCategories?: boolean | undefined;
    includePageviews?: boolean | undefined;
    pageviewDays?: number | undefined;
    limit?: number | undefined;
  }): Promise<PageGraphResult> {
    const safeTitle = validateSingleTitle(options.title);
    const safeLang = normalizeLang(options.lang, this.config.defaultLang);
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    const includeLinks = options.includeLinks ?? true;
    const includeBacklinks = options.includeBacklinks ?? true;
    const includeCategories = options.includeCategories ?? true;
    const includePageviews = options.includePageviews ?? true;

    const props: string[] = ["info"];
    if (includeLinks) props.push("links");
    if (includeBacklinks) props.push("linkshere");
    if (includeCategories) props.push("categories");

    const params: Record<string, string | number | boolean | undefined> = {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: props.join("|"),
      inprop: "url",
    };
    if (includeLinks) {
      params["plnamespace"] = 0;
      params["pllimit"] = limit;
    }
    if (includeBacklinks) {
      params["lhnamespace"] = 0;
      params["lhshow"] = "!redirect";
      params["lhlimit"] = limit;
    }
    if (includeCategories) {
      params["cllimit"] = limit;
      params["clshow"] = "!hidden";
    }

    const url = this.actionApiUrl(safeLang, params);
    const data = await this.http.getJson<ActionApiResponse>(url);
    const page = data.query?.pages?.[0];
    if (!page || page.missing || page.pageid === undefined) {
      throw new WikimediaHttpError(
        `Wikipedia page "${safeTitle}" was not found on ${safeLang}.wikipedia.org.`,
        404,
        url
      );
    }

    const isCategoryPage = page.ns === 14;
    const result: PageGraphResult = {
      lang: safeLang,
      title: page.title,
      url: page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
    };

    if (includeCategories) {
      result.categories = (page.categories ?? []).map((c) => c.title.replace(/^[^:]+:/, ""));
    }

    if (isCategoryPage) {
      const membersUrl = this.actionApiUrl(safeLang, {
        action: "query",
        list: "categorymembers",
        cmtitle: page.title,
        cmnamespace: 0,
        cmlimit: limit,
      });
      const membersData = await this.http.getJson<ActionApiResponse>(membersUrl);
      result.categoryMembers = (membersData.query?.categorymembers ?? []).map((m) => m.title);
      return result;
    }

    if (includeLinks) {
      result.outgoingLinks = (page.links ?? []).map((l) => l.title);
    }
    if (includeBacklinks) {
      result.backlinks = (page.linkshere ?? []).map((b) => b.title);
    }
    if (includePageviews) {
      try {
        result.pageviews = await this.getPageviews(page.title, safeLang, options.pageviewDays ?? 30);
      } catch (error: unknown) {
        // Only swallow 404 (new/zero-traffic page); surface transient/rate-limit errors transparently
        if (!(error instanceof WikimediaHttpError && error.status === 404)) {
          const reason =
            error instanceof WikimediaHttpError
              ? `HTTP ${error.status}`
              : error instanceof Error
                ? error.message
                : "unknown error";
          result.pageviewsError = `Pageviews temporarily unavailable (${reason}).`;
        }
      }
    }

    return result;
  }

  async getRevisionHistory(
    title: string,
    lang?: string,
    limit = 15
  ): Promise<RevisionHistoryResult> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const clampedLimit = Math.min(Math.max(limit, 1), 50);

    // Request limit + 1 so we can compute accurate byte delta for the oldest returned entry
    const url = this.actionApiUrl(safeLang, {
      action: "query",
      titles: safeTitle,
      redirects: true,
      prop: "revisions|info",
      inprop: "url",
      rvprop: "ids|timestamp|user|size|comment|tags",
      rvlimit: Math.min(clampedLimit + 1, 51),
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

    const rawRevs = page.revisions ?? [];
    const revisions: RevisionHistoryEntry[] = rawRevs.slice(0, clampedLimit).map((rev, idx) => {
      const prev = rawRevs[idx + 1];
      const entry: RevisionHistoryEntry = {
        revid: rev.revid,
        parentid: rev.parentid ?? 0,
        timestamp: rev.timestamp,
        tags: rev.tags ?? [],
      };
      if (rev.userhidden) {
        entry.userHidden = true;
      } else if (rev.user) {
        entry.user = rev.user;
      }
      if (rev.sizehidden) {
        entry.sizeHidden = true;
      } else if (rev.size !== undefined) {
        entry.size = rev.size;
        if (!prev?.sizehidden && prev?.size !== undefined) {
          entry.sizeDelta = rev.size - prev.size;
        }
      }
      if (rev.commenthidden) {
        entry.commentHidden = true;
      } else if (rev.comment) {
        entry.comment = rev.comment.replace(/\s+/g, " ").trim().slice(0, 240);
      }
      return entry;
    });

    return {
      lang: safeLang,
      title: page.title,
      url: page.fullurl ?? `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(page.title)}`,
      revisions,
    };
  }

  async getTalkTopics(
    options: { talkPageId?: number | undefined; title?: string | undefined; lang?: string | undefined; limit?: number | undefined }
  ): Promise<TalkTopicsResult | undefined> {
    const safeLang = normalizeLang(options.lang, this.config.defaultLang);
    const clampedLimit = Math.min(Math.max(options.limit ?? 25, 1), 50);

    let talkPageId = options.talkPageId;
    if (talkPageId === undefined) {
      if (!options.title) {
        return undefined;
      }
      const safeTitle = validateSingleTitle(options.title);
      const lookupUrl = this.actionApiUrl(safeLang, {
        action: "query",
        titles: safeTitle,
        redirects: true,
        prop: "info",
        inprop: "talkid",
      });
      const lookupData = await this.http.getJson<ActionApiResponse>(lookupUrl);
      const page = lookupData.query?.pages?.[0];
      if (!page || page.missing || page.talkid === undefined) {
        return undefined;
      }
      talkPageId = page.talkid;
    }

    const url = this.actionApiUrl(safeLang, {
      action: "parse",
      pageid: talkPageId,
      prop: "sections",
    });

    interface ParseSectionsResponse {
      error?: { code?: string; info?: string };
      parse?: {
        title?: string;
        sections?: Array<{
          index?: string;
          toclevel?: number;
          level?: string;
          line?: string;
          anchor?: string;
        }>;
      };
    }

    const data = await this.http.getJson<ParseSectionsResponse>(url);
    if (data.error?.code === "missingtitle" || data.error?.code === "nosuchpageid" || !data.parse) {
      return undefined;
    }

    const talkTitle = data.parse.title ?? `Talk page #${talkPageId}`;
    const allSections = (data.parse.sections ?? []).filter((s) => (s.line ?? "").trim().length > 0);
    const level2Count = allSections.filter((s) => {
      const lvl = s.level ? Number(s.level) : (s.toclevel ?? 1) + 1;
      return lvl === 2;
    }).length;
    const topics: TalkTopic[] = allSections.slice(0, clampedLimit).map((s, idx) => ({
      index: s.index ?? String(idx + 1),
      level: s.level ? Number(s.level) : (s.toclevel ?? 1) + 1,
      heading: stripHtmlTags(s.line ?? ""),
      anchor: s.anchor ?? "",
    }));

    return {
      lang: safeLang,
      talkTitle,
      url: `https://${safeLang}.wikipedia.org/wiki/${encodeWikiTitle(talkTitle)}`,
      totalTopics: level2Count || allSections.length,
      topics,
    };
  }

  async getPageMedia(
    title: string,
    lang?: string,
    limit = 15
  ): Promise<PageMediaItem[]> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const clampedLimit = Math.min(Math.max(limit, 1), 30);
    const url = `https://${safeLang}.wikipedia.org/api/rest_v1/page/media-list/${encodeWikiTitle(safeTitle)}`;

    interface MediaListResponse {
      items?: Array<{
        title?: string;
        type?: string;
        showInGallery?: boolean;
        section_id?: number;
        caption?: { text?: string };
        srcset?: Array<{ src?: string; scale?: string }>;
      }>;
    }

    const data = await this.http.getJson<MediaListResponse>(url);
    const rawItems = data.items ?? [];
    // Keep only gallery-worthy items; do not fall back to icon/flag SVGs when empty
    const selected = rawItems.filter((i) => i.showInGallery !== false).slice(0, clampedLimit);

    return selected
      .filter((i) => Boolean(i.title))
      .map((i) => {
        const rawSrc = i.srcset?.[i.srcset.length - 1]?.src ?? i.srcset?.[0]?.src;
        const normalizedUrl = rawSrc
          ? rawSrc.startsWith("//")
            ? `https:${rawSrc}`
            : rawSrc
          : undefined;
        const item: PageMediaItem = {
          title: i.title as string,
          type: i.type ?? "image",
        };
        const captionText = i.caption?.text?.replace(/\s+/g, " ").trim();
        if (captionText) item.caption = captionText.slice(0, 240);
        if (normalizedUrl) item.url = normalizedUrl;
        if (i.section_id !== undefined) item.sectionId = i.section_id;
        return item;
      });
  }

  async getFeaturedFeed(options: {
    lang?: string | undefined;
    date?: string | undefined;
    limit?: number | undefined;
  }): Promise<FeaturedFeedResult> {
    const safeLang = normalizeLang(options.lang, this.config.defaultLang);
    const limit = Math.min(Math.max(options.limit ?? 10, 1), 25);

    let year: string;
    let month: string;
    let day: string;

    if (options.date) {
      const match = options.date.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!match) {
        throw new Error(`Invalid date "${options.date}". Expected YYYY-MM-DD (e.g. "2026-12-17").`);
      }
      const [, y, m, d] = match;
      const parsed = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
      if (
        parsed.getUTCFullYear() !== Number(y) ||
        parsed.getUTCMonth() + 1 !== Number(m) ||
        parsed.getUTCDate() !== Number(d)
      ) {
        throw new Error(`Invalid calendar date "${options.date}".`);
      }
      year = y!;
      month = m!;
      day = d!;
    } else {
      const now = new Date();
      year = String(now.getUTCFullYear());
      month = String(now.getUTCMonth() + 1).padStart(2, "0");
      day = String(now.getUTCDate()).padStart(2, "0");
    }

    const url = `https://${safeLang}.wikipedia.org/api/rest_v1/feed/featured/${year}/${month}/${day}`;

    interface FeedPageRef {
      titles?: { normalized?: string };
      normalizedtitle?: string;
      description?: string;
      extract?: string;
      views?: number;
      content_urls?: { desktop?: { page?: string } };
    }

    interface FeaturedFeedApiResponse {
      tfa?: FeedPageRef;
      mostread?: { date?: string; articles?: FeedPageRef[] };
      news?: Array<{ story?: string; links?: FeedPageRef[] }>;
      onthisday?: Array<{ year?: number; text?: string; pages?: FeedPageRef[] }>;
      image?: {
        title?: string;
        description?: { text?: string };
        image?: { source?: string };
        file_page?: string;
      };
    }

    let data: FeaturedFeedApiResponse;
    try {
      data = await this.http.getJson<FeaturedFeedApiResponse>(url, {
        ttlMs: 15 * 60_000,
      });
    } catch (error: unknown) {
      if (error instanceof WikimediaHttpError && error.status === 404) {
        throw new Error(
          `Featured feed is not available for ${year}-${month}-${day} on ${safeLang}.wikipedia.org (Wikimedia's feed archive starts around 2016 and some editions or future dates are unsupported).`
        );
      }
      throw error;
    }

    const getTitle = (p: FeedPageRef): string =>
      p.titles?.normalized ?? p.normalizedtitle ?? "Unknown";

    const result: FeaturedFeedResult = {
      lang: safeLang,
      date: `${year}-${month}-${day}`,
      mostread: (data.mostread?.articles ?? []).slice(0, limit).map((a) => {
        const entry: FeaturedFeedResult["mostread"][number] = {
          title: getTitle(a),
          views: a.views ?? 0,
        };
        if (a.description) entry.description = a.description;
        if (a.content_urls?.desktop?.page) entry.url = a.content_urls.desktop.page;
        return entry;
      }),
      news: (data.news ?? []).slice(0, limit).map((n) => ({
        story: stripHtmlTags(n.story ?? ""),
        links: (n.links ?? []).slice(0, 3).map((l) => {
          const link: { title: string; description?: string; url?: string } = {
            title: getTitle(l),
          };
          if (l.description) link.description = l.description;
          if (l.content_urls?.desktop?.page) link.url = l.content_urls.desktop.page;
          return link;
        }),
      })),
      onthisday: (data.onthisday ?? []).slice(0, limit).map((e) => ({
        year: e.year ?? 0,
        text: (e.text ?? "").replace(/\s+/g, " ").trim(),
        pages: (e.pages ?? []).slice(0, 3).map((p) => {
          const ref: { title: string; url?: string } = { title: getTitle(p) };
          if (p.content_urls?.desktop?.page) ref.url = p.content_urls.desktop.page;
          return ref;
        }),
      })),
    };

    if (data.mostread?.date) {
      result.mostreadDate = data.mostread.date.replace(/Z$/i, "");
    }

    if (data.tfa) {
      const tfa: NonNullable<FeaturedFeedResult["tfa"]> = {
        title: getTitle(data.tfa),
      };
      if (data.tfa.description) tfa.description = data.tfa.description;
      if (data.tfa.extract) tfa.extract = data.tfa.extract.trim().slice(0, 600);
      if (data.tfa.content_urls?.desktop?.page) tfa.url = data.tfa.content_urls.desktop.page;
      result.tfa = tfa;
    }

    if (data.image?.title) {
      const img: NonNullable<FeaturedFeedResult["image"]> = {
        title: data.image.title,
      };
      if (data.image.description?.text) {
        img.description = data.image.description.text.replace(/\s+/g, " ").trim().slice(0, 300);
      }
      const imgUrl = data.image.image?.source ?? data.image.file_page;
      if (imgUrl) img.url = imgUrl;
      result.image = img;
    }

    return result;
  }
}
