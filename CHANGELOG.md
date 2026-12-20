# Changelog

All notable changes to this package. Releases: <https://github.com/Sparehash/sparehash-mcp/releases>.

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
