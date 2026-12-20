<p align="center">
  <a href="https://sparehash.com"><img src="https://raw.githubusercontent.com/Sparehash/sparehash-mcp/main/.github/logo.png" alt="SpareHash" width="280"></a>
</p>

<p align="center"><strong>SpareHash for your AI assistant: earnings, devices and payouts over MCP.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@sparehash/mcp"><img src="https://img.shields.io/npm/v/@sparehash/mcp.svg" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT"></a>
</p>

An [MCP](https://modelcontextprotocol.io) server that lets Claude, Cursor and other MCP clients check your SpareHash earnings and manage your computers.

## Install

Published on [npm](https://www.npmjs.com/package/@sparehash/mcp).

```sh
npx -y @sparehash/mcp
```

Requires Node 20+. Create an API key in **Dashboard → Settings → API keys**. A `read` key lets the assistant look; a `full` key also lets it change things.

## Setup

**Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`~/.cursor/mcp.json`):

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

**Claude Code**:

```sh
claude mcp add sparehash --env SPAREHASH_API_KEY=shk_... -- npx -y @sparehash/mcp
```

Prefer not to install anything? Use the hosted server at `https://mcp.sparehash.com` with your key as a bearer token:

```sh
claude mcp add --transport http sparehash https://mcp.sparehash.com --header "Authorization: Bearer shk_..."
```

Self-hosting the HTTP transport: `npx -y @sparehash/mcp --http` listens on `127.0.0.1:8787` (`--port` and `--host` change it); put a TLS reverse proxy in front of it.

## Tools

| Tool | Key | What it does |
|---|---|---|
| `get_account` | read | Balance, payout coin and address, minimum payout, device counts |
| `list_devices` | read | Your computers with status, hashrate and 24h earnings |
| `get_device` | read | One device by id |
| `get_device_activity` | read | Hourly earnings for a device |
| `get_earnings` | read | Daily earnings, up to 90 days |
| `get_ledger` | read | Account ledger |
| `get_referrals` | read | Referral summary |
| `get_status` | read | Service status |
| `list_payouts` | read | Payout history |
| `list_supported_coins` | read | Supported coins, fees and minimums |
| `estimate_earnings` | read | Forecast for a hardware class and hours per day |
| `list_notifications` | read | Inbox |
| `get_notification_preferences` | read | Notification settings |
| `get_auto_withdraw` | read | Auto-withdraw settings |
| `pause_device / resume_device` | full | Stop or allow mining on a device |
| `set_device_cpu_cap` | full | Set a device's CPU limit (25, 50 or 75 percent) |
| `rename_device / remove_device` | full | Rename or remove a computer |
| `create_pair_code` | full | One-time code for adding a computer |
| `set_payout_coin` | full | Request a change of payout destination (confirmed by email) |
| `set_auto_withdraw` | full | Configure auto-withdraw |
| `set_notification_preferences` | full | Update notification settings |
| `mark_notification_read / mark_all_notifications_read` | full | Mark inbox items read |
| `request_payout` | full | Request a payout (`amountUsd` and `confirm: true`; moves funds) |

`request_payout` only runs with `confirm: true`; otherwise it returns a preview for you to approve. Payouts go to the address saved on your account.

## Links

- npm: <https://www.npmjs.com/package/@sparehash/mcp>
- Releases: <https://github.com/Sparehash/sparehash-mcp/releases> · Changelog: [CHANGELOG.md](https://github.com/Sparehash/sparehash-mcp/blob/main/CHANGELOG.md)
- Docs: <https://sparehash.com/docs/mcp>
- Website: <https://sparehash.com>
- TypeScript SDK: [`@sparehash/sdk`](https://www.npmjs.com/package/@sparehash/sdk)
- Python SDK: [`sparehash`](https://pypi.org/project/sparehash/)
- Headless miner: [`@sparehash/cli`](https://www.npmjs.com/package/@sparehash/cli) · [`sparehash-cli`](https://pypi.org/project/sparehash-cli/) · [repo](https://github.com/Sparehash/sparehash-cli)
- Issues: <https://github.com/Sparehash/sparehash-mcp/issues>
- Support: support@sparehash.com

## License

MIT © 2026 Kewlify LLC
