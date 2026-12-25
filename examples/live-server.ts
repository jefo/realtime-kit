import {
  BinanceConnector,
  MarketHub,
  type MarketSubscription,
  type MarketTopic,
} from "@rtkit/market-ingest";
import {
  createSubscriptionsHandler,
  SubscriptionGateway,
} from "@rtkit/subscriptions";
import { BinanceProvider, createUdfHandler } from "@rtkit/udf-datafeed";
import { RegimeCollector } from "./regime/collector";
import { isRegimeWindow } from "./regime/regime";

const PORT = Number(process.env.PORT ?? 8791);
const MARKET = process.env.MARKET === "futures" ? "futures" : "spot";
const BINANCE_FUTURES_REST = "https://fapi.binance.com";
const BINANCE_REST =
  MARKET === "futures" ? BINANCE_FUTURES_REST : "https://api.binance.com";
const HISTORY_PATH =
  MARKET === "futures" ? "/fapi/v1/klines" : "/api/v3/klines";
const TICKER_PATH =
  MARKET === "futures" ? "/fapi/v1/ticker/24hr" : "/api/v3/ticker/24hr";
const TOPICS =
  MARKET === "futures"
    ? (["quote", "kline", "funding", "liquidation"] as const)
    : (["quote", "kline"] as const);
const HISTORY_TTL_MS = 5_000;
const ALLOWED_INTERVALS = new Set([
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "1d",
]);

interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const hub = new MarketHub({
  connector: new BinanceConnector({ market: MARKET }),
  onError: (error, context) => console.error(`[hub] ${context}`, error),
});

const gateway = new SubscriptionGateway({
  sessionTtlMs: 30_000,
  maxSubscriptionsPerSession: 64,
  onError: (error, context) => console.error(`[gateway] ${context}`, error),
});

let upstreamStart: Promise<void> | null = null;

async function ensureUpstream(): Promise<void> {
  if (hub.status === "open") return;

  if (!upstreamStart) {
    upstreamStart = hub
      .start()
      .catch((error) => {
        console.error("[live] Binance upstream failed:", error);
        throw error;
      })
      .finally(() => {
        upstreamStart = null;
      });
  }

  await upstreamStart;
  if (hub.status !== "open") {
    throw new Error(`Binance upstream is ${hub.status}`);
  }
}

function toMarket(
  topic: MarketTopic,
  params: Record<string, unknown>,
): MarketSubscription {
  const symbol = String(params.symbol ?? "").toUpperCase();
  return topic === "kline"
    ? { topic, symbol, interval: String(params.interval ?? "1m") }
    : { topic, symbol };
}

for (const topic of TOPICS) {
  gateway.registerTopic(topic, {
    onFirstSubscriber: async (sub) => {
      await ensureUpstream();
      await hub.subscribe(toMarket(topic, sub.params));
    },
    onLastSubscriber: (sub) => hub.unsubscribe(toMarket(topic, sub.params)),
  });
}

hub.onEvent((event) => {
  if (event.type === "kline") {
    gateway.publish(
      "kline",
      { symbol: event.symbol, interval: event.interval },
      event,
    );
    return;
  }
  gateway.publish(event.type, { symbol: event.symbol }, event);
});

const historyCache = new Map<string, { at: number; bars: Bar[] }>();
const tickerCache = new Map<string, { at: number; quotes: unknown[] }>();
const TICKER_TTL_MS = 10_000;

const fundingCache = new Map<string, { at: number; data: unknown }>();
const FUNDING_TTL_MS = 10_000;
const fundingMatrixCache = new Map<string, { at: number; data: unknown }>();
const FUNDING_MATRIX_TTL_MS = 30_000;
const FUTURES_INFO_TTL_MS = 60 * 60_000;
let futuresInfoCache: { at: number; data: Set<string> } | null = null;

const liquidationCache = new Map<string, { at: number; data: unknown }>();
const LIQUIDATION_TTL_MS = 10_000;
const LIQUIDATION_REFRESH_MS = 15_000;
const LIQUIDATION_KEEP_MS = 25 * 3_600_000;
const OKX_INSTRUMENTS_TTL_MS = 60 * 60_000;
const LIQUIDATION_SYMBOLS = [
  "BTC-USDT",
  "ETH-USDT",
  "SOL-USDT",
  "XRP-USDT",
  "DOGE-USDT",
  "BNB-USDT",
  "ADA-USDT",
  "AVAX-USDT",
  "LINK-USDT",
  "LTC-USDT"
];
const LIQUIDATION_PAGES = 3;
const BITGET_LIQUIDATION_PAGES = 8;
const GATE_CONTRACTS_TTL_MS = 60 * 60_000;
const LIQUIDATION_STREAM_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "XRPUSDT",
  "DOGEUSDT",
  "BNBUSDT",
  "ADAUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "LTCUSDT",
  "SUIUSDT",
  "APTUSDT",
  "ARBUSDT",
  "OPUSDT",
  "DOTUSDT",
  "SHIBUSDT",
  "PEPEUSDT"
];
// The old page is a crypto analytics view. Gate/Bitget also list tokenized
// stocks and small caps; keep the selector focused on real crypto majors.
const LIQUIDATION_MAJOR_SYMBOLS = new Set([
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "DOGE",
  "BNB",
  "ADA",
  "AVAX",
  "LINK",
  "LTC",
  "SUI",
  "APT",
  "ARB",
  "OP",
  "DOT",
  "SHIB",
  "PEPE",
  "TON",
  "NEAR",
  "ATOM",
  "BCH",
  "ETC",
  "FIL",
  "TRX",
  "MATIC",
  "HYPE",
  "WLD",
  "INJ",
  "SEI",
  "TIA",
  "JUP",
  "WIF",
  "BONK",
  "FLOKI",
  "ORDI",
  "STX",
  "RENDER",
  "FET",
  "TAO",
  "AAVE",
  "UNI",
  "MKR",
  "CRV",
  "LDO",
  "ENA",
  "ZEC",
  "XLM",
  "ALGO",
  "VET",
  "ICP",
  "HBAR",
  "SAND",
  "MANA",
  "AXS",
  "GALA",
  "IMX",
  "THETA",
  "FTM",
  "RUNE",
  "KAS",
  "XMR",
  "DASH",
  "EOS",
  "NEO",
  "IOTA",
  "CHZ",
  "ENJ",
  "COMP",
  "SNX",
  "GRT",
  "KSM",
  "MINA",
  "CFX",
  "TRB",
  "SXP"
]);

