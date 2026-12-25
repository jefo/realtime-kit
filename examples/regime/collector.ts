import {
  REGIME_WINDOW_MS,
  annualizeFundingPercent,
  buildRegimePoint,
  nearestSampleValue,
  summarizeRegimes,
  targetBucket,
  type RegimePoint,
  type RegimeSnapshot,
  type RegimeVenue,
  type RegimeVenueInput,
  type RegimeWindow,
} from "./regime";

/**
 * Collects open interest, price and funding across Binance USD-M, Bybit linear,
 * OKX USDT swaps and Hyperliquid, then builds the OI × price regime map.
 *
 * - Current values are polled live (default 30 s).
 * - History is refreshed from public REST series every 2.5 min:
 *   Binance openInterestHist (5m), Binance 1m klines, Bybit open-interest
 *   (5min, base units converted at the bucket price), OKX rubik
 *   open-interest-volume (5m). Hyperliquid has no public OI history, so its
 *   live snapshots are accumulated into 5m buckets in memory and used once the
 *   process has seen the target bucket.
 * - Both ends of every comparison use the same set of venues per asset.
 */

const BINANCE_FAPI = "https://fapi.binance.com";
const BYBIT_API = "https://api.bybit.com";
const OKX_API = "https://www.okx.com";
const HYPERLIQUID_API = "https://api.hyperliquid.xyz";

const DEFAULT_LIVE_REFRESH_MS = 30_000;
const DEFAULT_HISTORY_REFRESH_MS = 150_000;
const DEFAULT_UNIVERSE_REFRESH_MS = 10 * 60_000;
const DEFAULT_UNIVERSE_SIZE = 50;
const STALE_MS = 10 * 60_000;
const OKX_FUNDING_REFRESH_MS = 5 * 60_000;
const OKX_RUBIK_SPACING_MS = 260;
const HYPERLIQUID_LOOKBACK_MS = 5 * 60 * 60_000; // five hours of 30 s samples
/** How close our own Hyperliquid sample must be to the target bucket time. */
const HYPERLIQUID_SAMPLE_TOLERANCE_MS = 90_000;
const READY_TIMEOUT_MS = 30_000;

interface CollectorOptions {
  universeSize?: number;
  liveRefreshMs?: number;
  historyRefreshMs?: number;
  universeRefreshMs?: number;
}

interface BinanceExchangeInfo {
  symbols?: Array<{
    symbol: string;
    baseAsset: string;
    quoteAsset: string;
    contractType: string;
    status: string;
  }>;
}

interface BinanceTicker24 {
  symbol: string;
  quoteVolume?: string;
}

interface BinancePremium {
  symbol: string;
  markPrice?: string;
  lastFundingRate?: string;
}

interface BinanceOpenInterest {
  symbol: string;
  openInterest?: string;
}

interface BinanceFundingInfo {
  symbol: string;
  fundingIntervalHours?: number;
}

interface BinanceOiHistPoint {
  sumOpenInterestValue?: string;
  timestamp?: number;
}

type BinanceKline = [number, string, string, string, string, ...unknown[]];

interface BybitTickersResponse {
  result?: {
    list?: Array<{
      symbol: string;
      openInterestValue?: string;
      fundingRate?: string;
      fundingIntervalHour?: string;
    }>;
  };
}

interface BybitOiHistoryResponse {
  result?: {
    list?: Array<{ openInterest?: string; timestamp?: string }>;
  };
}

interface OkxInstrumentsResponse {
  data?: Array<{ instId: string; ctValCcy?: string }>;
}

interface OkxRubikOiResponse {
  code?: string;
  data?: Array<[string, string, string]>;
}

interface OkxFundingResponse {
  code?: string;
  data?: Array<{
    fundingRate?: string;
    fundingTime?: string;
    nextFundingTime?: string;
  }>;
}

type HyperliquidPayload = [
  { universe?: Array<{ name: string }> },
  Array<{ funding?: string; openInterest?: string; markPx?: string; oraclePx?: string }>,
];

