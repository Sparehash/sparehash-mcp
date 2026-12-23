import { isLandingPath, relayLanding } from "./landing.js";
import { createHash } from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SpareHashClient } from "./client.js";
import { createServer, VERSION } from "./server.js";

const MAX_BODY = 1 << 20;

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);
}

class BodyTimeout extends Error {}

async function readBody(req: IncomingMessage, timeoutMs: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BodyTimeout("the request body took too long")), timeoutMs);
  });
  const read = (async () => {
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY) throw new Error("body too large");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  })();
  read.catch(() => undefined); // after a timeout nobody waits for it any more
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** In-flight request cap and a per-key request budget, so one caller cannot starve the rest. */
const MAX_IN_FLIGHT = 64;
const PER_KEY_PER_MINUTE = 120;
/** A request holds one of the in-flight slots while its body arrives, so a body must arrive promptly. */
const BODY_READ_MS = 10_000;
const KEY_RE = /^[A-Za-z0-9_.~+=-]{6,256}$/;

/** Hard cap on tracked budget entries (least recently used are dropped first), so a flood of distinct keys or addresses cannot grow memory. */
export const MAX_BUDGET_ENTRIES = 50_000;
/** Requests whose API key the backend rejected, per client address per minute. */
const REJECTED_PER_IP_PER_MINUTE = 20;

export class KeyBudget {
  private readonly hits = new Map<string, { start: number; n: number }>();
  constructor(
    private readonly limit: number,
    private readonly now: () => number = Date.now,
    private readonly maxEntries: number = MAX_BUDGET_ENTRIES,
  ) {}
  /** Seconds until the budget frees up, or 0 when it is not exhausted. Does not count. */
  wait(key: string): number {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || t - h.start >= 60_000 || h.n < this.limit) return 0;
    return Math.max(1, Math.ceil((h.start + 60_000 - t) / 1000));
  }
  /** Returns seconds to wait, or 0 when the call may proceed. */
  take(key: string): number {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (t - v.start >= 60_000) this.hits.delete(k);
    let h = this.hits.get(key);
    if (!h || t - h.start >= 60_000) h = { start: t, n: 0 };
    // Re-insert so Map order is least-recently-used first, then enforce the hard cap.
    this.hits.delete(key);
    this.hits.set(key, h);
    while (this.hits.size > this.maxEntries) this.hits.delete(this.hits.keys().next().value as string);
    if (h.n >= this.limit) return Math.max(1, Math.ceil((h.start + 60_000 - t) / 1000));
    h.n++;
    return 0;
  }
  get size(): number {
    return this.hits.size;
  }
}

/** The caller's address for budgeting and for the backend's own limits; IPv6 callers share a budget per /64. */
export function callerAddress(raw: string | undefined): string {
  let ip = (raw ?? "").replace(/^::ffff:/i, "");
  if (ip.includes(":")) {
    const zone = ip.indexOf("%");
    if (zone >= 0) ip = ip.slice(0, zone);
    const parts = (ip.split("::")[0] ?? "").split(":");
    return parts.length >= 4 ? `${parts.slice(0, 4).join(":")}::/64` : ip;
  }
  return ip;
}

/** Which peers may speak for the caller through X-Forwarded-For: loopback always, plus the listed addresses or CIDRs. */
export class ProxyTrust {
  private readonly list = new BlockList();
  constructor(entries: readonly string[] = []) {
    for (const raw of entries) {
      const e = raw.trim();
      if (!e) continue;
      const [addr, bits] = e.split("/");
      const fam = isIP(addr ?? "");
      if (!addr || !fam || (bits !== undefined && !/^\d{1,3}$/.test(bits))) throw new Error(`trusted proxy ${JSON.stringify(e)} is not an address or CIDR`);
      const family = fam === 4 ? "ipv4" : "ipv6";
      if (bits === undefined) this.list.addAddress(addr, family);
      else this.list.addSubnet(addr, Number(bits), family);
    }
  }
  /** Parses a comma separated list such as the MCP_TRUSTED_PROXIES variable. */
  static parse(csv: string | undefined): ProxyTrust {
    return new ProxyTrust((csv ?? "").split(","));
  }
  trusts(raw: string | undefined): boolean {
    const ip = (raw ?? "").replace(/^::ffff:/i, "").replace(/%.*$/, "");
    const fam = isIP(ip);
    if (!fam) return false;
    if (ip === "::1" || (fam === 4 && ip.startsWith("127."))) return true;
    return this.list.check(ip, fam === 4 ? "ipv4" : "ipv6");
  }
}

/**
 * The caller's address. A direct peer is the caller. A trusted peer (the reverse proxy in front of this
 * server) relays the caller in X-Forwarded-For: walk it from the right, past every trusted hop, and the
 * first untrusted entry is the caller, so a client-supplied prefix can never choose the address that is
 * budgeted. Same rule as the backend's authIP.
 */
export function clientAddress(peer: string | undefined, forwarded: string | string[] | undefined, trust: ProxyTrust): string | undefined {
  if (!peer || !trust.trusts(peer)) return peer;
  const parts = (Array.isArray(forwarded) ? forwarded.join(",") : (forwarded ?? "")).split(",");
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = (parts[i] ?? "").trim().replace(/^::ffff:/i, "");
    if (!isIP(p)) break;
    if (!trust.trusts(p) || i === 0) return p;
  }
  return peer;
}

