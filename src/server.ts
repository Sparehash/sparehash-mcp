import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SpareHashClient } from "./client.js";
import { registerTools } from "./tools.js";

export const VERSION = "0.1.0";

export function createServer(client: SpareHashClient): McpServer {
  const server = new McpServer(
    { name: "sparehash", version: VERSION },
    {
      instructions:
        "SpareHash mining network. Read tools are always safe. pause_device, resume_device, set_payout_coin and request_payout change the account and need a full-access key. request_payout moves funds: always get explicit user approval first.",
    },
  );
  registerTools(server, client);
  return server;
}
