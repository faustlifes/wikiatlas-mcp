export const SERVER_NAME = "wikiatlas-mcp";
export const SERVER_VERSION = "0.1.0";
export const REPO_URL = "https://github.com/faustlifes/wikiatlas-mcp";

const LANG_CODE_REGEX = /^[a-z]{2,12}(-[a-z0-9]{2,12})*$/i;

export interface ClientConfig {
  userAgent: string;
  defaultLang: string;
  maxRequestsPerMinute: number;
  requestTimeoutMs: number;
  cacheMaxEntries: number;
  defaultCacheTtlMs: number;
}

export function buildUserAgent(env: NodeJS.ProcessEnv = process.env): string {
  const custom = env["WIKIATLAS_USER_AGENT"]?.trim();
  if (custom) {
    return custom;
  }
  const contact = env["WIKIATLAS_CONTACT"]?.trim() || REPO_URL;
  return `${SERVER_NAME}/${SERVER_VERSION} (${contact}) Node/${process.versions.node}`;
}

export function normalizeLang(lang?: string, fallback = "en"): string {
  const value = (lang ?? fallback).trim().toLowerCase();
  if (!LANG_CODE_REGEX.test(value)) {
    throw new Error(
      `Invalid Wikipedia language code "${lang}". Expected a Wikimedia subdomain such as "en", "de", "ja", "simple", or "zh-yue".`
    );
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  return {
    userAgent: buildUserAgent(env),
    defaultLang: normalizeLang(env["WIKIATLAS_DEFAULT_LANG"], "en"),
    maxRequestsPerMinute: Number(env["WIKIATLAS_MAX_RPM"] ?? 150),
    requestTimeoutMs: Number(env["WIKIATLAS_TIMEOUT_MS"] ?? 15_000),
    cacheMaxEntries: Number(env["WIKIATLAS_CACHE_MAX_ENTRIES"] ?? 500),
    defaultCacheTtlMs: Number(env["WIKIATLAS_CACHE_TTL_MS"] ?? 5 * 60_000),
  };
}
