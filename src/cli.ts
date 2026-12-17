import { SERVER_NAME, SERVER_VERSION } from "./client/config.js";

export type TransportMode = "stdio" | "http";

export interface CliOptions {
  transport: TransportMode;
  host: string;
  port: number;
  path: string;
  allowInsecureNoAuth: boolean;
  showHelp: boolean;
  showVersion: boolean;
}

function parsePort(raw: string, source: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid port "${raw}" from ${source}. Expected an integer between 0 and 65535.`);
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${raw}" from ${source}. Expected an integer between 0 and 65535.`);
  }
  return port;
}

function normalizePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/mcp";
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (normalized === "/health") {
    throw new Error('Invalid MCP path "/health": "/health" is reserved for the health-check endpoint.');
  }
  return normalized;
}

export function parseCliArgs(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): CliOptions {
  let cliTransport: TransportMode | undefined;
  let cliHost: string | undefined;
  let cliPort: number | undefined;
  let cliPath: string | undefined;
  let allowInsecureNoAuth = false;
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      showHelp = true;
    } else if (arg === "-v" || arg === "--version") {
      showVersion = true;
    } else if (arg === "--insecure") {
      allowInsecureNoAuth = true;
    } else if (arg === "--transport" || arg === "-t") {
      const next = argv[++i];
      if (next !== "stdio" && next !== "http") {
        throw new Error(`Invalid --transport value "${next ?? ""}". Expected "stdio" or "http".`);
      }
      cliTransport = next;
    } else if (arg.startsWith("--transport=")) {
      const val = arg.slice("--transport=".length);
      if (val !== "stdio" && val !== "http") {
        throw new Error(`Invalid --transport value "${val}". Expected "stdio" or "http".`);
      }
      cliTransport = val;
    } else if (arg === "--host") {
      const next = argv[++i];
      if (!next?.trim()) throw new Error("Missing value for --host.");
      cliHost = next.trim();
    } else if (arg.startsWith("--host=")) {
      const val = arg.slice("--host=".length).trim();
      if (!val) throw new Error("Missing value for --host.");
      cliHost = val;
    } else if (arg === "--port" || arg === "-p") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --port.");
      cliPort = parsePort(next, "--port");
    } else if (arg.startsWith("--port=")) {
      cliPort = parsePort(arg.slice("--port=".length), "--port");
    } else if (arg === "--path") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --path.");
      cliPath = normalizePath(next);
    } else if (arg.startsWith("--path=")) {
      cliPath = normalizePath(arg.slice("--path=".length));
    } else {
      throw new Error(`Unknown CLI argument "${arg}". Run with --help to see supported options.`);
    }
  }

  let transport: TransportMode;
  if (cliTransport !== undefined) {
    transport = cliTransport;
  } else {
    const envTransport = (env["WIKIATLAS_TRANSPORT"] ?? "stdio").trim().toLowerCase();
    if (envTransport !== "stdio" && envTransport !== "http") {
      throw new Error(
        `Invalid WIKIATLAS_TRANSPORT="${env["WIKIATLAS_TRANSPORT"]}". Expected "stdio" or "http".`
      );
    }
    transport = envTransport;
  }

  if (
    !showHelp &&
    !showVersion &&
    transport === "stdio" &&
    (cliHost !== undefined || cliPort !== undefined || cliPath !== undefined || allowInsecureNoAuth)
  ) {
    throw new Error(
      "HTTP-only flags (--host, --port, --path, --insecure) cannot be used with --transport stdio."
    );
  }

  const host = cliHost ?? (env["WIKIATLAS_HOST"]?.trim() || "127.0.0.1");
  const envPortRaw = env["WIKIATLAS_PORT"] ?? env["PORT"];
  const envPortSource = env["WIKIATLAS_PORT"] !== undefined ? "WIKIATLAS_PORT" : "PORT";
  const port = cliPort ?? (envPortRaw ? parsePort(envPortRaw, envPortSource) : 3000);
  const path = cliPath ?? normalizePath(env["WIKIATLAS_MCP_PATH"] ?? "/mcp");

  return {
    transport,
    host,
    port,
    path,
    allowInsecureNoAuth,
    showHelp,
    showVersion,
  };
}

export function formatHelpText(): string {
  return [
    `${SERVER_NAME} v${SERVER_VERSION} — Token-efficient Wikipedia & Wikidata MCP server`,
    "",
    "Usage:",
    "  wikiatlas-mcp [options]",
    "",
    "Options:",
    "  -t, --transport <stdio|http>  Transport mode (default: stdio, env: WIKIATLAS_TRANSPORT)",
    "  --host <host>                 HTTP bind host (default: 127.0.0.1, env: WIKIATLAS_HOST)",
    "  -p, --port <port>             HTTP bind port (default: 3000, env: WIKIATLAS_PORT)",
    "  --path <path>                 MCP HTTP endpoint path (default: /mcp, env: WIKIATLAS_MCP_PATH)",
    "  --insecure                    Allow binding a non-loopback host without WIKIATLAS_AUTH_TOKEN",
    "  -v, --version                 Print version and exit",
    "  -h, --help                    Show this help message and exit",
    "",
    "Security (HTTP mode):",
    "  WIKIATLAS_AUTH_TOKEN          Bearer token required on MCP requests (required for non-loopback binds)",
    "  WIKIATLAS_ALLOWED_ORIGINS     Comma-separated allowed Origin headers for CORS/DNS-rebinding protection",
  ].join("\n");
}
