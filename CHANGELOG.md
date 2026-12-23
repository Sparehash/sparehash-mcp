# Changelog

All notable changes to this package. Releases: <https://github.com/Sparehash/sparehash-mcp/releases>.

## 0.1.8 - 2026-12-22

`request_payout` returns the idempotency key when the outcome is unknown, so a retry cannot pay twice. HTTP mode: a malformed request target is answered with 400 instead of ending the process, and a request body that stalls for 10 seconds is dropped.

## 0.1.7 - 2026-12-21

Self-hosting: `SPAREHASH_INTERNAL_HTTP_HOSTS` (comma-separated, single-label names such as `web`) lists private service names the MCP server may reach over plain `http://`, for deployments where the API is only reachable on a container network. Public host names and IP addresses can never be listed; without the variable the `https://`-only rule is unchanged. `MCP_LANDING_URL` (for example `http://web:3000`) makes the HTTP mode relay browser visits and the landing-page assets to the website itself, with the visitor's Host header kept, for platforms that can map only one service to a domain; unset, behaviour is unchanged.

## 0.1.6 - 2026-12-20

Republish of 0.1.5, which was published without its build output (deprecated). The self-hosted HTTP mode (`--http`) now defaults to port 8787 instead of 3333.

All miners pay a 2.5% fee; referrals do not change the miner fee. The referrer receives 0.25% from the platform fee.

## 0.1.4 - 2026-12-16

Payouts are Monero only: `request_payout` no longer takes a `method` argument and the cash option is removed.

## 0.1.3 - 2026-12-15

Package metadata: changelog link, keywords and registry links in the README.

## 0.1.2 - 2026-12-15

The server reports the installed package version.

## 0.1.1 - 2026-12-15

README rewrite with logo and badges.

## 0.1.0 - 2026-12-15

First public release: stdio and HTTP MCP server for earnings, devices and payouts.