interface OkxInstrument {
  ctVal: number;
  ctValCcy: string;
}

let okxInstrumentsCache: { at: number; data: Map<string, OkxInstrument> } | null =
  null;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type",
    },
  });
}

async function loadHistory(
  symbol: string,
  interval: string,
  limit: number,
): Promise<Bar[]> {
  const key = `${symbol}:${interval}:${limit}`;
  const cached = historyCache.get(key);
  if (cached && Date.now() - cached.at < HISTORY_TTL_MS) {
    return cached.bars;
  }

  const url =
    `${BINANCE_REST}${HISTORY_PATH}?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}&limit=${limit}`;
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Binance ${response.status}: ${body.slice(0, 200)}`);
  }

  const rows = (await response.json()) as unknown[][];
  const bars: Bar[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const bar: Bar = {
      time: Math.floor(Number(row[0]) / 1_000),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    };
    if (
      !Number.isFinite(bar.time) ||
      !Number.isFinite(bar.open) ||
      !Number.isFinite(bar.high) ||
      !Number.isFinite(bar.low) ||
      !Number.isFinite(bar.close)
    ) {
      continue;
    }
    bars.push(bar);
  }

  historyCache.set(key, { at: Date.now(), bars });
  return bars;
}

async function historyResponse(url: URL): Promise<Response> {
  const symbol = (url.searchParams.get("symbol") ?? "").trim().toUpperCase();
  const interval = url.searchParams.get("interval") ?? "1m";
  const limitRaw = Number(url.searchParams.get("limit") ?? 500);
  const limit = Math.min(1_000, Math.max(50, Number.isFinite(limitRaw) ? limitRaw : 500));

  if (!/^[A-Z0-9]{5,20}$/.test(symbol)) {
    return json({ error: "Invalid symbol" }, 400);
  }
  if (!ALLOWED_INTERVALS.has(interval)) {
    return json({ error: "Invalid interval" }, 400);
  }

  try {
    const bars = await loadHistory(symbol, interval, limit);
    return json({ symbol, interval, bars });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      502,
    );
  }
}

async function tickerResponse(url: URL): Promise<Response> {
  const symbols = (url.searchParams.get("symbols") ?? "")
    .split(",")
    .map((symbol) => symbol.trim().toUpperCase())
    .filter((symbol) => /^[A-Z0-9]{5,20}$/.test(symbol))
    .slice(0, 20);

  if (symbols.length === 0) {
    return json({ error: "No valid symbols" }, 400);
  }

  const key = symbols.join(",");
  const cached = tickerCache.get(key);
  if (cached && Date.now() - cached.at < TICKER_TTL_MS) {
    return json({ quotes: cached.quotes });
  }

  try {
    const query = encodeURIComponent(JSON.stringify(symbols));
    const response = await fetch(`${BINANCE_REST}${TICKER_PATH}?symbols=${query}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`Binance ${response.status}: ${body.slice(0, 200)}`);
    }

    const rows = (await response.json()) as Array<Record<string, unknown>>;
    const quotes = rows.map((row) => ({
      symbol: String(row.symbol ?? ""),
      last: Number(row.lastPrice ?? 0),
      change: Number(row.priceChange ?? 0),
      changePercent: Number(row.priceChangePercent ?? 0),
      prevClose: Number(row.prevClosePrice ?? 0),
      high: Number(row.highPrice ?? 0),
      low: Number(row.lowPrice ?? 0),
      volume: Number(row.volume ?? 0),
      bid: Number(row.bidPrice ?? 0),
      ask: Number(row.askPrice ?? 0),
    }));

    tickerCache.set(key, { at: Date.now(), quotes });
    return json({ quotes });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      502,
    );
  }
}

async function getCryptoFuturesSymbols(): Promise<Set<string>> {
  if (
    futuresInfoCache &&
    Date.now() - futuresInfoCache.at < FUTURES_INFO_TTL_MS
  ) {
    return futuresInfoCache.data;
  }

  const response = await fetch(`${BINANCE_FUTURES_REST}/fapi/v1/exchangeInfo`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`Binance exchangeInfo ${response.status}`);

  const payload = (await response.json()) as {
    symbols?: Array<Record<string, unknown>>;
  };
  const symbols = new Set<string>();
  for (const item of payload.symbols ?? []) {
    if (
      item.underlyingType === "COIN" &&
      item.quoteAsset === "USDT" &&
      item.status === "TRADING"
    ) {
      symbols.add(String(item.symbol ?? ""));
    }
  }

  futuresInfoCache = { at: Date.now(), data: symbols };
  return symbols;
}

