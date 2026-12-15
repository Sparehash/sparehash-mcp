import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { DEVICE_ID_RE, SpareHashApiError, type SpareHashClient } from "./client.js";
import { estimateEarnings, HARDWARE_CLASSES, HARDWARE_IDS, type CoinInfo } from "./estimate.js";

const FULL = " Requires a full-access API key.";

function ok(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SpareHashApiError) return fail(err.message);
    return fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const deviceId = z.string().regex(DEVICE_ID_RE, "not a device id").describe("Device id, as returned by list_devices (e.g. dev-1a2b3c4d5e6f).");

interface Account {
  availableUsd: number;
  payoutCoinId: string;
  payoutSymbol: string;
  payoutNetwork: string;
  payoutAddress: string;
  minPayoutUsd: number;
  networkFeeUsd: number;
}

export function registerTools(server: McpServer, client: SpareHashClient): void {
  server.registerTool("get_auto_withdraw", { title: "Get automatic withdrawal settings", description: "Show automatic withdrawal destination, minimum and network fee.", inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false } }, () => run(async () => ok(await client.get("/auto-withdraw"))));
  server.registerTool("set_auto_withdraw", { title: "Set automatic withdrawal", description: "Enable only after explicitly confirming the current coin and destination, or disable automatic withdrawal." + FULL, inputSchema: {enabled: z.boolean(), coinId: z.string(), address: z.string(), confirm: z.boolean().describe("Must be true when enabling after user confirmation.")}, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } }, ({enabled, coinId, address, confirm}) => run(async () => ok(await client.post("/auto-withdraw", {enabled, coinId, address, confirm}))));
  server.registerTool("get_ledger", { title: "Get earnings ledger", description: "Daily mining, fees, referral credits and payout activity.", inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false } }, () => run(async () => ok(await client.get("/ledger"))));
  server.registerTool("get_referrals", { title: "Get referrals", description: "Referral code, invited and active accounts, and earned credit.", inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false } }, () => run(async () => ok(await client.get("/referrals"))));
  server.registerTool("get_status", { title: "Get service status", description: "Current component status and incident history.", inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false } }, () => run(async () => ok(await client.getStatus())));

  server.registerTool(
    "get_account",
    {
      title: "Get account",
      description:
        "Account summary: available balance (withdrawable), pending balance (still in the 24h hold), total paid out, confirmed payout coin and address (plus `pendingDestination` while a change awaits email confirmation), that coin's minimum payout and network fee, platform fee rate, and device counts.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(async () => ok(await client.get("/account"))),
  );

  server.registerTool(
    "list_devices",
    {
      title: "List devices",
      description:
        "List all devices paired to the account with status (Mining, Idle wait, On battery, Thermal cap, Paused), hashrate, temperature, CPU cap, accepted and rejected shares, recent device earnings, last earning and last-seen time.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(async () => ok(await client.get("/devices"))),
  );

  server.registerTool(
    "get_device",
    {
      title: "Get device",
      description: "Details for one device: status, hardware, OS, hashrate, temperature, power state, CPU cap, shares and earnings.",
      inputSchema: { deviceId },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ deviceId }) => run(async () => ok(await client.get(`/devices/${encodeURIComponent(deviceId)}`))),
  );

  server.registerTool(
    "get_device_activity",
    {
      title: "Get device activity",
      description: "Hourly net earnings for a device in UTC, oldest first.",
      inputSchema: { deviceId, hours: z.number().int().min(1).max(168).optional().describe("Number of hours (1-168; default 24).") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ deviceId, hours }) => run(async () => {
      const activity = await client.get<{ totalNetUsd: number; buckets: { hour: string; netUsd: number }[] }>(`/devices/${encodeURIComponent(deviceId)}/activity`, hours === undefined ? undefined : { hours });
      const busiest = activity.buckets.reduce<(typeof activity.buckets)[number] | undefined>((best, bucket) => !best || bucket.netUsd > best.netUsd ? bucket : best, undefined);
      return ok({ ...activity, summary: `Total earned: $${activity.totalNetUsd.toFixed(6)}. Busiest hour: ${busiest ? `${busiest.hour} ($${busiest.netUsd.toFixed(6)})` : "none"}.` });
    }),
  );

  server.registerTool(
    "pause_device",
    {
      title: "Pause device",
      description:
        "Stop mining on a device until it is resumed. The device disconnects from the pool right away. Safe to repeat." + FULL,
      inputSchema: { deviceId },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ deviceId }) =>
      run(async () => ok(await client.post(`/devices/${encodeURIComponent(deviceId)}/pause`))),
  );

  server.registerTool(
    "resume_device",
    {
      title: "Resume device",
      description:
        "Allow a paused device to mine again. The desktop app still only mines when its own safety rules allow (idle, AC power, temperature). Revoked devices cannot be resumed." +
        FULL,
      inputSchema: { deviceId },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ deviceId }) =>
      run(async () => ok(await client.post(`/devices/${encodeURIComponent(deviceId)}/resume`))),
  );

  server.registerTool(
    "set_device_cpu_cap",
    {
      title: "Set device CPU limit",
      description: "Set the most CPU a device may use while mining: 25, 50 or 75 percent." + FULL,
      inputSchema: { deviceId, cpuCapPct: z.union([z.literal(25), z.literal(50), z.literal(75)]).describe("CPU limit in percent.") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ deviceId, cpuCapPct }) =>
      run(async () => ok(await client.post(`/devices/${encodeURIComponent(deviceId)}/cap`, { cpuCapPct }))),
  );

  server.registerTool(
    "rename_device",
    {
      title: "Rename device",
      description: "Give a device a new name (1-40 characters)." + FULL,
      inputSchema: { deviceId, name: z.string().min(1).max(40).describe("New device name.") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ deviceId, name }) =>
      run(async () => ok(await client.post(`/devices/${encodeURIComponent(deviceId)}/rename`, { name }))),
  );

  server.registerTool(
    "remove_device",
    {
      title: "Remove device",
      description: "Remove a computer from the account: it stops mining, is disconnected and cannot be used again (it would have to be paired anew). Removing twice is harmless." + FULL,
      inputSchema: { deviceId },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ deviceId }) =>
      run(async () => ok(await client.post(`/devices/${encodeURIComponent(deviceId)}/remove`))),
  );

  server.registerTool(
    "create_pair_code",
    {
      title: "Create pairing code",
      description:
        "Create a one-time code (valid 15 minutes) for adding a new computer to this account: the user enters it in the SpareHash desktop app after accepting its consent screen." + FULL,
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    () => run(async () => ok(await client.post("/pair-code"))),
  );

  server.registerTool(
    "set_payout_coin",
    {
      title: "Set payout address (XMR)",
      description:
        "Payouts are in Monero (XMR) only. Ask to change the Monero address new earnings are paid to (`coinId` may be omitted; \"xmr\" is the only accepted value, anything else is refused). The change is NOT applied at once: the account holder gets an email with a confirmation link (24 hours), and until they follow it payouts keep going to the current confirmed destination (an account that had another coin saved has no payout address until a Monero address is confirmed). The answer's `coinId`/`address` are the confirmed destination and `pendingDestination` is the request waiting for confirmation, so tell the user to check their email. The saved address is kept unless `address` is passed, so make sure it is a valid Monero address for the network (4... or 8...)." +
        FULL,
      inputSchema: {
        coinId: z.literal("xmr").optional().describe('Always "xmr" (the only payout coin); may be omitted.'),
        address: z
          .string()
          .min(1)
          .optional()
          .describe("New Monero payout address. Omit to keep the saved address."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ coinId, address }) =>
      run(async () => ok(await client.post("/coin", { coinId: coinId ?? "xmr", ...(address ? { address } : {}) }))),
  );

  server.registerTool("list_notifications", {
    title: "List notifications", description: "List account notification inbox entries.", inputSchema: {}, annotations: {readOnlyHint:true, openWorldHint:false},
  }, () => run(async () => ok(await client.get("/notifications"))));
  server.registerTool("get_notification_preferences", {
    title: "Get notification preferences", description: "Read email and per-device mute settings.", inputSchema: {}, annotations: {readOnlyHint:true, openWorldHint:false},
  }, () => run(async () => ok(await client.get("/notifications/preferences"))));
  server.registerTool("set_notification_preferences", {
    title: "Set notification preferences", description: "Replace notification preferences; only enable delivery with the user's consent." + FULL,
    inputSchema: {events: z.record(z.string(), z.object({email:z.boolean()})), mutedDevices:z.record(z.string(),z.boolean())},
    annotations: {readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  }, ({events, mutedDevices}) => run(async () => ok(await client.post("/notifications/preferences", {events, mutedDevices}))));
  server.registerTool("mark_all_notifications_read", {
    title: "Mark all notifications read", description: "Mark all inbox entries read." + FULL,
    inputSchema: {}, annotations: {readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  }, () => run(async () => ok(await client.post("/notifications/read-all", {}))));
  server.registerTool("mark_notification_read", {
    title: "Mark notification read", description: "Mark an inbox entry read." + FULL,
    inputSchema: {id:z.string().min(1)}, annotations: {readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  }, ({id}) => run(async () => ok(await client.post("/notifications/read", {id}))));

  server.registerTool(
    "list_payouts",
    {
      title: "List payouts",
      description:
        "Payout history, newest first, with amount, coin, address, status, failure reason when available, and transaction hash. Amounts are in XMR (`amountAtomic` in piconero, `coinAmount` as text) with the transaction hash once sent; `dryRun` is true only on a simulated backend.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(20).describe("Maximum number of payouts to return."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ limit }) =>
      run(async () => {
        const res = await client.get<{ payouts: { requestedAt?: string }[]; dryRun?: boolean }>("/payouts");
        const sorted = [...res.payouts].sort((a, b) => (b.requestedAt ?? "").localeCompare(a.requestedAt ?? ""));
        return ok({ total: sorted.length, payouts: sorted.slice(0, limit), dryRun: res.dryRun ?? true });
      }),
  );

  server.registerTool(
    "request_payout",
    {
      title: "Request payout",
      description:
        "MOVES FUNDS: withdraws USD value from the available balance and reserves the amount immediately. Cannot be undone from here. Treat it as real money even when the backend reports `dryRun`. With method \"xmr\" (default) the payout is made in Monero (XMR) to the saved payout address after the amount is converted at the reference price, minus the network fee. With method \"cash\" 90% of the amount (rounded down to whole cents) is paid in dollars by email (PayPal, Venmo, bank or gift card), minimum 5 USD; the server sets the price and the amount. Always show the user the amount, address and get their explicit approval first. Requires `confirm: true`; without it nothing is submitted and a preview is returned. The amount must be at least the coin's minimum payout and no more than the available balance." +
        FULL,
      inputSchema: {
        amountUsd: z.number().positive().describe("Amount to withdraw, in USD value (e.g. 5.25)."),
        method: z
          .enum(["xmr", "cash"])
          .default("xmr")
          .describe('"xmr" (default): Monero to the saved address, minimum $2. "cash": 90% of the amount, rounded down to whole cents, in dollars to the account\'s verified email (the recipient picks PayPal, Venmo, bank transfer or a gift card on arrival), minimum $5.'),
        confirm: z
          .boolean()
          .describe("Must be true to submit. Set it only after the user has explicitly approved this exact payout."),
        idempotencyKey: z
          .string()
          .regex(/^[A-Za-z0-9_-]{8,64}$/)
          .optional()
          .describe("Reuse the key returned by an earlier attempt to retry it without ever paying twice. Omit for a new payout."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ amountUsd, method, confirm, idempotencyKey }) =>
      run(async () => {
        if (Math.abs(Math.round(amountUsd * 1e6) - amountUsd * 1e6) > 1e-3) {
          return fail("Amount has more than 6 decimal places. Nothing was submitted.");
        }
        const acct = await client.get<Account>("/account");
        if (method === "cash") {
          const estimate = Math.floor(amountUsd * 90) / 100;
          const cashPreview = `${amountUsd} USD of balance as cash (about ${estimate.toFixed(2)} USD, 90%, paid by email to the account address: PayPal, Venmo, bank or gift card)`;
          if (confirm !== true) {
            return fail(`NOT SUBMITTED. This would cash out ${cashPreview} (available balance ${acct.availableUsd} USD, minimum 5 USD). Ask the user to confirm, then call request_payout again with confirm: true.`);
          }
          if (amountUsd < 5) return fail("Amount is below the cash minimum of 5 USD. Nothing was submitted.");
          if (amountUsd > acct.availableUsd) {
            return fail(`Amount exceeds the available balance of ${acct.availableUsd} USD (pending earnings are not withdrawable yet). Nothing was submitted.`);
          }
          const cashKey = idempotencyKey ?? randomUUID();
          const res = await client.post<Record<string, unknown>>("/payouts", { amountUsd, method: "cash" }, cashKey);
          return ok({ submitted: true, summary: cashPreview, idempotencyKey: cashKey, ...res });
        }
        const preview = `${amountUsd} USD to ${acct.payoutAddress || "(no address set)"} as ${acct.payoutSymbol} on ${acct.payoutNetwork}`;
        if (confirm !== true) {
          return fail(
            `NOT SUBMITTED. This would withdraw ${preview} (available balance ${acct.availableUsd} USD, minimum ${acct.minPayoutUsd} USD, network fee about ${acct.networkFeeUsd} USD). ` +
              "Ask the user to confirm, then call request_payout again with confirm: true.",
          );
        }
        if (amountUsd < acct.minPayoutUsd) {
          return fail(`Amount is below the ${acct.payoutSymbol} (${acct.payoutNetwork}) minimum payout of ${acct.minPayoutUsd} USD. Nothing was submitted.`);
        }
        if (amountUsd > acct.availableUsd) {
          return fail(`Amount exceeds the available balance of ${acct.availableUsd} USD (pending earnings are not withdrawable yet). Nothing was submitted.`);
        }
        // A key per attempt: if the network drops after the backend accepted the payout, calling again with
        // the returned key replays that payout instead of creating a second one.
        const key = idempotencyKey ?? randomUUID();
        const res = await client.post<Record<string, unknown>>("/payouts", { amountUsd }, key);
        return ok({ submitted: true, summary: preview, idempotencyKey: key, ...res });
      }),
  );

  server.registerTool(
    "get_earnings",
    {
      title: "Get earnings",
      description:
        "Daily net earnings (after the platform fee) in USD for the last N days, oldest first, plus the total. Days use UTC.",
      inputSchema: {
        days: z.number().int().min(1).max(90).default(30).describe("Number of days to include (1-90)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ days }) => run(async () => ok(await client.get("/earnings", { days }))),
  );

  server.registerTool(
    "estimate_earnings",
    {
      title: "Estimate earnings",
      description:
        "Rough earnings forecast for a hardware class running a number of hours per day, optionally converted to a payout coin. Gross minus platform fee; excludes electricity; not a guarantee.",
      inputSchema: {
        hardware: z
          .enum(HARDWARE_IDS)
          .describe(
            "Hardware class: " +
              HARDWARE_IDS.map((id) => `${id} = ${HARDWARE_CLASSES[id].label}`).join("; ") +
              ".",
          ),
        hoursPerDay: z.number().min(0).max(24).describe("Hours per day the device mines (0-24)."),
        coinId: z
          .string()
          .optional()
          .describe("Set to \"xmr\" to convert the estimate into Monero at the reference price. Omit for USD only."),
        referral: z.boolean().optional().describe("Use the lower referral fee rate."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ hardware, hoursPerDay, coinId, referral }) =>
      run(async () => {
        let coin: CoinInfo | undefined;
        if (coinId) {
          const { coins } = await client.get<{ coins: CoinInfo[] }>("/coins");
          coin = coins.find((c) => c.id === coinId);
          if (!coin) {
            return fail(`Unknown coin "${coinId}". Valid ids: ${coins.map((c) => c.id).join(", ")}.`);
          }
        }
        return ok(estimateEarnings({ hardware, hoursPerDay, coin, referral }));
      }),
  );

  server.registerTool(
    "list_supported_coins",
    {
      title: "List supported coins",
      description:
        "Coins you can be paid in: Monero (XMR) only, with its reference USD price, the wallet's estimated network fee and the minimum payout (USD).",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(async () => ok(await client.get("/coins"))),
  );
}
