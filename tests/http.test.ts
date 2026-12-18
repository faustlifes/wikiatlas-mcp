import { createConnection } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { formatHelpText, parseCliArgs } from "../src/cli.js";
import { startStreamableHttpServer } from "../src/http-server.js";

function sendRawHttp(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(rawRequest);
    });
    let response = "";
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString("utf8");
    });
    socket.on("end", () => resolve(response));
    socket.on("error", reject);
  });
}

describe("CLI argument parsing", () => {
  it("parses defaults, flags, and environment variables", () => {
    expect(parseCliArgs([], {})).toEqual({
      transport: "stdio",
      host: "127.0.0.1",
      port: 3000,
      path: "/mcp",
      allowInsecureNoAuth: false,
      showHelp: false,
      showVersion: false,
    });

    expect(
      parseCliArgs(
        ["--transport", "http", "--host=0.0.0.0", "-p", "8080", "--path", "custom", "--insecure"],
        {}
      )
    ).toEqual({
      transport: "http",
      host: "0.0.0.0",
      port: 8080,
      path: "/custom",
      allowInsecureNoAuth: true,
      showHelp: false,
      showVersion: false,
    });

    // CLI --transport overrides invalid WIKIATLAS_TRANSPORT
    expect(parseCliArgs(["--transport", "stdio"], { WIKIATLAS_TRANSPORT: "bogus" }).transport).toBe(
      "stdio"
    );

    expect(
      parseCliArgs([], {
        WIKIATLAS_TRANSPORT: "http",
        WIKIATLAS_HOST: "localhost",
        WIKIATLAS_PORT: "4123",
        WIKIATLAS_MCP_PATH: "/api/mcp",
      })
    ).toMatchObject({
      transport: "http",
      host: "localhost",
      port: 4123,
      path: "/api/mcp",
    });

    expect(
      parseCliArgs([], {
        WIKIATLAS_TRANSPORT: "http",
        PORT: "8080",
      })
    ).toMatchObject({
      transport: "http",
      port: 8080,
    });

    expect(parseCliArgs(["--help"], {}).showHelp).toBe(true);
    expect(parseCliArgs(["-v"], {}).showVersion).toBe(true);
    expect(formatHelpText()).toContain("--insecure");
  });

  it("rejects invalid ports, transports, reserved /health path, HTTP flags in stdio mode, and unknown flags", () => {
    expect(() => parseCliArgs(["--transport", "http", "--port", "abc"], {})).toThrow(/Invalid port/);
    expect(() => parseCliArgs(["--transport", "http", "--port", "70000"], {})).toThrow(/Invalid port/);
    expect(() => parseCliArgs(["--transport", "ws"], {})).toThrow(/Invalid --transport/);
    expect(() => parseCliArgs(["--transport", "http", "--path", "/health"], {})).toThrow(/reserved/);
    expect(() => parseCliArgs(["--port", "8080"], {})).toThrow(/HTTP-only flags/);
    expect(() => parseCliArgs(["--bogus"], {})).toThrow(/Unknown CLI argument/);
  });
});

describe("Streamable HTTP startup security guards", () => {
  it("refuses blank/whitespace WIKIATLAS_AUTH_TOKEN and non-loopback bind without token", async () => {
    await expect(
      startStreamableHttpServer({
        host: "127.0.0.1",
        port: 0,
        path: "/mcp",
        env: { WIKIATLAS_AUTH_TOKEN: "   " },
      })
    ).rejects.toThrow(/empty\/whitespace-only/);

    await expect(
      startStreamableHttpServer({
        host: "0.0.0.0",
        port: 0,
        path: "/mcp",
        env: {},
      })
    ).rejects.toThrow(/Refusing to bind non-loopback host/);

    // Explicit --insecure allows non-loopback bind without token
    const insecure = await startStreamableHttpServer({
      host: "0.0.0.0",
      port: 0,
      path: "/mcp",
      allowInsecureNoAuth: true,
      env: {},
    });
    await insecure.close();
  });
});

describe("Streamable HTTP MCP server", () => {
  it("survives malformed Host header, supports CORS & case-insensitive Bearer, and serves MCP over HTTP", async () => {
    const running = await startStreamableHttpServer({
      host: "127.0.0.1",
      port: 0,
      path: "/mcp",
      authToken: "secret-test-token",
    });

    try {
      // 1. Malformed Host header must NOT crash the server
      const rawRes = await sendRawHttp(
        running.port,
        "POST /mcp HTTP/1.1\r\nHost: bad host[\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}"
      );
      expect(rawRes).toMatch(/^HTTP\/1\.1 (400|401) /);

      // Server is still alive and healthy after malformed Host request
      const healthRes = await fetch(running.healthUrl);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { status: string; name: string; transport: string };
      expect(healthJson).toMatchObject({
        status: "ok",
        name: "wikiatlas-mcp",
        transport: "streamable-http",
      });

      // 2. CORS OPTIONS preflight from allowed loopback origin
      const preflight = await fetch(running.url, {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type, mcp-protocol-version",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
      expect(preflight.headers.get("access-control-allow-headers")).toContain("mcp-protocol-version");

      // 3. 404 on unknown path, 403 on disallowed origin, 401 on missing auth, 405 on GET, 400 on bad JSON
      expect((await fetch(`http://127.0.0.1:${running.port}/unknown`)).status).toBe(404);

      const badOrigin = await fetch(running.url, {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          Authorization: "Bearer secret-test-token",
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      expect(badOrigin.status).toBe(403);

      const unauth = await fetch(running.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(unauth.status).toBe(401);

      const getMcp = await fetch(running.url, {
        method: "GET",
        headers: { Authorization: "bearer secret-test-token" },
      });
      expect(getMcp.status).toBe(405);

      const badJson = await fetch(running.url, {
        method: "POST",
        headers: {
          Authorization: "bearer secret-test-token",
          "Content-Type": "application/json",
        },
        body: "{not-json",
      });
      expect(badJson.status).toBe(400);

      // 4. Full MCP Client handshake + listing over StreamableHTTPClientTransport using lowercase "bearer"
      const client = new Client({ name: "http-test-client", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(running.url), {
        requestInit: {
          headers: { Authorization: "bearer secret-test-token" },
        },
      });
      await client.connect(transport);
      try {
        const [{ tools }, { resourceTemplates }, { prompts }] = await Promise.all([
          client.listTools(),
          client.listResourceTemplates(),
          client.listPrompts(),
        ]);
        expect(tools).toHaveLength(8);
        expect(resourceTemplates).toHaveLength(4);
        expect(prompts).toHaveLength(3);
      } finally {
        await client.close();
      }
    } finally {
      await running.close();
    }
  });
});
