import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { formatHelpText, parseCliArgs } from "../src/cli.js";
import { startStreamableHttpServer } from "../src/http-server.js";

describe("CLI argument parsing", () => {
  it("parses defaults, flags, and environment variables", () => {
    expect(parseCliArgs([], {})).toEqual({
      transport: "stdio",
      host: "127.0.0.1",
      port: 3000,
      path: "/mcp",
      showHelp: false,
      showVersion: false,
    });

    expect(
      parseCliArgs(["--transport", "http", "--host=0.0.0.0", "-p", "8080", "--path", "custom"], {})
    ).toEqual({
      transport: "http",
      host: "0.0.0.0",
      port: 8080,
      path: "/custom",
      showHelp: false,
      showVersion: false,
    });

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

    expect(parseCliArgs(["--help"], {}).showHelp).toBe(true);
    expect(parseCliArgs(["-v"], {}).showVersion).toBe(true);
    expect(formatHelpText()).toContain("--transport");
  });

  it("rejects invalid ports, transports, and unknown flags", () => {
    expect(() => parseCliArgs(["--port", "abc"], {})).toThrow(/Invalid port/);
    expect(() => parseCliArgs(["--port", "70000"], {})).toThrow(/Invalid port/);
    expect(() => parseCliArgs(["--transport", "ws"], {})).toThrow(/Invalid --transport/);
    expect(() => parseCliArgs(["--bogus"], {})).toThrow(/Unknown CLI argument/);
  });
});

describe("Streamable HTTP MCP server", () => {
  it("serves /health, enforces origin/auth/method guards, and connects via StreamableHTTPClientTransport", async () => {
    const running = await startStreamableHttpServer({
      host: "127.0.0.1",
      port: 0,
      path: "/mcp",
      authToken: "secret-test-token",
    });

    try {
      // 1. Health check
      const healthRes = await fetch(running.healthUrl);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { status: string; name: string; transport: string };
      expect(healthJson).toMatchObject({
        status: "ok",
        name: "wikiatlas-mcp",
        transport: "streamable-http",
      });

      // 2. 404 on unknown path
      const notFound = await fetch(`http://127.0.0.1:${running.port}/unknown`);
      expect(notFound.status).toBe(404);

      // 3. 403 on disallowed Origin header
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

      // 4. 401 when Bearer token is missing or wrong
      const unauth = await fetch(running.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(unauth.status).toBe(401);

      // 5. 405 on GET /mcp (stateless mode)
      const getMcp = await fetch(running.url, {
        method: "GET",
        headers: { Authorization: "Bearer secret-test-token" },
      });
      expect(getMcp.status).toBe(405);

      // 6. 400 on invalid JSON body
      const badJson = await fetch(running.url, {
        method: "POST",
        headers: {
          Authorization: "Bearer secret-test-token",
          "Content-Type": "application/json",
        },
        body: "{not-json",
      });
      expect(badJson.status).toBe(400);

      // 7. Full MCP Client handshake + listing over StreamableHTTPClientTransport
      const client = new Client({ name: "http-test-client", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(running.url), {
        requestInit: {
          headers: { Authorization: "Bearer secret-test-token" },
        },
      });
      await client.connect(transport);
      try {
        const [{ tools }, { resourceTemplates }, { prompts }] = await Promise.all([
          client.listTools(),
          client.listResourceTemplates(),
          client.listPrompts(),
        ]);
        expect(tools).toHaveLength(7);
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
