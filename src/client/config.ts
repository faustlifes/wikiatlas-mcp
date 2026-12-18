export const SERVER_NAME = "wikiatlas-mcp";
export const SERVER_VERSION = "0.2.0";
export const REPO_URL = "https://github.com/faustlifes/wikiatlas-mcp";

const LANG_CODE_REGEX = /^[a-z]{2,12}(-[a-z0-9]{2,12})*$/i;

export interface ClientConfig {
  userAgent: string;
  defaultLang: string;
  maxRequestsPerMinute: number;
  requestTimeoutMs: number;
  cacheMaxEntries: number;
  cacheMaxBytes: number;
  defaultCacheTtlMs: number;
  maxTotalRetryWaitMs: number;
}

function parseNumericEnv(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  options: { min: number; max?: number }
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < options.min || (options.max !== undefined && parsed > options.max)) {
    const range = options.max !== undefined ? `[${options.min}, ${options.max}]` : `>= ${options.min}`;
    throw new Error(`Invalid environment variable ${name}="${raw}". Expected a finite number ${range}.`);
  }
  return parsed;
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

export function validateSingleTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) {
    throw new Error("Wikipedia article title must not be empty.");
  }
  if (trimmed.includes("|")) {
    throw new Error(
      `Invalid Wikipedia article title "${title}": pipe character "|" is not allowed in a single title.`
    );
  }
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  return {
    userAgent: buildUserAgent(env),
    defaultLang: normalizeLang(env["WIKIATLAS_DEFAULT_LANG"], "en"),
    maxRequestsPerMinute: parseNumericEnv(env, "WIKIATLAS_MAX_RPM", 150, { min: 1, max: 10_000 }),
    requestTimeoutMs: parseNumericEnv(env, "WIKIATLAS_TIMEOUT_MS", 15_000, { min: 100, max: 120_000 }),
    cacheMaxEntries: parseNumericEnv(env, "WIKIATLAS_CACHE_MAX_ENTRIES", 250, { min: 1, max: 10_000 }),
    cacheMaxBytes: parseNumericEnv(env, "WIKIATLAS_CACHE_MAX_BYTES", 32 * 1024 * 1024, {
      min: 1024,
      max: 512 * 1024 * 1024,
    }),
    defaultCacheTtlMs: parseNumericEnv(env, "WIKIATLAS_CACHE_TTL_MS", 5 * 60_000, { min: 0 }),
    maxTotalRetryWaitMs: parseNumericEnv(env, "WIKIATLAS_MAX_RETRY_WAIT_MS", 10_000, {
      min: 0,
      max: 60_000,
    }),
  };
}
