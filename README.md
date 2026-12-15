# @sparehash/mcp

```sh
npx -y @sparehash/mcp
```

An [MCP](https://modelcontextprotocol.io) server for the SpareHash mining network. It lets an AI assistant (Claude Desktop, Claude Code, Cursor, any MCP client) check a user's earnings, look at their devices, and, with a full-access key, pause devices, change the payout coin and request payouts.

It talks to the SpareHash API (`https://sparehash.com/api/pool/v1/me/*`) with your API key and holds no state of its own.

## Tools

| Tool | Key | What it does |
|---|---|---|
| `get_account` | read | Available / pending balance, payout coin + address, minimum payout, network fee, fee rate, device counts |
| `list_devices` | read | All paired devices with status, hashrate, temperature, CPU cap, 24h earnings |
| `get_device` | read | One device by id |
| `get_device_activity` | read | Hourly UTC earnings and busiest hour for a device (1–168 hours, default 24) |
| `get_earnings` | read | Daily net earnings (UTC), `days` 1-90, default 30 |
| `list_payouts` | read | Payout history, newest first, `limit` 1-100 |
| `list_notifications`, `get_notification_preferences` | read | Inbox and notification preferences |
| `mark_notification_read`, `set_notification_preferences` | **full** | Mark an inbox item read or update delivery preferences |
| `list_supported_coins` | read | Coin ids, networks, reference prices, fees, minimums |
| `estimate_earnings` | read | Forecast for `hardware` (`laptop`, `desktop-cpu`, `gaming-gpu`, `workstation`) x `hoursPerDay` x optional `coinId`; gross minus fee, no electricity |
| `pause_device` | **full** | Stop a device mining (idempotent; drops its pool connection) |
| `resume_device` | **full** | Allow a paused device to mine (revoked devices cannot be resumed) |
| `set_device_cpu_cap` | **full** | Set a device's CPU limit to 25, 50 or 75 percent |
| `rename_device` | **full** | Rename a device (1-40 characters) |
| `remove_device` | **full** | Remove a computer from the account (it is revoked and disconnected; idempotent) |
| `create_pair_code` | **full** | One-time code (15 minutes) for adding a new computer to the account |
| `set_payout_coin` | **full** | Ask to change payout `coinId` and optional `address`. The change is **pending** until the account holder follows the link emailed to them; `get_account` shows `pendingDestination` meanwhile |
| `request_payout` | **full** | **Moves funds.** `amountUsd` + `confirm: true` |

All tools have JSON-schema inputs and return JSON text plus `structuredContent`. Failures come back as tool errors (`isError: true`) with an actionable message (revoked key, read-only key, unknown device, unreachable API, ...).

### Payout safety

`request_payout` is the only tool that moves money, so:

- its description says so, and its annotations mark it destructive / not idempotent;
- `confirm` is a required argument. Without `confirm: true` nothing is sent; the tool returns a `NOT SUBMITTED` preview (amount, coin, network, address, balance, minimum) for the assistant to show the user;
- it sends only the amount. The destination is always the address saved on the account, so a prompt-injected assistant can't redirect a payout in this call (changing the saved address requires `set_payout_coin`, also a full-key tool, and takes effect only after the account holder confirms it from an emailed link, so an injected assistant cannot redirect funds even that way);
- the amount is checked against the minimum and the available balance before the backend is called;
- payouts are in Monero (XMR) only; the API reports `dryRun: true` on a server running the simulated payout rail (local development only).

## Authentication

Use a **user API key** (`shk_...`), created in the dashboard under **Settings → API keys**. Accounts are real: keys belong to the signed-in account that created them and can only ever see that account's data. Keys are scoped to the user that created them, are either `read` or `full`, are stored hashed server-side (SHA-256; the secret is shown once), and can be revoked at any time.

- **stdio**: the key comes from `SPAREHASH_API_KEY`.
- **HTTP**: every request must send `Authorization: Bearer shk_...`. The server is stateless: each request gets its own MCP server instance bound to that caller's key, so one HTTP server can serve many users and never stores keys.

A read-only key that calls a full-key tool gets `403` from the backend, translated into a clear tool error.

## Quick start (stdio)

Requires Node 20+. Create a key in **Dashboard → Settings → API keys**, then add the server to your MCP client.

Claude Desktop (`claude_desktop_config.json`), Cursor (`~/.cursor/mcp.json`) and most other clients:

```json
{
  "mcpServers": {
    "sparehash": {
      "command": "npx",
      "args": ["-y", "@sparehash/mcp"],
      "env": { "SPAREHASH_API_KEY": "shk_..." }
    }
  }
}
```

Claude Code:

```sh
claude mcp add sparehash --env SPAREHASH_API_KEY=shk_... -- npx -y @sparehash/mcp
```

### Hosted endpoint

No install needed: the hosted server at `https://mcp.sparehash.com` takes your key as a bearer token.

```json
{
  "mcpServers": {
    "sparehash": {
      "url": "https://mcp.sparehash.com",
      "headers": { "Authorization": "Bearer shk_..." }
    }
  }
}
```

```sh
claude mcp add --transport http sparehash https://mcp.sparehash.com --header "Authorization: Bearer shk_..."
```

### Run it yourself over HTTP

```sh
npx -y @sparehash/mcp --http --port 3333
```

| Variable | Default | |
|---|---|---|
| `SPAREHASH_API_KEY` | none | stdio only |
| `SPAREHASH_API_URL` | `https://sparehash.com/api/pool` | API base URL |

HTTP flags: `--http`, `--port` (3333), `--host` (127.0.0.1). When bound to loopback, requests with a non-local `Host` header are rejected (DNS-rebinding protection). If you bind a public interface, put it behind TLS.

## Hardening notes

* `SPAREHASH_API_URL` must be `https://` (plain `http://` only for localhost); redirects are never followed.
* `request_payout` sends an `Idempotency-Key` and returns it; pass it back as `idempotencyKey` to retry an attempt without paying twice.
* Device ids are validated (`[A-Za-z0-9_-]`, up to 64 characters) before they reach a URL.
* HTTP mode limits each key to 120 requests a minute and the server to 64 in-flight requests; bind it to loopback or put it behind TLS.
* HTTP mode also allows 20 rejected API keys a minute per client address (IPv6 callers share a /64) and keeps at most 50,000 budget entries (least recently used dropped first).

`mark_notification_read` and `mark_all_notifications_read` mark inbox entries read using a full-access API key.

## Links

* Docs: <https://sparehash.com/docs/mcp>
* TypeScript SDK: [`@sparehash/sdk`](https://www.npmjs.com/package/@sparehash/sdk) · Python SDK: [`sparehash`](https://pypi.org/project/sparehash/)
* Issues: <https://github.com/Sparehash/sparehash-mcp/issues> or support@sparehash.com

MIT licensed.
