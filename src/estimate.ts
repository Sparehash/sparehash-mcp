/**
 * Earnings estimates by hardware class. Gross figures are the per-24h reference values
 * used on the public pricing page (see RESEARCH.md section 3.2). They are rough, depend on
 * network difficulty and prices, and exclude electricity.
 */

export const HARDWARE_CLASSES = {
  laptop: { label: "Modern laptop (8-core CPU, 50% cap, AC only)", grossPer24hUsd: 0.07 },
  "desktop-cpu": { label: "Desktop CPU (Ryzen 7 / Core i7)", grossPer24hUsd: 0.18 },
  "gaming-gpu": { label: "Gaming PC (desktop CPU + RTX 3060/4060)", grossPer24hUsd: 0.52 },
  workstation: { label: "Workstation (desktop CPU + RTX 4090)", grossPer24hUsd: 1.32 },
} as const;

export type HardwareClass = keyof typeof HARDWARE_CLASSES;
export const HARDWARE_IDS = Object.keys(HARDWARE_CLASSES) as [HardwareClass, ...HardwareClass[]];

export const PLATFORM_FEE_PCT = 2.0;
export const REFERRAL_FEE_PCT = 1.75;

export interface CoinInfo {
  id: string;
  symbol: string;
  network: string;
  usdPrice: number;
  networkFeeUsd: number;
  minPayoutUsd: number;
}

const round = (n: number, dp: number) => Number(n.toFixed(dp));

export function estimateEarnings(opts: {
  hardware: HardwareClass;
  hoursPerDay: number;
  coin?: CoinInfo;
  referral?: boolean;
}) {
  const hw = HARDWARE_CLASSES[opts.hardware];
  const feePct = opts.referral ? REFERRAL_FEE_PCT : PLATFORM_FEE_PCT;
  const grossPerDay = (hw.grossPer24hUsd * opts.hoursPerDay) / 24;
  const netPerDay = grossPerDay * (1 - feePct / 100);
  const period = (days: number) => {
    const net = netPerDay * days;
    return {
      grossUsd: round(grossPerDay * days, 4),
      feeUsd: round(grossPerDay * days * (feePct / 100), 4),
      netUsd: round(net, 4),
      ...(opts.coin
        ? { coinAmount: round(net / opts.coin.usdPrice, 8), coinSymbol: opts.coin.symbol }
        : {}),
    };
  };
  const result: Record<string, unknown> = {
    hardware: opts.hardware,
    hardwareLabel: hw.label,
    hoursPerDay: opts.hoursPerDay,
    feePct,
    perDay: period(1),
    per30Days: period(30),
    notes: [
      "Rough estimate: gross mining proceeds minus the platform fee. Actual earnings vary with network difficulty, coin prices and how often the device is idle.",
      "Electricity cost is not included. At typical residential rates it can exceed earnings.",
    ],
  };
  if (opts.coin) {
    const days = opts.coin.minPayoutUsd / Math.max(netPerDay, 1e-9);
    result.coin = { ...opts.coin };
    result.daysToMinimumPayout = netPerDay > 0 ? Math.ceil(days) : null;
  }
  return result;
}
