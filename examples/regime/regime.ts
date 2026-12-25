/**
 * Regime map primitives: classify an asset's last-window move into one of four
 * open-interest/price quadrants. Pure functions, no I/O — the collector feeds
 * them, tests pin the definitions.
 */

export const REGIME_WINDOWS = ["15m", "1h", "4h"] as const;
export type RegimeWindow = (typeof REGIME_WINDOWS)[number];

export const REGIME_WINDOW_MS: Record<RegimeWindow, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
};

/** History endpoints publish 5-minute buckets; both Δprice and ΔOI are paired to one. */
export const REGIME_BUCKET_MS = 5 * 60_000;

export const REGIME_TYPES = [
  "new_longs",
  "short_squeeze",
  "new_shorts",
  "long_flush",
] as const;
export type RegimeType = (typeof REGIME_TYPES)[number];

export const REGIME_VENUES = ["binance", "bybit", "okx", "hyperliquid"] as const;
export type RegimeVenue = (typeof REGIME_VENUES)[number];

export interface RegimeVenueInput {
  venue: RegimeVenue;
  /** Open interest in USD now; null when the venue has no fresh snapshot. */
  oiNowUsd: number | null;
  /** Open interest in USD at the comparison bucket; null when no history. */
  oiThenUsd: number | null;
  /** Annualized funding percent now; null when unknown. */
  fundingAprPercent: number | null;
}

export interface RegimePoint {
  asset: string;
  symbol: string;
  priceUsd: number;
  priceChangePercent: number;
  oiUsd: number;
  oiChangeUsd: number;
  oiChangePercent: number;
  fundingAprPercent: number | null;
  volume24hUsd: number;
  regime: RegimeType;
  venues: RegimeVenue[];
  venueCount: number;
}

export interface RegimeSnapshot {
  window: RegimeWindow;
  generatedAt: number;
  /** Timestamp of the 5-minute bucket used as the "then" point. */
  thenTs: number;
  universeSize: number;
  /** Number of assets whose aggregate for this window includes each venue. */
  coverage: Record<RegimeVenue, number>;
  counts: Record<RegimeType, number>;
  points: RegimePoint[];
}

export function isRegimeWindow(value: unknown): value is RegimeWindow {
  return (
    typeof value === "string" && (REGIME_WINDOWS as readonly string[]).includes(value)
  );
}

export function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Start of the 5-minute bucket containing `ts`. */
export function bucketStart(ts: number, bucketMs = REGIME_BUCKET_MS): number {
  return Math.floor(ts / bucketMs) * bucketMs;
}

/** Nearest 5-minute bucket to `now - windowMs` (the comparison point for a window). */
export function targetBucket(
  nowMs: number,
  windowMs: number,
  bucketMs = REGIME_BUCKET_MS,
): number {
  return Math.round((nowMs - windowMs) / bucketMs) * bucketMs;
}

/** Percent change from `then` to `now`; null for non-positive or non-finite inputs. */
export function percentChange(now: number, then: number): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(then) || then <= 0) return null;
  return round((now / then - 1) * 100, 4);
}

/**
 * Annualize a funding rate paid once every `intervalHours`:
 * rate × (24 / intervalHours) × 365 × 100. Missing interval assumes 8h, the
 * standard CEX schedule. Rate is a fraction (0.0001 = 0.01% per interval).
 */
export function annualizeFundingPercent(
  ratePerInterval: number | null | undefined,
  intervalHours: number | null | undefined,
): number | null {
  if (ratePerInterval === null || ratePerInterval === undefined) return null;
  if (!Number.isFinite(ratePerInterval)) return null;
  const hours =
    intervalHours !== null &&
    intervalHours !== undefined &&
    Number.isFinite(intervalHours) &&
    intervalHours > 0
      ? intervalHours
      : 8;
  return round(ratePerInterval * (24 / hours) * 365 * 100, 3);
}

/**
 * Four-quadrant classification (X = price change, Y = open-interest change):
 *   price ↑ OI ↑ → new_longs      (fresh long exposure)
 *   price ↑ OI ↓ → short_squeeze  (shorts closing, no new longs)
 *   price ↓ OI ↑ → new_shorts     (fresh short exposure)
 *   price ↓ OI ↓ → long_flush     (longs closing / liquidated)
 */