async function fundingResponse(): Promise<Response> {
  const cached = fundingCache.get("all");
  if (cached && Date.now() - cached.at < FUNDING_TTL_MS) {
    return json(cached.data);
  }

  try {
    const [premiumResponse, tickerResponse] = await Promise.all([
      fetch(`${BINANCE_FUTURES_REST}/fapi/v1/premiumIndex`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000)
      }),
      fetch(`${BINANCE_FUTURES_REST}/fapi/v1/ticker/24hr`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000)
      })
    ]);

    if (!premiumResponse.ok || !tickerResponse.ok) {
      throw new Error(
        `Binance funding ${premiumResponse.status}/${tickerResponse.status}`
      );
    }

    const premiums = (await premiumResponse.json()) as Array<Record<string, unknown>>;
    const tickers = (await tickerResponse.json()) as Array<Record<string, unknown>>;
    const cryptoSymbols = await getCryptoFuturesSymbols().catch(() => null);
    const tickerBySymbol = new Map(
      tickers.map((ticker) => [String(ticker.symbol ?? ""), ticker])
    );

    const rows = premiums
      .filter((premium) => {
        const symbol = String(premium.symbol ?? "");
        return (
          /^[A-Z0-9]+USDT$/.test(symbol) &&
          tickerBySymbol.has(symbol) &&
          (!cryptoSymbols || cryptoSymbols.has(symbol))
        );
      })
      .map((premium) => {
        const symbol = String(premium.symbol);
        const ticker = tickerBySymbol.get(symbol) ?? {};
        const fundingRate = Number(premium.lastFundingRate ?? 0);
        return {
          symbol,
          base: symbol.replace(/USDT$/, ""),
          markPrice: Number(premium.markPrice ?? 0),
          indexPrice: Number(premium.indexPrice ?? 0),
          lastFundingRate: fundingRate,
          annualized: fundingRate * 3 * 365 * 100,
          nextFundingTime: Number(premium.nextFundingTime ?? 0),
          lastPrice: Number(ticker.lastPrice ?? premium.markPrice ?? 0),
          priceChangePercent: Number(ticker.priceChangePercent ?? 0),
          quoteVolume: Number(ticker.quoteVolume ?? 0)
        };
      })
      .sort((a, b) => b.quoteVolume - a.quoteVolume)
      .slice(0, 50);

    const data = {
      source: "Binance USD-M",
      updatedAt: Date.now(),
      rows
    };
    fundingCache.set("all", { at: Date.now(), data });
    return json(data);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      502
    );
  }
}


async function fundingMatrixResponse(): Promise<Response> {
  const cached = fundingMatrixCache.get("all");
  if (cached && Date.now() - cached.at < FUNDING_MATRIX_TTL_MS) {
    return json(cached.data);
  }

  const baseResponse = await fundingResponse();
  if (!baseResponse.ok) return baseResponse;

  const base = (await baseResponse.json()) as {
    rows: Array<{ symbol: string; base: string; lastFundingRate: number }>;
  };
  const rows = (base.rows ?? []).slice(0, 12);

  const bybitRates = new Map<string, number>();
  try {
    const response = await fetch(
      "https://api.bybit.com/v5/market/tickers?category=linear",
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }
    );
    if (response.ok) {
      const payload = (await response.json()) as {
        result?: { list?: Array<Record<string, unknown>> };
      };
      for (const ticker of payload.result?.list ?? []) {
        const symbol = String(ticker.symbol ?? "");
        const rate = Number(ticker.fundingRate ?? Number.NaN);
        if (symbol && Number.isFinite(rate)) {
          bybitRates.set(symbol, Number((rate * 100).toFixed(4)));
        }
      }
    }
  } catch {
    // Bybit is optional.
  }

  const okxRates = new Map<string, number>();
  await Promise.all(
    rows.map(async (row) => {
      try {
        const response = await fetch(
          `https://www.okx.com/api/v5/public/funding-rate?instId=${encodeURIComponent(
            `${row.base}-USDT-SWAP`
          )}`,
          { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }
        );
        if (!response.ok) return;
        const payload = (await response.json()) as {
          data?: Array<Record<string, unknown>>;
        };
        const rate = Number(payload.data?.[0]?.fundingRate ?? Number.NaN);
        if (Number.isFinite(rate)) {
          okxRates.set(row.base, Number((rate * 100).toFixed(4)));
        }
      } catch {
        // OKX is optional per symbol.
      }
    })
  );

  const matrix: Record<string, Record<string, number | null>> = {};
  for (const row of rows) {
    const asset = row.base.toUpperCase();
    matrix[asset] = {
      Binance: Number((row.lastFundingRate * 100).toFixed(4)),
      OKX: okxRates.get(row.base) ?? null,
      Bybit: bybitRates.get(row.symbol) ?? null
    };
  }

  const data = {
    source: "Binance + OKX + Bybit",
    updatedAt: Date.now(),
    matrix
  };
  fundingMatrixCache.set("all", { at: Date.now(), data });
  return json(data);
}

