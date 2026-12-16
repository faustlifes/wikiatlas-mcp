import { timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SERVER_NAME, SERVER_VERSION } from "./client/config.js";
import { createServer, createSharedClients, type SharedClients } from "./server.js";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

export interface HttpServerOptions {
  host: string;
  port: number;
  path: string;
  authToken?: string | undefined;
  allowedOrigins?: string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  clients?: SharedClients | undefined;
}

export interface RunningHttpServer {
  server: Server;
  url: string;
  healthUrl: string;
  port: number;
  close: () => Promise<void>;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "::1" ||
      parsed.hostname === "[::1]"
    );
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

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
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
  const clients = options.clients ?? createSharedClients(env);
  const authToken = options.authToken ?? env["WIKIATLAS_AUTH_TOKEN"]?.trim() ?? undefined;
  const allowedOrigins =
    options.allowedOrigins ??
    env["WIKIATLAS_ALLOWED_ORIGINS"]
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const mcpPath = options.path.startsWith("/") ? options.path : `/${options.path}`;

  const httpServer = createHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (reqUrl.pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, {
        status: "ok",
        name: SERVER_NAME,
        version: SERVER_VERSION,
        transport: "streamable-http",
      });
      return;
    }

    if (reqUrl.pathname !== mcpPath) {
      sendJson(res, 404, { error: "Not Found" });
      return;
    }

    // DNS rebinding / browser CSRF protection
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, allowedOrigins)) {
      sendJson(res, 403, { error: "Forbidden origin" });
      return;
    }

    // Optional Bearer token authentication
    if (authToken) {
      const authHeader = req.headers.authorization ?? "";
      const prefix = "Bearer ";
      const provided = authHeader.startsWith(prefix) ? authHeader.slice(prefix.length) : "";
      if (!provided || !constantTimeEquals(provided, authToken)) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="wikiatlas-mcp"');
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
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

    const mcpServer = createServer(clients);
    const transport = new StreamableHTTPServerTransport();

    res.on("close", () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (error: unknown) {
      console.error("Error handling Streamable HTTP MCP request:", error);
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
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
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
