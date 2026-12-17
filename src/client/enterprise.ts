import { normalizeLang, validateSingleTitle, type ClientConfig } from "./config.js";
import { WikimediaHttpError, type FetchFn } from "./http.js";

const WME_AUTH_URL = "https://auth.enterprise.wikimedia.com/v1/login";
const WME_STRUCTURED_BASE_URL = "https://api.enterprise.wikimedia.com/v2/structured-contents";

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

interface WmeLoginResponse {
  access_token?: string;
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
  const password = rawPass?.trim() ?? "";
  if (!username || !password) {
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
  private tokenExpiresAt = 0;
  private inflightLogin: Promise<string> | undefined;

  constructor(
    private readonly credentials: EnterpriseCredentials,
    private readonly config: ClientConfig,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = () => Date.now()
  ) {}

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.cachedToken && this.now() < this.tokenExpiresAt - 60_000) {
      return this.cachedToken;
    }
    if (this.inflightLogin) {
      return this.inflightLogin;
    }

    this.inflightLogin = (async () => {
      const response = await this.fetchFn(WME_AUTH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": this.config.userAgent,
        },
        body: JSON.stringify({
          username: this.credentials.username,
          password: this.credentials.password,
        }),
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });

      if (!response.ok) {
        const body = (await response.text()).slice(0, 200);
        throw new WikimediaHttpError(
          `Wikimedia Enterprise login failed (${response.status}): ${body}`,
          response.status,
          WME_AUTH_URL
        );
      }

      const data = (await response.json()) as WmeLoginResponse;
      if (!data.access_token) {
        throw new Error("Wikimedia Enterprise login response did not include an access_token.");
      }

      const expiresInSec = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
      this.cachedToken = data.access_token;
      this.tokenExpiresAt = this.now() + expiresInSec * 1_000;
      return data.access_token;
    })();

    try {
      return await this.inflightLogin;
    } finally {
      this.inflightLogin = undefined;
    }
  }

  async getStructuredArticle(
    title: string,
    lang?: string
  ): Promise<EnterpriseStructuredArticle | undefined> {
    const safeTitle = validateSingleTitle(title);
    const safeLang = normalizeLang(lang, this.config.defaultLang);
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
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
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
    return result;
  }
}
