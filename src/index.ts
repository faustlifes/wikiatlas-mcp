#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, SERVER_NAME, SERVER_VERSION } from "./client/config.js";
import { WikimediaHttpClient } from "./client/http.js";
import { WikimediaClient } from "./client/wikimedia.js";
import { registerCoreTools } from "./tools/register.js";

export function createServer(env: NodeJS.ProcessEnv = process.env): McpServer {
  const config = loadConfig(env);
  const httpClient = new WikimediaHttpClient(config);
  const wikimediaClient = new WikimediaClient(httpClient, config);

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerCoreTools(server, wikimediaClient);
  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error("Fatal error in wikiatlas-mcp:", error);
    process.exit(1);
  });
}
