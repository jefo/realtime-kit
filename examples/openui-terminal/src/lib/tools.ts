import type {
  FundingMatrixRow,
  FundingRow,
  LiquidationEvent,
  LiquidationPoint,
  LiquidationSymbol,
  RegimePoint,
} from "./contracts";

/**
 * Query tools for the generated dashboards. They run in the browser and call
 * the demo server's `/api/*` routes (proxied to the Realtime Kit live server),
 * which in turn read public exchange data. The model only chooses which tool
 * to call and with what arguments; it never supplies the numbers.
 */

type RawFunding = {
  updatedAt?: number;
  rows?: Array<{
    symbol: string;
    base: string;
    lastFundingRate: number;
    annualized: number;
    nextFundingTime: number;
    lastPrice: number;
    priceChangePercent: number;
    quoteVolume: number;
  }>;
};

type RawFundingMatrix = {
  updatedAt?: number;
  matrix?: Record<string, Record<string, number | null | undefined>>;
};

type RawLiquidationPayload = {
  source?: string;
  updatedAt?: number;
  series?: LiquidationPoint[];
  recent?: LiquidationEvent[];
  windows?: Record<
    string,
    {
      totalUsd: number;
      longUsd: number;
      shortUsd: number;
      count: number;
      topSymbols: LiquidationSymbol[];
    }
  >;
};

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const finiteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function clampLimit(value: unknown, fallback = 8): number {
  const parsed = typeof value === "number" ? Math.floor(value) : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(25, Math.max(1, parsed));
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" } });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`${path} returned ${response.status}${body ? `: ${body.slice(0, 140)}` : ""}`);
  }
  return (await response.json()) as T;
}

export async function getFunding(args: Record<string, unknown> = {}): Promise<{
  updatedAt: number;
  rows: FundingRow[];
}> {
  const sort = typeof args.sort === "string" ? args.sort : "volume_desc";
  const limit = clampLimit(args.limit, 8);
  const data = await getJson<RawFunding>("/api/funding");

  const rows: FundingRow[] = (data.rows ?? []).map((row) => ({
    symbol: row.symbol,
    base: row.base,
    priceUsd: row.lastPrice,
    change24hPercent: row.priceChangePercent,
    fundingPercent: round(row.lastFundingRate * 100, 6),
    annualizedPercent: round(row.annualized, 4),
    nextFundingAt: row.nextFundingTime,
    volume24hUsd: row.quoteVolume,
  }));

  if (sort === "funding_desc") rows.sort((a, b) => b.fundingPercent - a.fundingPercent);
  else if (sort === "funding_asc") rows.sort((a, b) => a.fundingPercent - b.fundingPercent);
  else rows.sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  return { updatedAt: data.updatedAt ?? Date.now(), rows: rows.slice(0, limit) };
}

export async function getFundingMatrix(args: Record<string, unknown> = {}): Promise<{
  updatedAt: number;
  rows: FundingMatrixRow[];
}> {
  const sort = typeof args.sort === "string" ? args.sort : "spread_desc";
  const limit = clampLimit(args.limit, 8);
  const data = await getJson<RawFundingMatrix>("/api/funding-matrix");

  const rows: FundingMatrixRow[] = Object.entries(data.matrix ?? {}).map(([asset, byExchange]) => {
    const binance = finiteNumber(byExchange?.Binance);
    const okx = finiteNumber(byExchange?.OKX);
    const bybit = finiteNumber(byExchange?.Bybit);
    const values = [binance, okx, bybit].filter((value): value is number => value !== null);
    const spreadPercent =
      values.length > 1 ? round(Math.max(...values) - Math.min(...values), 4) : null;
    return { asset, binance, okx, bybit, spreadPercent };
  });

  if (sort === "binance_desc") {
    rows.sort((a, b) => (b.binance ?? -Infinity) - (a.binance ?? -Infinity));
  } else if (sort === "asset_asc") {
    rows.sort((a, b) => a.asset.localeCompare(b.asset));
  } else {
    rows.sort((a, b) => (b.spreadPercent ?? -Infinity) - (a.spreadPercent ?? -Infinity));
  }

  return { updatedAt: data.updatedAt ?? Date.now(), rows: rows.slice(0, limit) };
}