async function getOkxInstruments(): Promise<Map<string, OkxInstrument>> {
  if (
    okxInstrumentsCache &&
    Date.now() - okxInstrumentsCache.at < OKX_INSTRUMENTS_TTL_MS
  ) {
    return okxInstrumentsCache.data;
  }

  const response = await fetch(
    "https://www.okx.com/api/v5/public/instruments?instType=SWAP",
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }
  );
  if (!response.ok) {
    throw new Error(`OKX instruments ${response.status}`);
  }

  const payload = (await response.json()) as {
    data?: Array<Record<string, unknown>>;
  };
  const instruments = new Map<string, OkxInstrument>();
  for (const item of payload.data ?? []) {
    const family = String(item.instFamily ?? "");
    if (!family) continue;
    instruments.set(family, {
      ctVal: Number(item.ctVal ?? 0),
      ctValCcy: String(item.ctValCcy ?? "")
    });
  }

  okxInstrumentsCache = { at: Date.now(), data: instruments };
  return instruments;
}

async function fetchOkxLiquidationPage(
  family: string,
  after?: number
): Promise<Array<Record<string, unknown>>> {
  const url =
    "https://www.okx.com/api/v5/public/liquidation-orders" +
    `?instType=SWAP&uly=${encodeURIComponent(family)}&state=filled` +
    (after ? `&after=${after}` : "");
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) {
    throw new Error(`OKX liquidations ${response.status}`);
  }
  const payload = (await response.json()) as {
    data?: Array<{ details?: Array<Record<string, unknown>> }>;
  };
  return payload.data?.[0]?.details ?? [];
}

interface LiquidationRow {
  id: string;
  symbol: string;
  base: string;
  side: "long" | "short";
  price: number;
  sizeUsd: number;
  time: number;
  exchange: string;
}

interface LiquidationExchangeBreakdown {
  exchange: string;
  totalUsd: number;
  longUsd: number;
  shortUsd: number;
  count: number;
}

interface LiquidationTotals {
  totalUsd: number;
  longUsd: number;
  shortUsd: number;
  count: number;
  topSymbols: Array<{
    symbol: string;
    base: string;
    totalUsd: number;
    longUsd: number;
    shortUsd: number;
    count: number;
  }>;
  exchanges: LiquidationExchangeBreakdown[];
}

const liquidationEvents = new Map<string, LiquidationRow>();
let liquidationLastRefresh = 0;
let liquidationRefreshPromise: Promise<void> | null = null;
let liquidationStreamsStarted = false;

function rememberLiquidation(row: LiquidationRow): void {
  liquidationEvents.set(row.id, row);
}

function pruneLiquidations(now = Date.now()): void {
  const cutoff = now - LIQUIDATION_KEEP_MS;
  for (const [id, row] of liquidationEvents) {
    if (row.time < cutoff) liquidationEvents.delete(id);
  }
}

async function fetchOkxLiquidations(): Promise<LiquidationRow[]> {
  const instruments = await getOkxInstruments();
  const events: LiquidationRow[] = [];

  await Promise.all(
    LIQUIDATION_SYMBOLS.map(async (family) => {
      let after: number | undefined;
      for (let page = 0; page < LIQUIDATION_PAGES; page += 1) {
        const details = await fetchOkxLiquidationPage(family, after).catch(
          () => []
        );
        if (details.length === 0) break;

        let oldest = Number.POSITIVE_INFINITY;
        for (const detail of details) {
          const time = Number(detail.time ?? 0);
          const price = Number(detail.bkPx ?? 0);
          const contracts = Number(detail.sz ?? 0);
          if (
            !Number.isFinite(time) ||
            !Number.isFinite(price) ||
            !Number.isFinite(contracts) ||
            time <= 0 ||
            price <= 0
          ) {
            continue;
          }

          oldest = Math.min(oldest, time);
          const instrument = instruments.get(family);
          const ctVal = instrument?.ctVal ?? 0;
          const ctValCcy = instrument?.ctValCcy ?? "";
          const sizeUsd =
            ctValCcy === "USDT"
              ? contracts * ctVal
              : contracts * ctVal * price;
          const positionSide = String(detail.posSide ?? "");
          const side: "long" | "short" =
            positionSide === "short" || detail.side === "buy"
              ? "short"
              : "long";
          const symbol = family.replace("-", "");
          events.push({
            id: `okx:${family}:${time}:${price}:${contracts}:${side}`,
            symbol,
            base: symbol.replace(/USDT$/, ""),
            side,
            price,
            sizeUsd,
            time,
            exchange: "OKX"
          });
        }

        if (!Number.isFinite(oldest)) break;
        after = oldest;
      }
    })
  );

  return events;
}

let gateContractsCache: { at: number; data: Map<string, number> } | null = null;

async function getGateContractMultipliers(): Promise<Map<string, number>> {
  if (
    gateContractsCache &&
    Date.now() - gateContractsCache.at < GATE_CONTRACTS_TTL_MS
  ) {
    return gateContractsCache.data;
  }

  const response = await fetch(
    "https://api.gateio.ws/api/v4/futures/usdt/contracts",
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }
  );
  if (!response.ok) throw new Error(`Gate contracts ${response.status}`);

  const payload = (await response.json()) as Array<Record<string, unknown>>;
  const multipliers = new Map<string, number>();
  for (const item of payload) {
    const name = String(item.name ?? "");
    const multiplier = Number(item.quanto_multiplier ?? 0);
    if (name && multiplier > 0) multipliers.set(name, multiplier);
  }

  gateContractsCache = { at: Date.now(), data: multipliers };
  return multipliers;
}

