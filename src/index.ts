#!/usr/bin/env node
import { createServer as createHttpServer } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SpareHashClient, validateBaseUrl } from "./client.js";
import { parseLandingUrl } from "./landing.js";
import { httpHandler, LOOPBACK, ProxyTrust } from "./http.js";
import { createServer, VERSION } from "./server.js";

const DEFAULT_API_URL = "https://sparehash.com/api/pool";

const USAGE = `sparehash-mcp ${VERSION}

Usage: sparehash-mcp [--http] [--port 8787] [--host 127.0.0.1]

  (default)   stdio transport, for Claude Desktop / Claude Code / Cursor.
              Needs SPAREHASH_API_KEY.
  --http      streamable HTTP transport at POST /. Each request must carry
              "Authorization: Bearer <your API key>". Default port 8787.

Environment:
  SPAREHASH_API_KEY   user API key (shk_...). Required for stdio.
  SPAREHASH_API_URL   SpareHash API base URL (default ${DEFAULT_API_URL}).
`;

function apiUrl(): string {
  return process.env.SPAREHASH_API_URL || DEFAULT_API_URL;
}

function parseArgs(argv: string[]) {
  const opts = { http: false, port: 8787, host: "127.0.0.1", help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--http") opts.http = true;
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--host") opts.host = String(argv[++i]);
    else if (a === "-h" || a === "--help") opts.help = true;
    else throw new Error(`Unknown argument: ${a}\n\n${USAGE}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error("--port must be an integer from 0 to 65535");
  }
  return opts;
}

async function runStdio() {
  const apiKey = process.env.SPAREHASH_API_KEY;
  if (!apiKey) {
    throw new Error("SPAREHASH_API_KEY is not set. Create a key in the dashboard under Settings > API keys.");
  }
  const server = createServer(new SpareHashClient({ baseUrl: apiUrl(), apiKey }));
  await server.connect(new StdioServerTransport());
}

async function runHttp(host: string, port: number) {
  const loopbackOnly = LOOPBACK.has(host) || host === "::1";
  validateBaseUrl(apiUrl());
  const srv = createHttpServer(httpHandler(apiUrl(), { loopbackOnly, landingUrl: parseLandingUrl(process.env.MCP_LANDING_URL), trustedProxies: ProxyTrust.parse(process.env.MCP_TRUSTED_PROXIES) }));
  // Slow-loris and idle-connection bounds.
  srv.headersTimeout = 15_000;
  srv.requestTimeout = 30_000;
  srv.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve) => srv.listen(port, host, resolve));
  const addr = srv.address();
  const shown = typeof addr === "object" && addr ? addr.port : port;
  // As the first process of a container node ignores SIGTERM unless told: finish what is running, then leave.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      srv.close(() => process.exit(0));
      srv.closeIdleConnections();
      setTimeout(() => process.exit(0), 10_000).unref();
    });
  }
  // stdout is free in HTTP mode; tests read this line to find the port.
  console.log(`sparehash-mcp listening on http://${host}:${shown}/ (API ${apiUrl()})`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (opts.http) await runHttp(opts.host, opts.port);
  else await runStdio();
}

main().catch((err) => {
  // Never write to stdout in stdio mode: it carries the protocol.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