/** A plain browser navigation: GET/HEAD asking for HTML, with no event-stream request and no MCP or auth header. Keep in step with docs/deploy/MCP.md. */
export function isBrowserVisit(req: IncomingMessage): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const accept = String(req.headers.accept ?? "").toLowerCase();
  return accept.includes("text/html") && !accept.includes("text/event-stream") && !req.headers["mcp-session-id"] && !req.headers["mcp-protocol-version"] && !req.headers.authorization;
}

export const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Builds the HTTP handler. Stateless: every request gets its own server bound to the caller's key. */
export function httpHandler(baseUrl: string, opts: { loopbackOnly: boolean; landingUrl?: URL; maxInFlight?: number; perKeyPerMinute?: number; rejectedPerIpPerMinute?: number; bodyReadMs?: number; trustedProxies?: ProxyTrust }) {
  const trust = opts.trustedProxies ?? new ProxyTrust();
  const maxInFlight = opts.maxInFlight ?? MAX_IN_FLIGHT;
  const budget = new KeyBudget(opts.perKeyPerMinute ?? PER_KEY_PER_MINUTE);
  const rejected = new KeyBudget(opts.rejectedPerIpPerMinute ?? REJECTED_PER_IP_PER_MINUTE);
  let inFlight = 0;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      return sendJson(res, 400, { error: "bad request" }); // for example "GET //"
    }
    // The endpoint and the landing page share one address. The proxy sends browsers to the web app; one that reaches this server anyway is sent there too.
    // With MCP_LANDING_URL set (a platform that cannot route by header) this server relays the landing page itself.
    if (opts.landingUrl && (req.method === "GET" || req.method === "HEAD") && ((url.pathname === "/" && isBrowserVisit(req)) || (url.pathname !== "/" && isLandingPath(url.pathname)))) {
      return relayLanding(opts.landingUrl, url.pathname + url.search, req, res);
    }
    if (url.pathname === "/" && isBrowserVisit(req)) {
      res.writeHead(302, { Location: `${(process.env.MCP_SITE_URL || "https://mcp.sparehash.com").replace(/\/+$/, "")}/` });
      return res.end();
    }
    if (url.pathname === "/healthz" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, name: "sparehash-mcp", version: VERSION });
    }
    if (url.pathname !== "/") return sendJson(res, 404, { error: "not found; the MCP endpoint is the root of this host" });

    // DNS-rebinding protection for local servers.
    const hostName = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (opts.loopbackOnly && !LOOPBACK.has(hostName)) {
      return rpcError(res, 403, "Forbidden host");
    }
    if (req.method !== "POST") {
      return rpcError(res, 405, "Method not allowed; POST JSON-RPC to the root", { Allow: "POST" });
    }
    const auth = req.headers.authorization ?? "";
    const apiKey = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
    if (!apiKey) {
      return rpcError(res, 401, "Missing API key: send 'Authorization: Bearer <your SpareHash API key>'", {
        "WWW-Authenticate": 'Bearer realm="sparehash-mcp"',
      });
    }
    const peer = clientAddress(req.socket.remoteAddress, req.headers["x-forwarded-for"], trust);
    const ip = callerAddress(peer);
    // Keys the backend refused count against the caller's address; past the budget we stop asking the backend at all.
    const lockedFor = rejected.wait(ip);
    if (lockedFor > 0) return rpcError(res, 429, "Too many rejected API keys; slow down.", { "Retry-After": String(lockedFor) });
    if (!KEY_RE.test(apiKey)) {
      rejected.take(ip);
      return rpcError(res, 401, "That does not look like a SpareHash API key.");
    }
    // Keyed by a hash, so the secret itself is never held in the budget table.
    const wait = budget.take(createHash("sha256").update(apiKey).digest("hex"));
    if (wait > 0) return rpcError(res, 429, "Too many requests for this API key; slow down.", { "Retry-After": String(wait) });
    if (inFlight >= maxInFlight) return rpcError(res, 503, "Server busy; retry shortly.", { "Retry-After": "1" });
    inFlight++;
    res.on("close", () => {
      inFlight--;
    });
    let body: unknown;
    try {
      body = await readBody(req, opts.bodyReadMs ?? BODY_READ_MS);
    } catch (err) {
      if (err instanceof BodyTimeout) {
        rejected.take(ip); // stalling callers run out of budget instead of holding every slot
        return rpcError(res, 408, err.message, { Connection: "close" });
      }
      return rpcError(res, 400, err instanceof Error ? `Bad request: ${err.message}` : "Bad request");
    }
    const server = createServer(new SpareHashClient({ baseUrl, apiKey, clientIp: peer ? peer.replace(/^::ffff:/i, "").replace(/%.*$/, "") : undefined, onRejectedKey: () => void rejected.take(ip) }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) rpcError(res, 500, "Internal server error");
    }
  };
  // One request must never end the process for everybody else.
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      await handle(req, res);
    } catch (err) {
      console.error(`request failed: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) rpcError(res, 500, "Internal server error");
      else res.destroy();
    }
  };
}
