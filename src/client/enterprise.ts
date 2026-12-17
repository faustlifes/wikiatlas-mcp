import { LruCache } from "./cache.js";
import { normalizeLang, validateSingleTitle, type ClientConfig } from "./config.js";
import { WikimediaHttpError, type FetchFn } from "./http.js";

const WME_AUTH_URL = "https://auth.enterprise.wikimedia.com/v1/login";
const WME_REFRESH_URL = "https://auth.enterprise.wikimedia.com/v1/token-refresh";
const WME_STRUCTURED_BASE_URL = "https://api.enterprise.wikimedia.com/v2/structured-contents";

const DEFAULT_WME_TIMEOUT_MS = 3_000;
const AUTH_COOLDOWN_MS = 5 * 60_000;

export interface EnterpriseCredentials {
  username: string;
  password: string;
}

export interface EnterpriseStructuredArticle {
  name: string;
  lang: string;
  abstract?: string;
  description?: string;
  url?: string;
  revid?: number;
  infobox: Record<string, string>;
}

interface WmeAuthResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

interface WmeInfoboxPart {
  name?: string;
  value?: string;
  has_parts?: WmeInfoboxPart[];
}

interface WmeArticleItem {
  name?: string;
  abstract?: string;
  description?: string;
  url?: string;
  version?: { identifier?: number };
  infoboxes?: Array<{ has_parts?: WmeInfoboxPart[] }>;
}

export function loadEnterpriseCredentials(
  env: NodeJS.ProcessEnv = process.env
): EnterpriseCredentials | undefined {
  const rawUser = env["WME_USERNAME"];
  const rawPass = env["WME_PASSWORD"];
  if (rawUser === undefined && rawPass === undefined) {
    return undefined;
  }
  const username = rawUser?.trim() ?? "";
  // Do not trim password so leading/trailing spaces in valid passwords are preserved
  const password = rawPass ?? "";
  if (!username || password.trim().length === 0) {
    throw new Error(
      "Incomplete Wikimedia Enterprise credentials: both WME_USERNAME and WME_PASSWORD must be non-empty when either is set."
    );
  }
  return { username, password };
}

function flattenInfoboxParts(parts: WmeInfoboxPart[] | undefined, target: Record<string, string>): void {
  if (!parts) return;
  for (const part of parts) {
    if (Object.keys(target).length >= 40) return;
    if (part.name && part.value) {
      const key = part.name.replace(/\s+/g, " ").trim();
      const val = part.value.replace(/\s+/g, " ").trim();
      if (key && val && key.length <= 80 && !(key in target)) {
        target[key] = val.slice(0, 400);
      }
    }
    if (part.has_parts) {
      flattenInfoboxParts(part.has_parts, target);
    }
  }
}

export class WikimediaEnterpriseClient {
  private cachedToken: string | undefined;
  private refreshToken: string | undefined;
  private tokenExpiresAt = 0;
  private inflightAuth: Promise<string> | undefined;
  private authBlockedUntil = 0;
  private readonly cache: LruCache<EnterpriseStructuredArticle | null>;
  private readonly timeoutMs: number;

  constructor(
    private readonly credentials: EnterpriseCredentials,
    private readonly config: ClientConfig,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = () => Date.now(),
    timeoutMs?: number
  ) {
    this.timeoutMs = timeoutMs ?? Math.min(DEFAULT_WME_TIMEOUT_MS, config.requestTimeoutMs);
    this.cache = new LruCache<EnterpriseStructuredArticle | null>(
      Math.min(config.cacheMaxEntries, 200),
      Math.min(config.cacheMaxBytes, 8 * 1024 * 1024),
      now,
      (val) => (val ? Buffer.byteLength(JSON.stringify(val), "utf8") : 32)
    );
  }

  private async requestToken(url: string, payload: Record<string, string>): Promise<WmeAuthResponse> {
    const response = await this.fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": this.config.userAgent,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const body = (await response.text()).slice(0, 200);
      throw new WikimediaHttpError(
        `Wikimedia Enterprise auth failed (${response.status}): ${body}`,
        response.status,
        url
      );
    }

    return (await response.json()) as WmeAuthResponse;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (this.now() < this.authBlockedUntil) {
      throw new Error("Wikimedia Enterprise authentication is in cooldown after a previous auth failure.");
    }

