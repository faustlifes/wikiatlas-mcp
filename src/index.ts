#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { formatHelpText, parseCliArgs } from "./cli.js";
import { SERVER_NAME, SERVER_VERSION } from "./client/config.js";
import { startStreamableHttpServer } from "./http-server.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const cli = parseCliArgs();

  if (cli.showHelp) {
    console.log(formatHelpText());
    return;
  }

  if (cli.showVersion) {
    console.log(`${SERVER_NAME} ${SERVER_VERSION}`);
    return;
  }

  if (cli.transport === "http") {
    const running = await startStreamableHttpServer({
      host: cli.host,
      port: cli.port,
      path: cli.path,
      allowInsecureNoAuth: cli.allowInsecureNoAuth,
    });
    console.error(`${SERVER_NAME} v${SERVER_VERSION} running on Streamable HTTP at ${running.url}`);

    const shutdown = () => {
      void running.close(3_000).finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return;
  }

  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

main().catch((error: unknown) => {
  console.error("Fatal error in wikiatlas-mcp:", error);
  process.exit(1);
});