export function classifyRegime(
  priceChangePercent: number,
  oiChangePercent: number,
): RegimeType {
  if (priceChangePercent >= 0) {
    return oiChangePercent >= 0 ? "new_longs" : "short_squeeze";
  }
  return oiChangePercent >= 0 ? "new_shorts" : "long_flush";
}

function weightedFunding(
  venues: Array<{ oiNowUsd: number; fundingAprPercent: number | null }>,
): number | null {
  let sum = 0;
  let weight = 0;
  for (const venue of venues) {
    const funding = venue.fundingAprPercent;
    if (funding === null || !Number.isFinite(funding)) continue;
    sum += funding * venue.oiNowUsd;
    weight += venue.oiNowUsd;
  }
  return weight > 0 ? round(sum / weight, 3) : null;
}

/**
 * Combine one asset's venue contributions into a regime point.
 * A venue is used only when both its "now" and "then" OI are known, so the
 * aggregate compares the same set of exchanges at both ends of the window.
 */
export function buildRegimePoint(input: {
  asset: string;
  symbol: string;
  priceNowUsd: number | null;
  priceThenUsd: number | null;
  volume24hUsd: number;
  venues: RegimeVenueInput[];
}): RegimePoint | null {
  const { asset, symbol, priceNowUsd, priceThenUsd, venues } = input;
  if (priceNowUsd === null || priceThenUsd === null) return null;

  const priceChangePercent = percentChange(priceNowUsd, priceThenUsd);
  if (priceChangePercent === null) return null;

  const usable = venues.filter(
    (venue): venue is RegimeVenueInput & { oiNowUsd: number; oiThenUsd: number } =>
      venue.oiNowUsd !== null &&
      venue.oiThenUsd !== null &&
      Number.isFinite(venue.oiNowUsd) &&
      Number.isFinite(venue.oiThenUsd) &&
      venue.oiNowUsd > 0 &&
      venue.oiThenUsd > 0,
  );
  if (usable.length === 0) return null;

  let oiNow = 0;
  let oiThen = 0;
  for (const venue of usable) {
    oiNow += venue.oiNowUsd;
    oiThen += venue.oiThenUsd;
  }
  const oiChangePercent = percentChange(oiNow, oiThen);
  if (oiChangePercent === null) return null;

  const fundingAprPercent = weightedFunding(
    usable.map((venue) => ({
      oiNowUsd: venue.oiNowUsd,
      fundingAprPercent: venue.fundingAprPercent,
    })),
  );

  return {
    asset,
    symbol,
    priceUsd: round(priceNowUsd, 6),
    priceChangePercent,
    oiUsd: round(oiNow, 2),
    oiChangeUsd: round(oiNow - oiThen, 2),
    oiChangePercent,
    fundingAprPercent,
    volume24hUsd: round(Math.max(0, input.volume24hUsd), 2),
    regime: classifyRegime(priceChangePercent, oiChangePercent),
    venues: usable.map((venue) => venue.venue),
    venueCount: usable.length,
  };
}

export function summarizeRegimes(
  points: RegimePoint[],
): Record<RegimeType, number> {
  const counts: Record<RegimeType, number> = {
    new_longs: 0,
    short_squeeze: 0,
    new_shorts: 0,
    long_flush: 0,
  };
  for (const point of points) counts[point.regime] += 1;
  return counts;
}

/**
 * Value of the sample closest to `targetTs`, or null when the closest sample
 * is further away than `toleranceMs`. Used for venues whose history is our own
 * poll buffer (Hyperliquid) rather than a bucketed REST series.
 */
export function nearestSampleValue(
  samples: ReadonlyArray<{ ts: number; value: number }>,
  targetTs: number,
  toleranceMs: number,
): number | null {
  let best: { ts: number; value: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const sample of samples) {
    const distance = Math.abs(sample.ts - targetTs);
    if (distance < bestDistance) {
      best = sample;
      bestDistance = distance;
    }
  }
  return best !== null && bestDistance <= toleranceMs ? best.value : null;
}
