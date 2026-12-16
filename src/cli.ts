import { SERVER_NAME, SERVER_VERSION } from "./client/config.js";

export type TransportMode = "stdio" | "http";

export interface CliOptions {
  transport: TransportMode;
  host: string;
  port: number;
  path: string;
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
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function parseCliArgs(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): CliOptions {
  const envTransport = (env["WIKIATLAS_TRANSPORT"] ?? "stdio").trim().toLowerCase();
  if (envTransport !== "stdio" && envTransport !== "http") {
    throw new Error(`Invalid WIKIATLAS_TRANSPORT="${env["WIKIATLAS_TRANSPORT"]}". Expected "stdio" or "http".`);
  }

  const options: CliOptions = {
    transport: envTransport,
    host: env["WIKIATLAS_HOST"]?.trim() || "127.0.0.1",
    port: env["WIKIATLAS_PORT"] ? parsePort(env["WIKIATLAS_PORT"], "WIKIATLAS_PORT") : 3000,
    path: normalizePath(env["WIKIATLAS_MCP_PATH"] ?? "/mcp"),
    showHelp: false,
    showVersion: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      options.showHelp = true;
    } else if (arg === "-v" || arg === "--version") {
      options.showVersion = true;
    } else if (arg === "--transport" || arg === "-t") {
      const next = argv[++i];
      if (next !== "stdio" && next !== "http") {
        throw new Error(`Invalid --transport value "${next ?? ""}". Expected "stdio" or "http".`);
      }
      options.transport = next;
    } else if (arg.startsWith("--transport=")) {
      const val = arg.slice("--transport=".length);
      if (val !== "stdio" && val !== "http") {
        throw new Error(`Invalid --transport value "${val}". Expected "stdio" or "http".`);
      }
      options.transport = val;
    } else if (arg === "--host") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --host.");
      options.host = next.trim();
    } else if (arg.startsWith("--host=")) {
      const val = arg.slice("--host=".length).trim();
      if (!val) throw new Error("Missing value for --host.");
      options.host = val;
    } else if (arg === "--port" || arg === "-p") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --port.");
      options.port = parsePort(next, "--port");
    } else if (arg.startsWith("--port=")) {
      options.port = parsePort(arg.slice("--port=".length), "--port");
    } else if (arg === "--path") {
      const next = argv[++i];
      if (!next) throw new Error("Missing value for --path.");
      options.path = normalizePath(next);
    } else if (arg.startsWith("--path=")) {
      options.path = normalizePath(arg.slice("--path=".length));
    } else {
      throw new Error(`Unknown CLI argument "${arg}". Run with --help to see supported options.`);
    }
  }

  return options;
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
    "  -v, --version                 Print version and exit",
    "  -h, --help                    Show this help message and exit",
    "",
    "Security (HTTP mode):",
    "  WIKIATLAS_AUTH_TOKEN          Optional Bearer token required on MCP requests",
    "  WIKIATLAS_ALLOWED_ORIGINS     Comma-separated allowed Origin headers (defaults to loopback)",
  ].join("\n");
}