interface AssetUniverse {
  /** Binance base asset, e.g. "BTC" or "1000PEPE". */
  asset: string;
  /** Binance USD-M symbol, e.g. "BTCUSDT". */
  symbol: string;
  bybitSymbol: string | null;
  okxInstId: string | null;
  /** OKX rubik currency, e.g. "BTC" (for 1000PEPE it is "PEPE"). */
  okxCcy: string | null;
  hyperliquidCoin: string | null;
}

interface BinanceFundingState {
  markPrice: number;
  rate: number;
  ts: number;
}

interface BybitLiveState {
  oiUsd: number;
  fundingAprPercent: number | null;
  ts: number;
}

interface OkxLiveState {
  oiUsd: number;
  ts: number;
}

interface HyperliquidLiveState {
  oiUsd: number;
  markPrice: number;
  fundingAprPercent: number | null;
  ts: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchJson<T>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const { timeoutMs = 15_000, ...rest } = init;
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(rest.body ? { "content-type": "application/json" } : {}),
    ...((rest.headers as Record<string, string> | undefined) ?? {}),
  };
  const response = await fetch(url, {
    ...rest,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${new URL(url).pathname}`);
  }
  return (await response.json()) as T;
}

async function fetchJsonRetry<T>(
  url: string,
  init: RequestInit & { timeoutMs?: number; attempts?: number } = {},
): Promise<T> {
  const attempts = init.attempts ?? 3;
  const { attempts: _attempts, ...requestInit } = init;
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchJson<T>(url, requestInit);
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) await sleep(250 * (attempt + 1));
    }
  }
  throw lastError;
}

async function eachLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, limit), Math.max(1, items.length)) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        await worker(items[index], index);
      }
    },
  );
  await Promise.all(runners);
}

// --- exchange fetchers ------------------------------------------------------

async function fetchHyperliquidContexts(): Promise<
  Array<{
    coin: string;
    oiUsd: number;
    markPrice: number;
    fundingAprPercent: number | null;
  }>
> {
  const payload = await fetchJsonRetry<HyperliquidPayload>(
    `${HYPERLIQUID_API}/info`,
    { method: "POST", body: JSON.stringify({ type: "metaAndAssetCtxs" }) },
  );
  const universe = payload[0]?.universe ?? [];
  const contexts = payload[1] ?? [];
  const out: Array<{
    coin: string;
    oiUsd: number;
    markPrice: number;
    fundingAprPercent: number | null;
  }> = [];
  for (let index = 0; index < universe.length; index += 1) {
    const coin = universe[index]?.name;
    const context = contexts[index];
    if (!coin || !context) continue;
    const markPrice = Number(context.markPx ?? context.oraclePx);
    const oiBase = Number(context.openInterest);
    const funding = Number(context.funding);
    if (!Number.isFinite(markPrice) || !Number.isFinite(oiBase)) continue;
    out.push({
      coin,
      markPrice,
      oiUsd: markPrice * oiBase,
      fundingAprPercent: Number.isFinite(funding)
        ? annualizeFundingPercent(funding, 1)
        : null,
    });
  }
  return out;
}

async function fetchBinanceOiHistory(symbol: string): Promise<Map<number, number>> {
  const rows = await fetchJsonRetry<BinanceOiHistPoint[]>(
    `${BINANCE_FAPI}/futures/data/openInterestHist?symbol=${encodeURIComponent(symbol)}&period=5m&limit=50`,
  );
  const series = new Map<number, number>();
  for (const row of rows ?? []) {
    const ts = Number(row.timestamp);
    const oiUsd = Number(row.sumOpenInterestValue);
    if (Number.isFinite(ts) && Number.isFinite(oiUsd) && oiUsd > 0) series.set(ts, oiUsd);
  }
  return series;
}

async function fetchBinancePriceHistory(symbol: string): Promise<Map<number, number>> {
  const rows = await fetchJsonRetry<BinanceKline[]>(
    `${BINANCE_FAPI}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=245`,
  );
  // Key by candle close time so `series.get(ts)` is the price at `ts`.
  const series = new Map<number, number>();
  for (const row of rows ?? []) {
    const openTime = Number(row?.[0]);
    const close = Number(row?.[4]);
    if (Number.isFinite(openTime) && Number.isFinite(close) && close > 0) {
      series.set(openTime + 60_000, close);
    }
  }
  return series;
}

async function fetchBybitOiHistory(symbol: string): Promise<Map<number, number>> {
  const payload = await fetchJsonRetry<BybitOiHistoryResponse>(
    `${BYBIT_API}/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(symbol)}&intervalTime=5min&limit=50`,
  );
  const series = new Map<number, number>();
  for (const row of payload.result?.list ?? []) {
    const ts = Number(row.timestamp);
    const oi = Number(row.openInterest);
    if (Number.isFinite(ts) && Number.isFinite(oi) && oi > 0) series.set(ts, oi);
  }
  return series;
}

async function fetchOkxOiHistory(ccy: string): Promise<Map<number, number>> {
  const payload = await fetchJsonRetry<OkxRubikOiResponse>(
    `${OKX_API}/api/v5/rubik/stat/contracts/open-interest-volume?ccy=${encodeURIComponent(ccy)}&period=5m&limit=60`,
  );
  if (payload.code !== "0") throw new Error(`OKX rubik code ${payload.code}`);
  const series = new Map<number, number>();
  for (const row of payload.data ?? []) {
    const ts = Number(row?.[0]);
    const oi = Number(row?.[1]);
    if (Number.isFinite(ts) && Number.isFinite(oi) && oi > 0) series.set(ts, oi);
  }
  return series;
}

async function fetchOkxFundingApr(instId: string): Promise<number | null> {
  const payload = await fetchJsonRetry<OkxFundingResponse>(
    `${OKX_API}/api/v5/public/funding-rate?instId=${encodeURIComponent(instId)}`,
  );
  if (payload.code !== "0") throw new Error(`OKX funding code ${payload.code}`);
  const row = payload.data?.[0];
  if (!row) return null;
  const rate = Number(row.fundingRate);
  const fundingTime = Number(row.fundingTime);
  const nextFundingTime = Number(row.nextFundingTime);
  const intervalHours =
    Number.isFinite(fundingTime) && Number.isFinite(nextFundingTime) && nextFundingTime > fundingTime
      ? (nextFundingTime - fundingTime) / 3_600_000
      : 8;
  return annualizeFundingPercent(rate, intervalHours);
}

// --- collector --------------------------------------------------------------

export class RegimeCollector {
  private readonly universeSize: number;
  private readonly liveRefreshMs: number;
  private readonly historyRefreshMs: number;
  private readonly universeRefreshMs: number;

  private universe: AssetUniverse[] = [];
  private readonly binanceIntervals = new Map<string, number>();
  private readonly binanceFunding = new Map<string, BinanceFundingState>();
  private readonly binanceVolume = new Map<string, number>();
  private readonly binanceOpenInterest = new Map<string, { oi: number; ts: number }>();
  private readonly bybitLive = new Map<string, BybitLiveState>();
  private readonly okxLive = new Map<string, OkxLiveState>();
  private readonly hyperliquidLive = new Map<string, HyperliquidLiveState>();

  private readonly binanceOiHistory = new Map<string, Map<number, number>>();
  private readonly binancePriceHistory = new Map<string, Map<number, number>>();
  private readonly bybitOiHistory = new Map<string, Map<number, number>>();
  private readonly okxOiHistory = new Map<string, Map<number, number>>();
  private readonly okxFundingApr = new Map<string, number | null>();
  private readonly hyperliquidOiSamples = new Map<string, Array<{ ts: number; value: number }>>();
  private lastOkxFundingRefresh = 0;

  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private readonly errorLoggedAt = new Map<string, number>();
  private started = false;
  private refreshingHistory = false;
  private refreshingOkx = false;
  private okxLogged = false;
  private resolveReady: (() => void) | null = null;
  private readonly readyPromise: Promise<void>;

  constructor(options: CollectorOptions = {}) {
    const envNumber = (name: string, fallback: number): number => {
      const parsed = Number(process.env[name]);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    };
    this.universeSize =
      options.universeSize ?? envNumber("REGIME_UNIVERSE", DEFAULT_UNIVERSE_SIZE);
    this.liveRefreshMs =
      options.liveRefreshMs ?? envNumber("REGIME_LIVE_MS", DEFAULT_LIVE_REFRESH_MS);
    this.historyRefreshMs =
      options.historyRefreshMs ??
      envNumber("REGIME_HISTORY_MS", DEFAULT_HISTORY_REFRESH_MS);
    this.universeRefreshMs =
      options.universeRefreshMs ??
      envNumber("REGIME_UNIVERSE_REFRESH_MS", DEFAULT_UNIVERSE_REFRESH_MS);
    this.readyPromise = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
  }

  /** Loads the universe, first live + history pass, then schedules refreshes. */
  async start(): Promise<void> {
    if (this.started) return this.readyPromise;
    this.started = true;
    const startedAt = Date.now();

    for (let attempt = 0; attempt < 3 && this.universe.length === 0; attempt += 1) {
      try {
        await this.loadUniverse();
      } catch (error) {
        this.noteFailure("universe", "", error);
        if (attempt < 2) await sleep(800 * (attempt + 1));
      }
    }

    if (this.universe.length > 0) {
      await Promise.allSettled([
        this.refreshLive(),
        this.refreshBinanceHistory(this.universe),
        this.refreshBybitHistory(this.universe),
      ]);
    }
    this.markReady();
    console.log(
      `[regime] ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s: ` +
        `${this.universe.length} assets, binance=${this.binanceOiHistory.size} ` +
        `bybit=${this.bybitOiHistory.size} hl=${this.hyperliquidLive.size} ` +
        `(okx history loads in the background)`,
    );
    // OKX rubik allows 5 requests / 2 s, so its history is loaded off the
    // critical path and fills in progressively while the server is already up.
    if (this.universe.length > 0) void this.refreshOkxSafe(this.universe);

    this.timers.push(setInterval(() => void this.refreshLive(), this.liveRefreshMs));
    this.timers.push(
      setInterval(() => void this.refreshHistory(), this.historyRefreshMs),
    );
    this.timers.push(
      setInterval(() => void this.refreshUniverse(), this.universeRefreshMs),
    );
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers.length = 0;
  }

  /** Resolves once the first live + history pass has finished (or timed out). */
  async ready(timeoutMs = READY_TIMEOUT_MS): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.readyPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Regime data is still warming up")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Builds a snapshot for one window from the in-memory caches; `assets` optionally restricts the points. */
  getSnapshot(window: RegimeWindow, assets?: string[]): RegimeSnapshot {
    const now = Date.now();
    const thenTs = targetBucket(now, REGIME_WINDOW_MS[window]);
    const points: RegimePoint[] = [];

    for (const entry of this.universe) {
      const funding = this.binanceFunding.get(entry.symbol);
      const fundingFresh = funding !== undefined && now - funding.ts <= STALE_MS;
      const priceNow = fundingFresh && funding ? funding.markPrice : null;
      const priceThen = this.binancePriceHistory.get(entry.symbol)?.get(thenTs) ?? null;

      const binanceOi = this.binanceOpenInterest.get(entry.symbol);
      const binanceOiNow =
        binanceOi !== undefined && now - binanceOi.ts <= STALE_MS && priceNow !== null
          ? binanceOi.oi * priceNow
          : null;
      const binanceInterval = this.binanceIntervals.get(entry.symbol) ?? 8;

      const venues: RegimeVenueInput[] = [
        {
          venue: "binance",
          oiNowUsd: binanceOiNow,
          oiThenUsd: this.binanceOiHistory.get(entry.symbol)?.get(thenTs) ?? null,
          fundingAprPercent:
            fundingFresh && funding
              ? annualizeFundingPercent(funding.rate, binanceInterval)
              : null,
        },
      ];

      if (entry.bybitSymbol) {
        const live = this.bybitLive.get(entry.bybitSymbol);
        const oiThenBase = this.bybitOiHistory.get(entry.bybitSymbol)?.get(thenTs) ?? null;
        venues.push({
          venue: "bybit",
          oiNowUsd: live !== undefined && now - live.ts <= STALE_MS ? live.oiUsd : null,
          oiThenUsd:
            oiThenBase !== null && priceThen !== null ? oiThenBase * priceThen : null,
          fundingAprPercent: live?.fundingAprPercent ?? null,
        });
      }

      if (entry.okxCcy) {
        const live = this.okxLive.get(entry.okxCcy);
        venues.push({
          venue: "okx",
          oiNowUsd: live !== undefined && now - live.ts <= STALE_MS ? live.oiUsd : null,
          oiThenUsd: this.okxOiHistory.get(entry.okxCcy)?.get(thenTs) ?? null,
          fundingAprPercent: entry.okxInstId
            ? (this.okxFundingApr.get(entry.okxInstId) ?? null)
            : null,
        });
      }

      if (entry.hyperliquidCoin) {
        const live = this.hyperliquidLive.get(entry.hyperliquidCoin);
        venues.push({
          venue: "hyperliquid",
          oiNowUsd: live !== undefined && now - live.ts <= STALE_MS ? live.oiUsd : null,
          oiThenUsd: this.hyperliquidOiAt(entry.hyperliquidCoin, thenTs),
          fundingAprPercent: live?.fundingAprPercent ?? null,
        });
      }

      const point = buildRegimePoint({
        asset: entry.asset,
        symbol: entry.symbol,
        priceNowUsd: priceNow,
        priceThenUsd: priceThen,
        volume24hUsd: this.binanceVolume.get(entry.symbol) ?? 0,
        venues,
      });
      if (point) points.push(point);
    }

    points.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
    const wanted =
      assets && assets.length > 0
        ? new Set(assets.map((asset) => asset.toUpperCase()))
        : null;
    const visible = wanted ? points.filter((point) => wanted.has(point.asset.toUpperCase())) : points;

    const coverage: Record<RegimeVenue, number> = {
      binance: 0,
      bybit: 0,
      okx: 0,
      hyperliquid: 0,
    };
    for (const point of visible) {
      for (const venue of point.venues) coverage[venue] += 1;
    }

    return {
      window,
      generatedAt: now,
      thenTs,
      universeSize: this.universe.length,
      coverage,
      counts: summarizeRegimes(visible),
      points: visible,
    };
  }

  /** Hyperliquid open interest at the target bucket, if our own sampling reaches back that far. */
  private hyperliquidOiAt(coin: string, thenTs: number): number | null {
    const samples = this.hyperliquidOiSamples.get(coin);
    if (!samples || samples.length === 0) return null;
    return nearestSampleValue(samples, thenTs, HYPERLIQUID_SAMPLE_TOLERANCE_MS);
  }

  // --- internals ------------------------------------------------------------

  private markReady(): void {
    this.resolveReady?.();
    this.resolveReady = null;
  }

  private noteFailure(scope: string, detail: string, error: unknown): void {
    const now = Date.now();
    const last = this.errorLoggedAt.get(scope) ?? 0;
    if (now - last < 60_000) return;
    this.errorLoggedAt.set(scope, now);
    console.warn(`[regime] ${scope}${detail ? ` (${detail})` : ""}: ${errorMessage(error)}`);
  }

  private async loadUniverse(): Promise<void> {
    const [info, tickers, bybit, okx, fundingInfo] = await Promise.all([
      fetchJsonRetry<BinanceExchangeInfo>(`${BINANCE_FAPI}/fapi/v1/exchangeInfo`),
      fetchJsonRetry<BinanceTicker24[]>(`${BINANCE_FAPI}/fapi/v1/ticker/24hr`),
      fetchJsonRetry<BybitTickersResponse>(`${BYBIT_API}/v5/market/tickers?category=linear`),
      fetchJsonRetry<OkxInstrumentsResponse>(`${OKX_API}/api/v5/public/instruments?instType=SWAP`),
      fetchJsonRetry<BinanceFundingInfo[]>(`${BINANCE_FAPI}/fapi/v1/fundingInfo`).catch(
        () => [] as BinanceFundingInfo[],
      ),
    ]);

    const perps = new Map<
      string,
      { symbol: string; baseAsset: string; quoteAsset: string; contractType: string; status: string }
    >();
    for (const symbol of info.symbols ?? []) {
      if (
        symbol.contractType === "PERPETUAL" &&
        symbol.quoteAsset === "USDT" &&
        symbol.status === "TRADING"
      ) {
        perps.set(symbol.symbol, symbol);
      }
    }

    const volume = new Map<string, number>();
    for (const ticker of tickers ?? []) {
      const value = Number(ticker.quoteVolume);
      if (Number.isFinite(value) && value > 0) volume.set(ticker.symbol, value);
    }

    const bybitSymbols = new Set<string>();
    for (const ticker of bybit.result?.list ?? []) bybitSymbols.add(ticker.symbol);

    const okxByInst = new Map<string, string>();
    for (const instrument of okx.data ?? []) {
      if (!instrument.instId.endsWith("-USDT-SWAP")) continue;
      const ccy = instrument.ctValCcy || instrument.instId.split("-")[0];
      if (ccy) okxByInst.set(instrument.instId, ccy.toUpperCase());
    }

    const intervals = new Map<string, number>();
    for (const row of fundingInfo ?? []) {
      if (row.symbol && Number.isFinite(Number(row.fundingIntervalHours))) {
        intervals.set(row.symbol, Number(row.fundingIntervalHours));
      }
    }
    this.binanceIntervals.clear();
    for (const [symbol, hours] of intervals) this.binanceIntervals.set(symbol, hours);

    const ranked = [...perps.values()]
      .map((symbol) => ({ ...symbol, volume: volume.get(symbol.symbol) ?? 0 }))
      .filter((symbol) => symbol.volume > 0)
      .sort((a, b) => b.volume - a.volume)
      .slice(0, this.universeSize);

    const universe: AssetUniverse[] = ranked.map((symbol) => {
      const base = symbol.baseAsset;
      const upper = base.toUpperCase();
      const bybitSymbol = bybitSymbols.has(`${base}USDT`) ? `${base}USDT` : null;

      let okxInstId: string | null = null;
      if (okxByInst.has(`${upper}-USDT-SWAP`)) {
        okxInstId = `${upper}-USDT-SWAP`;
      } else if (upper.startsWith("1000")) {
        const alt = upper.slice(4);
        if (okxByInst.has(`${alt}-USDT-SWAP`)) okxInstId = `${alt}-USDT-SWAP`;
      }
      const okxCcy = okxInstId ? (okxByInst.get(okxInstId) ?? null) : null;

      // Hyperliquid lists 1000× meme perps with a k prefix (kPEPE, kSHIB, …).
      let hyperliquidCoin: string | null = upper;
      if (upper.startsWith("1000")) hyperliquidCoin = `k${upper.slice(4)}`;

      return { asset: upper, symbol: symbol.symbol, bybitSymbol, okxInstId, okxCcy, hyperliquidCoin };
    });

    this.universe = universe;
    for (const [symbol, value] of volume) {
      if (perps.has(symbol)) this.binanceVolume.set(symbol, value);
    }
  }

  private async refreshUniverse(): Promise<void> {
    const previous = new Set(this.universe.map((entry) => entry.symbol));
    try {
      await this.loadUniverse();
    } catch (error) {
      this.noteFailure("universe", "", error);
      return;
    }
    const fresh = this.universe.filter((entry) => !previous.has(entry.symbol));
    if (fresh.length > 0) {
      console.log(`[regime] universe refresh added ${fresh.length} asset(s)`);
      await Promise.allSettled([this.refreshLive(), this.refreshHistory()]);
      void this.refreshOkxSafe(this.universe);
    }
  }

  private async refreshLive(): Promise<void> {
    const now = Date.now();
    const results = await Promise.allSettled([
      fetchJsonRetry<BinancePremium[]>(`${BINANCE_FAPI}/fapi/v1/premiumIndex`),
      fetchJsonRetry<BinanceTicker24[]>(`${BINANCE_FAPI}/fapi/v1/ticker/24hr`),
      fetchJsonRetry<BybitTickersResponse>(`${BYBIT_API}/v5/market/tickers?category=linear`),
      fetchHyperliquidContexts(),
    ]);

    const [premiumResult, tickerResult, bybitResult, hyperliquidResult] = results;

    if (premiumResult.status === "fulfilled") {
      for (const row of premiumResult.value ?? []) {
        const markPrice = Number(row.markPrice);
        const rate = Number(row.lastFundingRate);
        if (!Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(rate)) continue;
        this.binanceFunding.set(row.symbol, { markPrice, rate, ts: now });
      }
    } else {
      this.noteFailure("binance-premium", "", premiumResult.reason);
    }

    if (tickerResult.status === "fulfilled") {
      for (const row of tickerResult.value ?? []) {
        const value = Number(row.quoteVolume);
        if (Number.isFinite(value) && value > 0) this.binanceVolume.set(row.symbol, value);
      }
    } else {
      this.noteFailure("binance-tickers", "", tickerResult.reason);
    }

    if (bybitResult.status === "fulfilled") {
      for (const row of bybitResult.value.result?.list ?? []) {
        const oiUsd = Number(row.openInterestValue);
        if (!Number.isFinite(oiUsd) || oiUsd <= 0) continue;
        const rate = Number(row.fundingRate);
        const interval = Number(row.fundingIntervalHour);
        this.bybitLive.set(row.symbol, {
          oiUsd,
          fundingAprPercent: Number.isFinite(rate)
            ? annualizeFundingPercent(rate, Number.isFinite(interval) ? interval : 8)
            : null,
          ts: now,
        });
      }
    } else {
      this.noteFailure("bybit-tickers", "", bybitResult.reason);
    }

    if (hyperliquidResult.status === "fulfilled") {
      for (const row of hyperliquidResult.value) {
        this.hyperliquidLive.set(row.coin, {
          oiUsd: row.oiUsd,
          markPrice: row.markPrice,
          fundingAprPercent: row.fundingAprPercent,
          ts: now,
        });
        let samples = this.hyperliquidOiSamples.get(row.coin);
        if (!samples) {
          samples = [];
          this.hyperliquidOiSamples.set(row.coin, samples);
        }
        samples.push({ ts: now, value: row.oiUsd });
        const oldest = now - HYPERLIQUID_LOOKBACK_MS;
        while (samples.length > 0 && samples[0].ts < oldest) samples.shift();
      }
    } else {
      this.noteFailure("hyperliquid", "", hyperliquidResult.reason);
    }

    // Binance current OI is per-symbol; keep concurrency gentle and token-bucket friendly.
    await eachLimit(this.universe, 5, async (entry) => {
      try {
        const payload = await fetchJsonRetry<BinanceOpenInterest>(
          `${BINANCE_FAPI}/fapi/v1/openInterest?symbol=${encodeURIComponent(entry.symbol)}`,
          { attempts: 2 },
        );
        const oi = Number(payload.openInterest);
        if (Number.isFinite(oi) && oi > 0) {
          this.binanceOpenInterest.set(entry.symbol, { oi, ts: Date.now() });
        }
      } catch (error) {
        this.noteFailure("binance-open-interest", entry.symbol, error);
      }
    });
  }

  private async refreshHistory(): Promise<void> {
    if (this.refreshingHistory) return;
    this.refreshingHistory = true;
    try {
      const universe = this.universe;
      await Promise.allSettled([
        this.refreshBinanceHistory(universe),
        this.refreshBybitHistory(universe),
      ]);
      // OKX is rate-limited; keep it off the blocking path.
      void this.refreshOkxSafe(universe);
    } finally {
      this.refreshingHistory = false;
    }
  }

  private async refreshOkxSafe(universe: AssetUniverse[]): Promise<void> {
    if (this.refreshingOkx) return;
    this.refreshingOkx = true;
    try {
      await Promise.allSettled([
        this.refreshOkxHistory(universe),
        this.refreshOkxFunding(universe),
      ]);
      if (!this.okxLogged && this.okxOiHistory.size > 0) {
        this.okxLogged = true;
        console.log(
          `[regime] okx history ready: ${this.okxOiHistory.size} series, ` +
            `${this.okxFundingApr.size} funding rates`,
        );
      }
    } finally {
      this.refreshingOkx = false;
    }
  }

  private async refreshBinanceHistory(universe: AssetUniverse[]): Promise<void> {
    await eachLimit(universe, 6, async (entry) => {
      try {
        const series = await fetchBinanceOiHistory(entry.symbol);
        if (series.size > 0) this.binanceOiHistory.set(entry.symbol, series);
      } catch (error) {
        this.noteFailure("binance-oi-history", entry.symbol, error);
      }
      try {
        const series = await fetchBinancePriceHistory(entry.symbol);
        if (series.size > 0) this.binancePriceHistory.set(entry.symbol, series);
      } catch (error) {
        this.noteFailure("binance-klines", entry.symbol, error);
      }
    });
  }

  private async refreshBybitHistory(universe: AssetUniverse[]): Promise<void> {
    await eachLimit(
      universe.filter((entry) => entry.bybitSymbol !== null),
      6,
      async (entry) => {
        const symbol = entry.bybitSymbol;
        if (!symbol) return;
        try {
          const series = await fetchBybitOiHistory(symbol);
          if (series.size > 0) this.bybitOiHistory.set(symbol, series);
        } catch (error) {
          this.noteFailure("bybit-oi-history", symbol, error);
        }
      },
    );
  }

  private async refreshOkxHistory(universe: AssetUniverse[]): Promise<void> {
    // OKX rubik allows 5 requests / 2 s per IP; a single worker with spacing stays below it.
    await eachLimit(
      universe.filter((entry) => entry.okxCcy !== null),
      1,
      async (entry) => {
        const ccy = entry.okxCcy;
        if (!ccy) return;
        try {
          const series = await fetchOkxOiHistory(ccy);
          if (series.size > 0) {
            this.okxOiHistory.set(ccy, series);
            let latestTs = 0;
            let latestOi = 0;
            for (const [ts, oi] of series) {
              if (ts > latestTs) {
                latestTs = ts;
                latestOi = oi;
              }
            }
            if (latestOi > 0) this.okxLive.set(ccy, { oiUsd: latestOi, ts: latestTs });
          }
        } catch (error) {
          this.noteFailure("okx-oi-history", ccy, error);
        }
        await sleep(OKX_RUBIK_SPACING_MS);
      },
    );
  }

  private async refreshOkxFunding(universe: AssetUniverse[]): Promise<void> {
    const now = Date.now();
    if (now - this.lastOkxFundingRefresh < OKX_FUNDING_REFRESH_MS) return;
    this.lastOkxFundingRefresh = now;
    await eachLimit(
      universe.filter((entry) => entry.okxInstId !== null),
      2,
      async (entry) => {
        const instId = entry.okxInstId;
        if (!instId) return;
        try {
          this.okxFundingApr.set(instId, await fetchOkxFundingApr(instId));
        } catch (error) {
          this.noteFailure("okx-funding", instId, error);
        }
      },
    );
  }
}
