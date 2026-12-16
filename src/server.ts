import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConfig, SERVER_NAME, SERVER_VERSION, type ClientConfig } from "./client/config.js";
import { WikimediaHttpClient } from "./client/http.js";
import { WikidataClient } from "./client/wikidata.js";
import { WikimediaClient } from "./client/wikimedia.js";
import { registerResourcesAndPrompts } from "./primitives/register.js";
import { registerAdvancedTools } from "./tools/advanced.js";
import { registerCoreTools } from "./tools/register.js";

export interface SharedClients {
  config: ClientConfig;
  httpClient: WikimediaHttpClient;
  wikimediaClient: WikimediaClient;
  wikidataClient: WikidataClient;
}

export function createSharedClients(env: NodeJS.ProcessEnv = process.env): SharedClients {
  const config = loadConfig(env);
  const httpClient = new WikimediaHttpClient(config);
  const wikimediaClient = new WikimediaClient(httpClient, config);
  const wikidataClient = new WikidataClient(httpClient, config);
  return { config, httpClient, wikimediaClient, wikidataClient };
}

export function createServer(
  envOrClients: NodeJS.ProcessEnv | SharedClients = process.env
): McpServer {
  const clients =
    "wikimediaClient" in envOrClients
      ? (envOrClients as SharedClients)
      : createSharedClients(envOrClients as NodeJS.ProcessEnv);

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerCoreTools(server, clients.wikimediaClient);
  registerAdvancedTools(server, clients.wikimediaClient, clients.wikidataClient);
  registerResourcesAndPrompts(server, clients.wikimediaClient);
  return server;
}