async function fetchGateLiquidations(): Promise<LiquidationRow[]> {
  const response = await fetch(
    "https://api.gateio.ws/api/v4/futures/usdt/liq_orders?limit=1000",
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) }
  );
  if (!response.ok) throw new Error(`Gate liquidations ${response.status}`);

  const payload = (await response.json()) as Array<Record<string, unknown>>;
  if (!Array.isArray(payload)) return [];
  const multipliers = await getGateContractMultipliers().catch(
    () => new Map<string, number>()
  );

  const events: LiquidationRow[] = [];
  for (const item of payload) {
    const contract = String(item.contract ?? "");
    const base = contract.replace(/_USDT$/, "");
    const price = Number(item.fill_price ?? 0);
    const contracts = Math.abs(Number(item.size ?? 0));
    const orderSize = Number(item.order_size ?? NaN);
    const multiplier = multipliers.get(contract) ?? 0;
    const timeSeconds = Number(item.time ?? 0);
    if (!base || !Number.isFinite(price) || price <= 0 || contracts <= 0) {
      continue;
    }
    const time = timeSeconds * 1000;
    const sizeUsd = contracts * (multiplier > 0 ? multiplier : 0.0001) * price;
    const side: "long" | "short" = Number.isFinite(orderSize)
      ? orderSize < 0
        ? "long"
        : "short"
      : Number(item.size ?? 0) < 0
        ? "long"
        : "short";
    events.push({
      id: `gate:${contract}:${time}:${contracts}:${side}`,
      symbol: `${base}USDT`,
      base,
      side,
      price,
      sizeUsd,
      time,
      exchange: "Gate"
    });
  }
  return events;
}

async function fetchBitgetLiquidations(): Promise<LiquidationRow[]> {
  const events: LiquidationRow[] = [];
  const now = Date.now();
  let cursor: string | undefined;

  for (let page = 0; page < BITGET_LIQUIDATION_PAGES; page += 1) {
    const url =
      "https://api.bitget.com/api/v3/market/liquidations" +
      `?category=USDT-FUTURES&limit=100${cursor ? `&cursor=${cursor}` : ""}`;
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000)
    }).catch(() => null);
    if (!response || !response.ok) break;

    const payload = (await response.json()) as {
      code?: string;
      data?: {
        list?: Array<Record<string, unknown>>;
        cursor?: string;
      };
    };
    const list = payload.data?.list ?? [];
    if (list.length === 0) break;

    let oldest = Number.POSITIVE_INFINITY;
    for (const item of list) {
      const symbol = String(item.symbol ?? "");
      const base = symbol.replace(/USDT$/, "");
      const price = Number(item.price ?? 0);
      const amount = Number(item.amount ?? 0);
      const time = Number(item.ts ?? 0);
      if (!base || !Number.isFinite(price) || price <= 0 || amount <= 0) {
        continue;
      }
      oldest = Math.min(oldest, time);
      const side: "long" | "short" =
        String(item.side ?? "").toLowerCase() === "buy" ? "long" : "short";
      events.push({
        id: `bitget:${symbol}:${time}:${amount}:${side}`,
        symbol,
        base,
        side,
        price,
        sizeUsd: amount * price,
        time,
        exchange: "Bitget"
      });
    }

    const nextCursor = payload.data?.cursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
    if (Number.isFinite(oldest) && oldest < now - LIQUIDATION_KEEP_MS) break;

    await new Promise((resolve) => setTimeout(resolve, 180));
  }

  return events;
}

