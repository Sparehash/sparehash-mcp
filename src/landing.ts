import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * One host, two services (docs/deploy/MCP.md). A platform that maps a whole domain to one service (HostWolf) cannot
 * split browser visits from MCP calls itself, so when MCP_LANDING_URL names the website (for example http://web:3000)
 * this server hands the landing page to it: GET/HEAD of the pages and assets below are relayed, with the visitor's
 * Host header kept (the website keys the landing page on it). Everything else stays an MCP endpoint. Keep the
 * paths in step with docker/Caddyfile.example.
 */
const LANDING_PATH = /^\/(?:(?:en|es|pt|fr|de|it|nl|pl|tr|ru|fi|ja|zh-Hans|id|ar)\/?$|_next\/|img\/|fonts\/|api\/llm\/mcp\/)/;

export function isLandingPath(pathname: string): boolean {
  return LANDING_PATH.test(pathname);
}

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "proxy-connection"]);

/** Parses MCP_LANDING_URL (http or https, no credentials, no path); undefined when unset or invalid. */
export function parseLandingUrl(raw: string | undefined): URL | undefined {
  if (!raw?.trim()) return undefined;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error("MCP_LANDING_URL is not a valid URL.");
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || (u.pathname !== "/" && u.pathname !== "")) {
    throw new Error("MCP_LANDING_URL must be http(s)://host[:port] without credentials or a path.");
  }
  return u;
}

/** Relays one GET/HEAD to the website and streams the answer back. `path` is the normalised path and query that was checked. */
export function relayLanding(target: URL, path: string, req: IncomingMessage, res: ServerResponse): void {
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || HOP.has(k) || k === "content-length") continue;
    headers[k] = v;
  }
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  const up = request(
    { protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path, headers, timeout: 15_000 },
    (r) => {
      const out: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP.has(k)) out[k] = v;
      res.writeHead(r.statusCode ?? 502, out);
      r.on("error", () => res.destroy()); // the website broke off mid-answer: do not leave the visitor waiting
      r.pipe(res);
    },
  );
  up.on("timeout", () => up.destroy());
  up.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "the landing page is unavailable" }));
    } else res.destroy();
  });
  res.on("close", () => up.destroy());
  up.end();
}
