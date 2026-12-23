/** Thin client for the SpareHash user API (`/v1/me/*`), authenticated with a user API key. */

export class SpareHashApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Stable machine-readable error code from the API (for example "destination_not_saved"). */
    readonly code: string = "",
  ) {
    super(message);
    this.name = "SpareHashApiError";
  }
}

export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Caller address passed on as X-Forwarded-For (the backend must list this host in TRUSTED_PROXIES to honour it). */
  clientIp?: string;
  /** Called when the backend refuses the API key (401). */
  onRejectedKey?: () => void;
}

const MAX_RESPONSE_BYTES = 1 << 20;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A container platform's private service name (for example `web` in docker compose) is reachable only over its
 * internal network, so plain http to it does not cross a public network. It is accepted only when the operator
 * lists it by exact name in SPAREHASH_INTERNAL_HTTP_HOSTS, and only single-label names (no dot): a public host name
 * or an IP address can never be listed.
 */
function isInternalHost(hostname: string, list: string | undefined): boolean {
  if (!list || hostname.includes(".") || hostname.includes(":") || hostname.length === 0) return false;
  return list.split(",").map((h) => h.trim().toLowerCase()).filter((h) => /^[a-z0-9-]+$/.test(h)).includes(hostname.toLowerCase());
}

/**
 * The API key travels in every request, so plain http is only accepted for loopback (a local dev server).
 * Anything else must be https, and the URL must not embed credentials.
 */
export function validateBaseUrl(raw: string, internalHosts: string | undefined = process.env.SPAREHASH_INTERNAL_HTTP_HOSTS): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("SPAREHASH_API_URL is not a valid URL.");
  }
  if (u.username || u.password) throw new Error("SPAREHASH_API_URL must not contain credentials.");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && (LOOPBACK_HOSTS.has(u.hostname) || isInternalHost(u.hostname, internalHosts)))) {
    throw new Error("SPAREHASH_API_URL must use https:// (plain http is only allowed for localhost), otherwise your API key would cross the network unencrypted.");
  }
  return raw.replace(/\/+$/, "");
}

/** Device ids are server-generated slugs; anything else (dots, slashes, whitespace) never reaches a URL. */
export const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Backend text is untrusted: one line, no control characters, bounded, so it cannot flood or steer the model. */
export function cleanText(s: string, max = 200): string {
  // eslint-disable-next-line no-control-regex
  const flat = s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "..." : flat;
}

async function readCapped(res: Response): Promise<Record<string, unknown>> {
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_RESPONSE_BYTES) return {};
  const reader = res.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_RESPONSE_BYTES) {
      void reader.cancel();
      return {};
    }
    chunks.push(value);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class SpareHashClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly clientIp: string;
  private readonly onRejectedKey?: () => void;

  constructor(opts: ClientOptions) {
    this.baseUrl = validateBaseUrl(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    // Only a bare IP literal may ride in a header.
    this.clientIp = opts.clientIp && /^[0-9a-fA-F:.]{2,45}$/.test(opts.clientIp) ? opts.clientIp : "";
    this.onRejectedKey = opts.onRejectedKey;
  }

  get<T = unknown>(path: string, query?: Record<string, string | number>): Promise<T> {
    const qs = query
      ? "?" + new URLSearchParams(Object.entries(query).map(([k, v]): [string, string] => [k, String(v)])).toString()
      : "";
    return this.request<T>("GET", path + qs);
  }

  getStatus<T = unknown>(): Promise<T> { return this.request<T>("GET", "/v1/status", undefined, true); }

  post<T = unknown>(path: string, body: Record<string, unknown> = {}, idempotencyKey?: string): Promise<T> {
    return this.request<T>("POST", path, body, false, idempotencyKey);
  }

  private async request<T>(method: string, path: string, body?: unknown, publicPath = false, idempotencyKey?: string): Promise<T> {
    const url = `${this.baseUrl}${publicPath ? path : `/v1/me${path}`}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          ...(publicPath ? {} : { Authorization: `Bearer ${this.apiKey}` }),
          Accept: "application/json",
          ...(this.clientIp ? { "X-Forwarded-For": this.clientIp } : {}),
          ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        // Never follow a redirect: fetch would replay the Authorization header to wherever it points.
        redirect: "error",
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new SpareHashApiError(
        `Could not reach the SpareHash API (${cleanText(reason, 120)}). Check SPAREHASH_API_URL and your network connection.`,
        0,
      );
    }
    let data: Record<string, unknown>;
    try {
      data = await readCapped(res);
    } catch {
      // The connection broke (or timed out) after the status line: the outcome is unknown, like a network failure.
      throw new SpareHashApiError("The SpareHash API's answer was cut off. Check your network connection.", 0);
    }
    if (!res.ok) {
      if (!publicPath && res.status === 401) this.onRejectedKey?.();
      throw new SpareHashApiError(explain(res.status, data), res.status, typeof data.code === "string" ? data.code.replace(/[^a-z0-9_]/g, "").slice(0, 64) : "");
    }
    return data as T;
  }
}

function explain(status: number, data: Record<string, unknown>): string {
  const apiMsg = typeof data.error === "string" ? cleanText(data.error) : "";
  switch (status) {
    case 401:
      return "The SpareHash API key is invalid, missing or revoked. Create a new key under Dashboard > Settings > API keys and update your MCP configuration.";
    case 403:
      return "This API key is read-only, so it cannot make changes. Create a full-access key under Dashboard > Settings > API keys to use this tool.";
    case 404:
      return apiMsg ? `Not found: ${apiMsg}. Use list_devices to see valid device ids.` : "Not found.";
    case 429:
      return "Rate limited by the SpareHash API. Wait a moment and try again.";
    default:
      return apiMsg
        ? `SpareHash API error (${status}${typeof data.code === "string" && /^[a-z0-9_]{1,64}$/.test(data.code) ? `, ${data.code}` : ""}): ${apiMsg}`
        : `SpareHash API error (HTTP ${status}).`;
  }
}
