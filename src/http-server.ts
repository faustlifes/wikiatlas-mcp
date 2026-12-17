import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SERVER_NAME, SERVER_VERSION } from "./client/config.js";
import { createServerFromClients, createSharedClients, type SharedClients } from "./server.js";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const CORS_ALLOW_HEADERS = "Authorization, Content-Type, Accept, mcp-protocol-version";
const CORS_ALLOW_METHODS = "POST, OPTIONS";

export interface HttpServerOptions {
  host: string;
  port: number;
  path: string;
  authToken?: string | undefined;
  allowInsecureNoAuth?: boolean | undefined;
  allowedOrigins?: string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  clients?: SharedClients | undefined;
}

export interface RunningHttpServer {
  server: Server;
  url: string;
  healthUrl: string;
  port: number;
  close: (graceMs?: number) => Promise<void>;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isOriginAllowed(origin: string | undefined, allowedOrigins?: string[]): boolean {
  if (!origin) {
    return true;
  }
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.includes("*") || allowedOrigins.includes(origin);
  }
  return isLoopbackOrigin(origin);
}

function setCorsHeaders(res: ServerResponse, origin: string | undefined): void {
  if (!origin) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  res.setHeader("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function resolveAuthToken(
  explicitToken: string | undefined,
  env: NodeJS.ProcessEnv
): string | undefined {
  const raw = explicitToken !== undefined ? explicitToken : env["WIKIATLAS_AUTH_TOKEN"];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(
      "WIKIATLAS_AUTH_TOKEN is set but empty/whitespace-only. Provide a non-empty secret token or unset the variable."
    );
  }
  return trimmed;
}

function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  // RFC 7235: authentication schemes are case-insensitive
  const match = authHeader.match(/^bearer\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error("BODY_TOO_LARGE");
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) {
    return undefined;
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return undefined;
  }
  return JSON.parse(raw);
}

export async function startStreamableHttpServer(
  options: HttpServerOptions
): Promise<RunningHttpServer> {
  const env = options.env ?? process.env;
  const authToken = resolveAuthToken(options.authToken, env);

  if (!isLoopbackHost(options.host) && !authToken && !options.allowInsecureNoAuth) {
    throw new Error(
      `Refusing to bind non-loopback host "${options.host}" without WIKIATLAS_AUTH_TOKEN. Set WIKIATLAS_AUTH_TOKEN (recommended, behind a TLS reverse proxy) or pass --insecure to explicitly allow unauthenticated network access.`
    );
  }

  const mcpPath = options.path.startsWith("/") ? options.path : `/${options.path}`;
  if (mcpPath === "/health") {
    throw new Error('Invalid MCP path "/health": "/health" is reserved for the health-check endpoint.');
  }

  const clients = options.clients ?? createSharedClients(env);
  const allowedOrigins =
    options.allowedOrigins ??
    env["WIKIATLAS_ALLOWED_ORIGINS"]
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let pathname: string;
    try {
      // Use a constant base so a malformed Host header can never throw here
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      sendJson(res, 400, { error: "Bad Request: malformed URL" });
      return;
    }

    if (pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, {
        status: "ok",
        name: SERVER_NAME,
        version: SERVER_VERSION,
        transport: "streamable-http",
      });
      return;
    }

    if (pathname !== mcpPath) {
      sendJson(res, 404, { error: "Not Found" });
      return;
    }

    // DNS rebinding / browser CSRF protection
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, allowedOrigins)) {
      sendJson(res, 403, { error: "Forbidden origin" });
      return;
    }
    setCorsHeaders(res, origin);

    // CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // Optional Bearer token authentication (RFC 7235 case-insensitive scheme)
    if (authToken) {
      const provided = extractBearerToken(req.headers.authorization);
      if (!provided || !constantTimeEquals(provided, authToken)) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="wikiatlas-mcp"');
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      sendJson(res, 405, {
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed. Use POST for stateless Streamable HTTP MCP requests.",
        },
        id: null,
      });
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = await readJsonBody(req);
    } catch (error: unknown) {
      if (error instanceof Error && error.message === "BODY_TOO_LARGE") {
        sendJson(res, 413, { error: "Payload too large" });
        return;
      }
      sendJson(res, 400, {
        jsonrpc: "2.0",
        error: { code: -32700, message: "Parse error: invalid JSON body" },
        id: null,
      });
      return;
    }

    const mcpServer = createServerFromClients(clients);
    const transport = new StreamableHTTPServerTransport();

    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  };

  const httpServer = createHttpServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      console.error("Unhandled error in Streamable HTTP MCP server:", error);
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, options.host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const addr = httpServer.address() as AddressInfo;
  const boundHost = addr.address.includes(":") ? `[${addr.address}]` : addr.address;
  const baseUrl = `http://${boundHost}:${addr.port}`;

  return {
    server: httpServer,
    url: `${baseUrl}${mcpPath}`,
    healthUrl: `${baseUrl}/health`,
    port: addr.port,
    close: (graceMs = 5_000) =>
      new Promise<void>((resolve, reject) => {
        const forceTimer = setTimeout(() => {
          httpServer.closeAllConnections();
        }, graceMs);
        forceTimer.unref();

        httpServer.close((err) => {
          clearTimeout(forceTimer);
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
}