async function fetchHtxLiquidations(): Promise<LiquidationRow[]> {
  const events: LiquidationRow[] = [];
  const seen = new Set<string>();
  const contracts = LIQUIDATION_SYMBOLS;

  await Promise.all(
    contracts.map(async (contract) => {
      const url =
        "https://api.hbdm.com/v5/market/liquidation_orders" +
        `?contract_code=${encodeURIComponent(contract)}&limit=100`;
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000)
      }).catch(() => null);
      if (!response || !response.ok) return;

      const payload = (await response.json()) as {
        code?: number;
        data?: Array<Record<string, unknown>>;
      };
      if (payload.code !== 200) return;

      for (const item of payload.data ?? []) {
        const contractCode = String(item.contract_code ?? contract);
        const base = contractCode.split("-")[0];
        const price = Number(item.bankrupt_price ?? 0);
        const turnover = Number(item.trade_turnover ?? 0);
        const time = Number(item.liquidation_time ?? 0);
        if (!base || !Number.isFinite(price) || price <= 0 || turnover <= 0) {
          continue;
        }
        const dedupeKey = `${contractCode}:${time}:${turnover}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const positionSide = String(item.position_side ?? "").toLowerCase();
        const side: "long" | "short" =
          positionSide === "long"
            ? "long"
            : positionSide === "short"
              ? "short"
              : String(item.side ?? "").toLowerCase() === "sell"
                ? "long"
                : "short";
        events.push({
          id: `htx:${dedupeKey}:${side}`,
          symbol: `${base}USDT`,
          base,
          side,
          price,
          sizeUsd: turnover,
          time,
          exchange: "HTX"
        });
      }
    })
  );

  return events;
}

async function refreshLiquidations(): Promise<void> {
  if (liquidationRefreshPromise) return liquidationRefreshPromise;
  if (Date.now() - liquidationLastRefresh < LIQUIDATION_REFRESH_MS) return;

  liquidationRefreshPromise = (async () => {
    const results = await Promise.allSettled([
      fetchOkxLiquidations(),
      fetchGateLiquidations(),
      fetchBitgetLiquidations(),
      fetchHtxLiquidations()
    ]);
    for (const result of results) {
      if (result.status !== "fulfilled") {
        console.error("[live] liquidation source failed", result.reason);
        continue;
      }
      for (const row of result.value) rememberLiquidation(row);
    }
    pruneLiquidations();
    liquidationLastRefresh = Date.now();
  })().finally(() => {
    liquidationRefreshPromise = null;
  });

  return liquidationRefreshPromise;
}

function startLiquidationStreams(): void {
  if (liquidationStreamsStarted) return;
  liquidationStreamsStarted = true;

  connectBinanceLiquidations();
  connectBybitLiquidations();
}

function connectBinanceLiquidations(): void {
  let closed = false;
  const ws = new WebSocket(
    "wss://fstream.binance.com/stream?streams=!forceOrder@arr"
  );

  ws.addEventListener("message", (message) => {
    try {
      const payload = JSON.parse(String(message.data));
      const order = payload?.data?.o ?? payload?.o;
      const eventType = payload?.data?.e ?? payload?.e;
      if (eventType !== "forceOrder" || !order) return;
      const symbol = String(order.s ?? "");
      const base = symbol.replace(/USDT$/, "");
      const price = Number(order.ap ?? order.p ?? 0);
      const quantity = Number(order.q ?? 0);
      const time = Number(order.T ?? payload?.data?.E ?? Date.now());
      if (!base || price <= 0 || quantity <= 0) return;
      const side: "long" | "short" =
        String(order.S ?? "").toUpperCase() === "SELL" ? "long" : "short";
      rememberLiquidation({
        id: `binance:${symbol}:${time}:${quantity}:${side}`,
        symbol,
        base,
        side,
        price,
        sizeUsd: price * quantity,
        time,
        exchange: "Binance"
      });
    } catch {
      /* ignore malformed frames */
    }
  });

  ws.addEventListener("error", () => {
    /* reconnect on close */
  });
  ws.addEventListener("close", () => {
    if (closed) return;
    setTimeout(connectBinanceLiquidations, 5_000);
  });
  // Mark this socket as abandoned if the process shuts down.
  process.once("beforeExit", () => {
    closed = true;
    try {
      ws.close();
    } catch {
      /* noop */
    }
  });
}

function connectBybitLiquidations(): void {
  const ws = new WebSocket("wss://stream.bybit.com/v5/public/linear");
  let ping: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    if (ping) clearInterval(ping);
    ping = null;
  };

  ws.addEventListener("open", () => {
    ws.send(
      JSON.stringify({
        op: "subscribe",
        args: LIQUIDATION_STREAM_SYMBOLS.map(
          (symbol) => `allLiquidation.${symbol}`
        )
      })
    );
    ping = setInterval(() => {
      try {
        ws.send(JSON.stringify({ op: "ping" }));
      } catch {
        /* noop */
      }
    }, 20_000);
  });

  ws.addEventListener("message", (message) => {
    try {
      const payload = JSON.parse(String(message.data));
      if (!String(payload?.topic ?? "").startsWith("allLiquidation.")) return;
      for (const item of payload.data ?? []) {
        const symbol = String(item.s ?? "");
        const base = symbol.replace(/USDT$/, "");
        const price = Number(item.p ?? 0);
        const quantity = Number(item.v ?? 0);
        const time = Number(item.T ?? payload.ts ?? Date.now());
        if (!base || price <= 0 || quantity <= 0) continue;
        const side: "long" | "short" =
          String(item.S ?? "").toLowerCase() === "buy" ? "long" : "short";
        rememberLiquidation({
          id: `bybit:${symbol}:${time}:${quantity}:${side}`,
          symbol,
          base,
          side,
          price,
          sizeUsd: price * quantity,
          time,
          exchange: "Bybit"
        });
      }
    } catch {
      /* ignore malformed frames */
    }
  });

  ws.addEventListener("close", () => {
    cleanup();
    if (!closed) setTimeout(connectBybitLiquidations, 5_000);
  });
  ws.addEventListener("error", cleanup);
  process.once("beforeExit", () => {
    closed = true;
    cleanup();
    try {
      ws.close();
    } catch {
      /* noop */
    }
  });
}

function summarizeLiquidations(rows: LiquidationRow[]): LiquidationTotals {
  let longUsd = 0;
  let shortUsd = 0;
  const symbolGroups = new Map<
    string,
    {
      symbol: string;
      base: string;
      totalUsd: number;
      longUsd: number;
      shortUsd: number;
      count: number;
    }
  >();
  const exchangeGroups = new Map<string, LiquidationExchangeBreakdown>();

  for (const event of rows) {
    if (event.side === "long") longUsd += event.sizeUsd;
    else shortUsd += event.sizeUsd;

    const symbolGroup = symbolGroups.get(event.symbol) ?? {
      symbol: event.symbol,
      base: event.base,
      totalUsd: 0,
      longUsd: 0,
      shortUsd: 0,
      count: 0
    };
    symbolGroup.totalUsd += event.sizeUsd;
    symbolGroup.count += 1;
    if (event.side === "long") symbolGroup.longUsd += event.sizeUsd;
    else symbolGroup.shortUsd += event.sizeUsd;
    symbolGroups.set(event.symbol, symbolGroup);

    const exchangeGroup = exchangeGroups.get(event.exchange) ?? {
      exchange: event.exchange,
      totalUsd: 0,
      longUsd: 0,
      shortUsd: 0,
      count: 0
    };
    exchangeGroup.totalUsd += event.sizeUsd;
    exchangeGroup.count += 1;
    if (event.side === "long") exchangeGroup.longUsd += event.sizeUsd;
    else exchangeGroup.shortUsd += event.sizeUsd;
    exchangeGroups.set(event.exchange, exchangeGroup);
  }

  return {
    totalUsd: longUsd + shortUsd,
    longUsd,
    shortUsd,
    count: rows.length,
    topSymbols: [...symbolGroups.values()]
      .sort((a, b) => b.totalUsd - a.totalUsd)
      .slice(0, 48),
    exchanges: [...exchangeGroups.values()].sort(
      (a, b) => b.totalUsd - a.totalUsd
    )
  };
}

function buildLiquidationsPayload(): Record<string, unknown> {
  const now = Date.now();
  pruneLiquidations(now);
  const all = [...liquidationEvents.values()];

  const rawWindows = {
    h1: summarizeLiquidations(all.filter((event) => event.time >= now - 3_600_000)),
    h4: summarizeLiquidations(all.filter((event) => event.time >= now - 4 * 3_600_000)),
    h12: summarizeLiquidations(all.filter((event) => event.time >= now - 12 * 3_600_000)),
    h24: summarizeLiquidations(all.filter((event) => event.time >= now - 24 * 3_600_000))
  };
  const keepMajors = (window: LiquidationTotals): LiquidationTotals => ({
    ...window,
    topSymbols: window.topSymbols
      .filter((item) => LIQUIDATION_MAJOR_SYMBOLS.has(item.base))
      .slice(0, 12)
  });
  const windows = {
    h1: keepMajors(rawWindows.h1),
    h4: keepMajors(rawWindows.h4),
    h12: keepMajors(rawWindows.h12),
    h24: keepMajors(rawWindows.h24)
  };

  // Every selectable asset has its own per-window totals and exchange split.
  const symbolBases = [...new Set(all.map((event) => event.base))]
    .filter((base) => LIQUIDATION_MAJOR_SYMBOLS.has(base))
    .map((base) => {
      const rows = all.filter((event) => event.base === base);
      const total = rows.reduce((sum, event) => sum + event.sizeUsd, 0);
      return { base, total };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 24)
    .map((item) => item.base);

  const bySymbol: Record<string, unknown> = {};
  for (const base of symbolBases) {
    const rows = all.filter((event) => event.base === base);
    bySymbol[base] = {
      symbol: `${base}USDT`,
      base,
      windows: {
        h1: summarizeLiquidations(rows.filter((event) => event.time >= now - 3_600_000)),
        h4: summarizeLiquidations(rows.filter((event) => event.time >= now - 4 * 3_600_000)),
        h12: summarizeLiquidations(rows.filter((event) => event.time >= now - 12 * 3_600_000)),
        h24: summarizeLiquidations(rows.filter((event) => event.time >= now - 24 * 3_600_000))
      }
    };
  }

  const buckets = new Map<
    number,
    { time: number; longUsd: number; shortUsd: number; totalUsd: number }
  >();
  for (const event of all) {
    const bucket = Math.floor(event.time / 3_600_000) * 3_600_000;
    const entry =
      buckets.get(bucket) ??
      { time: bucket, longUsd: 0, shortUsd: 0, totalUsd: 0 };
    if (event.side === "long") entry.longUsd += event.sizeUsd;
    else entry.shortUsd += event.sizeUsd;
    entry.totalUsd += event.sizeUsd;
    buckets.set(bucket, entry);
  }
  const series = [...buckets.values()]
    .sort((a, b) => a.time - b.time)
    .slice(-24);

  const recent = [...all]
    .filter((event) => LIQUIDATION_MAJOR_SYMBOLS.has(event.base))
    .sort((a, b) => b.time - a.time)
    .slice(0, 100);
  const largest = all.reduce<LiquidationRow | null>(
    (max, event) =>
      !LIQUIDATION_MAJOR_SYMBOLS.has(event.base)
        ? max
        : !max || event.sizeUsd > max.sizeUsd
          ? event
          : max,
    null
  );
  const oldest = all.length ? Math.min(...all.map((event) => event.time)) : null;
  const newest = all.length ? Math.max(...all.map((event) => event.time)) : null;
  const exchanges = [
    ...new Set(all.map((event) => event.exchange))
  ].sort();

  return {
    source: exchanges.length ? exchanges.join(" + ") : "—",
    updatedAt: now,
    coverage: {
      oldest,
      newest,
      hours:
        oldest && newest ? Math.max(0, (newest - oldest) / 3_600_000) : 0,
      symbols: symbolBases.length
    },
    windows,
    bySymbol,
    symbols: symbolBases,
    series,
    largest,
    recent,
    topSymbols: windows.h24.topSymbols
  };
}

async function liquidationsResponse(): Promise<Response> {
  const cached = liquidationCache.get("all");
  if (cached && Date.now() - cached.at < LIQUIDATION_TTL_MS) {
    return json(cached.data);
  }

  try {
    await refreshLiquidations();
    const data = buildLiquidationsPayload();
    liquidationCache.set("all", { at: Date.now(), data });
    return json(data);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      502
    );
  }
}

const rtHandler = createSubscriptionsHandler(gateway, {
  basePath: "/rt",
  cors: true,
});

/**
 * UDF is what the TradingView Charting Library in the Maximus Arena client
 * expects. It only needs history/config; live bars arrive over SSE below.
 */
const udfProvider = new BinanceProvider({ maxBars: 20_000 });
const udfHandler = createUdfHandler(udfProvider, {
  basePath: "/udf",
  cors: true,
});

const dist = new URL("./live-terminal/dist/", import.meta.url);

function safeRelative(pathname: string): string | null {
  try {
    const raw = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    if (!raw || raw.includes("..") || raw.startsWith("/")) return null;
    return raw;
  } catch {
    return null;
  }
}

async function staticResponse(pathname: string): Promise<Response> {
  const rel = safeRelative(pathname);
  if (rel) {
    const file = Bun.file(new URL(rel, dist));
    if (await file.exists()) {
      return new Response(file, {
        headers: { "content-type": file.type || "application/octet-stream" },
      });
    }
  }

  const index = Bun.file(new URL("index.html", dist));
  if (await index.exists()) {
    return new Response(index, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  return new Response(
    "Demo is not built yet. Run `bun run example:live:build` first.",
    {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    },
  );
}

const regimeCollector = new RegimeCollector();
startLiquidationStreams();
void refreshLiquidations().catch((error) => {
  console.error("[live] initial liquidation refresh failed", error);
});
void regimeCollector.start().catch((error) => {
  console.error("[regime] collector failed to start", error);
});

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  idleTimeout: 60,
  async fetch(request) {
    const url = new URL(request.url);

    try {
      if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, OPTIONS",
            "access-control-allow-headers": "content-type",
          },
        });
      }

      if (url.pathname === "/rt" || url.pathname.startsWith("/rt/")) {
        return await rtHandler(request);
      }

      if (url.pathname === "/udf" || url.pathname.startsWith("/udf/")) {
        return await udfHandler(request);
      }

      if (url.pathname === "/api/status") {
        return json({
          ok: true,
          market: MARKET,
          upstream: hub.status,
          hub: hub.stats(),
          gateway: gateway.stats(),
          now: Date.now(),
        });
      }

      if (url.pathname === "/api/history") {
        return await historyResponse(url);
      }

      if (url.pathname === "/api/ticker") {
        return await tickerResponse(url);
      }

      if (url.pathname === "/api/funding") {
        return await fundingResponse();
      }

      if (url.pathname === "/api/funding-matrix") {
        return await fundingMatrixResponse();
      }

      if (url.pathname === "/api/liquidations") {
        return await liquidationsResponse();
      }

      if (url.pathname === "/api/regime-map") {
        const requested = url.searchParams.get("window") ?? "1h";
        if (!isRegimeWindow(requested)) {
          return json({ error: "window must be one of: 15m, 1h, 4h" }, 400);
        }
        try {
          await regimeCollector.ready();
        } catch (error) {
          return json(
            { error: error instanceof Error ? error.message : String(error) },
            503,
          );
        }
        let assets: string[] | undefined;
        const assetsParam = url.searchParams.get("assets");
        if (assetsParam !== null) {
          const parsed = [
            ...new Set(
              assetsParam
                .split(",")
                .map((asset) => asset.trim().toUpperCase())
                .filter((asset) => /^[A-Z0-9]{1,15}$/.test(asset)),
            ),
          ].slice(0, 10);
          if (parsed.length === 0) {
            return json({ error: "assets must be a comma-separated list of symbols" }, 400);
          }
          assets = parsed;
        }
        const snapshot = regimeCollector.getSnapshot(requested, assets);
        if (snapshot.points.length === 0 && !assets) {
          return json(
            {
              error: "Regime data is warming up: no comparable points yet",
              ...snapshot,
            },
            503,
          );
        }
        return json(snapshot);
      }

      return await staticResponse(url.pathname);
    } catch (error) {
      console.error("[live] request failed", error);
      return json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  },
});

async function shutdown(): Promise<void> {
  console.log("\nshutting down...");
  regimeCollector.stop();
  await hub.stop();
  await gateway.stop();
  await server.stop(true);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

void ensureUpstream().catch(() => undefined);

console.log(`Live terminal: http://localhost:${PORT}`);
console.log(`Status:        http://localhost:${PORT}/api/status`);
console.log(
  `History:       http://localhost:${PORT}/api/history?symbol=BTCUSDT&interval=1m&limit=500`,
);
console.log(
  `Ticker:        http://localhost:${PORT}/api/ticker?symbols=BTCUSDT,ETHUSDT`,
);
console.log(`Funding:       http://localhost:${PORT}/api/funding`);
console.log(`Funding matrix:http://localhost:${PORT}/api/funding-matrix`);
console.log(`Liquidations:  http://localhost:${PORT}/api/liquidations`);
console.log(`Regime map:    http://localhost:${PORT}/api/regime-map?window=1h`);
console.log(`SSE gateway:   http://localhost:${PORT}/rt`);
console.log(`UDF datafeed:  http://localhost:${PORT}/udf`);
console.log("");
console.log(`Market: Binance ${MARKET} (public market data)`);
console.log("Dev:  bun run example:live   (Vite proxies /rt and /api here)");
console.log("Prod: bun run example:live:build && bun run example:live-server");
