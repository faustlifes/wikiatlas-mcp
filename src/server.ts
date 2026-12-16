import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConfig, SERVER_NAME, SERVER_VERSION } from "./client/config.js";
import { WikimediaHttpClient } from "./client/http.js";
import { WikidataClient } from "./client/wikidata.js";
import { WikimediaClient } from "./client/wikimedia.js";
import { registerResourcesAndPrompts } from "./primitives/register.js";
import { registerAdvancedTools } from "./tools/advanced.js";
import { registerCoreTools } from "./tools/register.js";

export function createServer(env: NodeJS.ProcessEnv = process.env): McpServer {
  const config = loadConfig(env);
  const httpClient = new WikimediaHttpClient(config);
  const wikimediaClient = new WikimediaClient(httpClient, config);
  const wikidataClient = new WikidataClient(httpClient, config);

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerCoreTools(server, wikimediaClient);
  registerAdvancedTools(server, wikimediaClient, wikidataClient);
  registerResourcesAndPrompts(server, wikimediaClient);
  return server;
}