    if (!forceRefresh && this.cachedToken && this.now() < this.tokenExpiresAt - 60_000) {
      return this.cachedToken;
    }
    if (this.inflightAuth) {
      return this.inflightAuth;
    }

    this.inflightAuth = (async () => {
      let data: WmeAuthResponse | undefined;

      // Prefer refresh_token when available to avoid exhausting WME login token quotas
      if (this.refreshToken) {
        try {
          data = await this.requestToken(WME_REFRESH_URL, {
            username: this.credentials.username,
            refresh_token: this.refreshToken,
          });
        } catch {
          this.refreshToken = undefined;
        }
      }

      if (!data) {
        try {
          data = await this.requestToken(WME_AUTH_URL, {
            username: this.credentials.username,
            password: this.credentials.password,
          });
        } catch (error: unknown) {
          if (error instanceof WikimediaHttpError && (error.status === 401 || error.status === 403)) {
            this.authBlockedUntil = this.now() + AUTH_COOLDOWN_MS;
            console.error(
              `[wikiatlas-mcp] Wikimedia Enterprise login rejected (${error.status}); pausing WME calls for 5 minutes.`
            );
          }
          throw error;
        }
      }

      if (!data.access_token) {
        throw new Error("Wikimedia Enterprise auth response did not include an access_token.");
      }

      const expiresInSec =
        typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 300;
      this.cachedToken = data.access_token;
      if (data.refresh_token) {
        this.refreshToken = data.refresh_token;
      }
      this.tokenExpiresAt = this.now() + expiresInSec * 1_000;
      return data.access_token;
    })();

    try {
      return await this.inflightAuth;
    } finally {
      this.inflightAuth = undefined;
    }
  }

  async getStructuredArticle(
    title: string,
    lang?: string,
    expectedRevid?: number
  ): Promise<EnterpriseStructuredArticle | undefined> {
    if (this.now() < this.authBlockedUntil) {
      return undefined;
    }

    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
    const cacheKey = `${safeLang}::${safeTitle}::${expectedRevid ?? "latest"}`;

    const cached = this.cache.getFresh(cacheKey);
    if (cached !== undefined) {
      return cached ?? undefined;
    }

    const encoded = encodeURIComponent(safeTitle.replace(/\s+/g, "_"));
    const url = `${WME_STRUCTURED_BASE_URL}/${encoded}`;
    const body = JSON.stringify({
      filters: [{ field: "is_part_of.identifier", value: `${safeLang}wiki` }],
      limit: 1,
    });

    const execute = async (token: string): Promise<Response> =>
      this.fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": this.config.userAgent,
        },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });

    let token = await this.getAccessToken(false);
    let response = await execute(token);

    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      token = await this.getAccessToken(true);
      response = await execute(token);
    }

    if (response.status === 404) {
      await response.body?.cancel().catch(() => {});
      if (this.config.defaultCacheTtlMs > 0) {
        this.cache.set(cacheKey, null, Math.min(this.config.defaultCacheTtlMs, 60_000));
      }
      return undefined;
    }

    if (!response.ok) {
      const snippet = (await response.text()).slice(0, 200);
      throw new WikimediaHttpError(
        `Wikimedia Enterprise Structured Contents failed (${response.status}): ${snippet}`,
        response.status,
        url
      );
    }

    const items = (await response.json()) as WmeArticleItem[];
    const item = Array.isArray(items) ? items[0] : undefined;
    if (!item) {
      return undefined;
    }

    const infobox: Record<string, string> = {};
    for (const box of item.infoboxes ?? []) {
      flattenInfoboxParts(box.has_parts, infobox);
    }

    const result: EnterpriseStructuredArticle = {
      name: item.name ?? safeTitle,
      lang: safeLang,
      infobox,
    };
    if (item.abstract) result.abstract = item.abstract.trim();
    if (item.description) result.description = item.description.trim();
    if (item.url) result.url = item.url;
    if (item.version?.identifier !== undefined) result.revid = item.version.identifier;

    if (this.config.defaultCacheTtlMs > 0) {
      const ttl = expectedRevid !== undefined ? 60 * 60_000 : this.config.defaultCacheTtlMs;
      this.cache.set(cacheKey, result, ttl);
    }
    return result;
  }
}