export async function getLiquidations(args: Record<string, unknown> = {}): Promise<{
  window: string;
  source: string;
  updatedAt: number;
  totalUsd: number;
  longUsd: number;
  shortUsd: number;
  count: number;
  series: LiquidationPoint[];
  topSymbols: LiquidationSymbol[];
  recent: LiquidationEvent[];
}> {
  const requested = typeof args.window === "string" ? args.window : "h24";
  const window = ["h1", "h4", "h12", "h24"].includes(requested) ? requested : "h24";
  const limit = clampLimit(args.limit, 10);
  const data = await getJson<RawLiquidationPayload>("/api/liquidations");
  const summary = data.windows?.[window] ?? data.windows?.h24;

  const recent = (data.recent ?? []).slice(0, limit).map((row) => ({
    time: row.time,
    exchange: row.exchange,
    symbol: row.symbol,
    side: row.side,
    price: row.price,
    sizeUsd: row.sizeUsd,
  }));

  return {
    window,
    source: data.source ?? "",
    updatedAt: data.updatedAt ?? Date.now(),
    totalUsd: summary?.totalUsd ?? 0,
    longUsd: summary?.longUsd ?? 0,
    shortUsd: summary?.shortUsd ?? 0,
    count: summary?.count ?? 0,
    series: data.series ?? [],
    topSymbols: summary?.topSymbols ?? [],
    recent,
  };
}

type RawRegimePayload = {
  window?: string;
  generatedAt?: number;
  thenTs?: number;
  counts?: {
    new_longs?: number;
    short_squeeze?: number;
    new_shorts?: number;
    long_flush?: number;
  };
  coverage?: {
    binance?: number;
    bybit?: number;
    okx?: number;
    hyperliquid?: number;
  };
  points?: Array<Omit<RegimePoint, "venueCount"> & { venueCount?: number; venues?: string[] }>;
};

const REGIME_WINDOWS = ["15m", "1h", "4h"];

export async function getRegimeMap(args: Record<string, unknown> = {}): Promise<{
  window: string;
  generatedAt: number;
  thenTs: number;
  counts: { new_longs: number; short_squeeze: number; new_shorts: number; long_flush: number };
  coverage: { binance: number; bybit: number; okx: number; hyperliquid: number };
  points: RegimePoint[];
}> {
  const requested = typeof args.window === "string" ? args.window : "1h";
  const window = REGIME_WINDOWS.includes(requested) ? requested : "1h";
  const assets = Array.isArray(args.assets)
    ? [
        ...new Set(
          args.assets
            .filter((asset): asset is string => typeof asset === "string")
            .map((asset) => asset.trim().toUpperCase())
            .filter((asset) => /^[A-Z0-9]{1,15}$/.test(asset)),
        ),
      ].slice(0, 10)
    : [];
  const query = `window=${encodeURIComponent(window)}${assets.length > 0 ? `&assets=${encodeURIComponent(assets.join(","))}` : ""}`;
  const data = await getJson<RawRegimePayload>(`/api/regime-map?${query}`);

  const points: RegimePoint[] = (data.points ?? []).map((point) => ({
    asset: point.asset,
    symbol: point.symbol,
    priceUsd: point.priceUsd,
    priceChangePercent: point.priceChangePercent,
    oiUsd: point.oiUsd,
    oiChangeUsd: point.oiChangeUsd,
    oiChangePercent: point.oiChangePercent,
    fundingAprPercent: point.fundingAprPercent ?? null,
    volume24hUsd: point.volume24hUsd,
    regime: point.regime,
    venueCount: point.venueCount ?? point.venues?.length ?? 0,
  }));

  return {
    window: data.window ?? window,
    generatedAt: data.generatedAt ?? Date.now(),
    thenTs: data.thenTs ?? 0,
    counts: {
      new_longs: data.counts?.new_longs ?? 0,
      short_squeeze: data.counts?.short_squeeze ?? 0,
      new_shorts: data.counts?.new_shorts ?? 0,
      long_flush: data.counts?.long_flush ?? 0,
    },
    coverage: {
      binance: data.coverage?.binance ?? 0,
      bybit: data.coverage?.bybit ?? 0,
      okx: data.coverage?.okx ?? 0,
      hyperliquid: data.coverage?.hyperliquid ?? 0,
    },
    points,
  };
}

/** The object passed to `<RendererRoot toolProvider={...} />`. */
export const toolProvider: Record<
  string,
  (args: Record<string, unknown>) => Promise<unknown>
> = {
  get_funding: getFunding,
  get_funding_matrix: getFundingMatrix,
  get_liquidations: getLiquidations,
  get_regime_map: getRegimeMap,
};

export const TOOL_NAMES = [
  "get_funding",
  "get_funding_matrix",
  "get_liquidations",
  "get_regime_map",
] as const;
