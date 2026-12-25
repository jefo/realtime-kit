import { z } from "zod";
import type { PromptOptions, ToolSpec } from "@openuidev/lang-core";

/**
 * The single source of truth for the terminal's generative UI:
 * Zod prop schemas for the Svelte components, tool contracts and prompt
 * options. The browser turns this into a `@openuidev/svelte-lang` library;
 * the Bun server turns it into the system prompt for the model.
 * Keep this file free of Svelte and DOM imports so both sides can read it.
 */

// ---------------------------------------------------------------------------
// Data shapes (also the output of the Query tools)
// ---------------------------------------------------------------------------

export const FundingRowSchema = z.object({
  symbol: z.string(),
  base: z.string(),
  priceUsd: z.number(),
  change24hPercent: z.number(),
  fundingPercent: z.number(),
  annualizedPercent: z.number(),
  nextFundingAt: z.number(),
  volume24hUsd: z.number(),
});

export const FundingMatrixRowSchema = z.object({
  asset: z.string(),
  binance: z.number().nullable(),
  okx: z.number().nullable(),
  bybit: z.number().nullable(),
  spreadPercent: z.number().nullable(),
});

export const RegimeWindowSchema = z.enum(["15m", "1h", "4h"]);

export const RegimeNameSchema = z.enum([
  "new_longs",
  "short_squeeze",
  "new_shorts",
  "long_flush",
]);

export const RegimePointSchema = z.object({
  asset: z.string(),
  symbol: z.string(),
  priceUsd: z.number(),
  priceChangePercent: z.number(),
  oiUsd: z.number(),
  oiChangeUsd: z.number(),
  oiChangePercent: z.number(),
  fundingAprPercent: z.number().nullable(),
  volume24hUsd: z.number(),
  regime: RegimeNameSchema,
  venueCount: z.number(),
});

export const RegimeCountsSchema = z.object({
  new_longs: z.number(),
  short_squeeze: z.number(),
  new_shorts: z.number(),
  long_flush: z.number(),
});

export const RegimeCoverageSchema = z.object({
  binance: z.number(),
  bybit: z.number(),
  okx: z.number(),
  hyperliquid: z.number(),
});

export const LiquidationPointSchema = z.object({
  time: z.number(),
  longUsd: z.number(),
  shortUsd: z.number(),
  totalUsd: z.number(),
});

export const LiquidationSymbolSchema = z.object({
  symbol: z.string(),
  base: z.string(),
  totalUsd: z.number(),
  longUsd: z.number(),
  shortUsd: z.number(),
  count: z.number(),
});

export const LiquidationEventSchema = z.object({
  time: z.number(),
  exchange: z.string(),
  symbol: z.string(),
  side: z.enum(["long", "short"]),
  price: z.number(),
  sizeUsd: z.number(),
});

export type FundingRow = z.infer<typeof FundingRowSchema>;
export type FundingMatrixRow = z.infer<typeof FundingMatrixRowSchema>;
export type RegimePoint = z.infer<typeof RegimePointSchema>;
export type RegimeName = z.infer<typeof RegimeNameSchema>;
export type RegimeWindowName = z.infer<typeof RegimeWindowSchema>;

export const REGIME_LABELS: Record<RegimeName, string> = {
  new_longs: "New longs",
  short_squeeze: "Short squeeze",
  new_shorts: "New shorts",
  long_flush: "Long flush",
};
export type LiquidationPoint = z.infer<typeof LiquidationPointSchema>;
export type LiquidationSymbol = z.infer<typeof LiquidationSymbolSchema>;
export type LiquidationEvent = z.infer<typeof LiquidationEventSchema>;

// ---------------------------------------------------------------------------
// Component contracts
// ---------------------------------------------------------------------------

export const NoteSchema = z.object({
  text: z.string(),
});

export const MetricSchema = z.object({
  label: z.string(),
  value: z.union([z.number(), z.string()]),
  format: z.enum(["usd_compact", "usd", "percent", "number", "text"]).optional(),
  hint: z.string().optional(),
});

export const FundingTableSchema = z.object({
  rows: z.array(FundingRowSchema),
  title: z.string().optional(),
});

export const FundingMatrixTableSchema = z.object({
  rows: z.array(FundingMatrixRowSchema),
  title: z.string().optional(),
});

export const LiquidationChartSchema = z.object({
  series: z.array(LiquidationPointSchema),
  title: z.string().optional(),
});

export const LiquidationTableSchema = z.object({
  rows: z.array(LiquidationEventSchema),
  title: z.string().optional(),
});

export const LiquidationSymbolsSchema = z.object({
  rows: z.array(LiquidationSymbolSchema),
  title: z.string().optional(),
});

export const RegimeScatterSchema = z.object({
  points: z.array(RegimePointSchema),
  title: z.string().optional(),
  highlight: RegimeNameSchema.optional(),
});

export const RegimeTableSchema = z.object({
  rows: z.array(RegimePointSchema),
  title: z.string().optional(),
});

/** Container children are element references; renderers walk them with renderNode. */
export const RowSchema = z.object({
  children: z.array(z.unknown()),
});

export const DashboardSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  children: z.array(z.unknown()),
});

export const componentContracts = {
  Note: {
    props: NoteSchema,
    description:
      "One short analyst sentence shown as a callout. Plain text only, no markdown.",
  },
  Metric: {
    props: MetricSchema,
    description:
      "A single KPI tile. value is a number or short text. format controls rendering: 'usd_compact' ($1.2B), 'usd' ($87,412.50), 'percent' (+1.25%), 'number' (1,234.5), 'text' (as-is). hint is a short muted note under the value (units, window, scope).",
  },
  FundingTable: {
    props: FundingTableSchema,
    description:
      "Sortable table of perpetual funding. Pass funding.rows from Query('get_funding'): symbol, price, 24h change, funding rate, annualized funding, next funding countdown, 24h volume. title is an optional caption.",
  },
  FundingMatrixTable: {
    props: FundingMatrixTableSchema,
    description:
      "Funding comparison across venues. Pass rows from Query('get_funding_matrix'): asset, binance / okx / bybit 8h funding percent (null when missing) and spreadPercent = max − min. title is an optional caption.",
  },
  LiquidationChart: {
    props: LiquidationChartSchema,
    description:
      "Stacked hourly bar chart of liquidations (long vs short notional, USD). Pass liq.series from Query('get_liquidations'). title is an optional caption.",
  },
  LiquidationTable: {
    props: LiquidationTableSchema,
    description:
      "Table of individual liquidation events: time, exchange, symbol, side (long/short), price, notional USD. Pass liq.recent from Query('get_liquidations'). title is an optional caption.",
  },
  LiquidationSymbols: {
    props: LiquidationSymbolsSchema,
    description:
      "Table of liquidations grouped by asset with long/short split and long share. Pass liq.topSymbols from Query('get_liquidations'). title is an optional caption.",
  },
  RegimeScatter: {
    props: RegimeScatterSchema,
    description:
      "Bubble map of the OI × price regime: X = price change percent (right = up), Y = open-interest change percent (up = positive), bubble size = 24h volume, colour = annualized funding APR. Quadrants: new_longs (price up, OI up), short_squeeze (price up, OI down — bottom-right), new_shorts (price down, OI up), long_flush (price down, OI down). Pass the unfiltered regime.points from Query('get_regime_map'). title is an optional caption; highlight is an optional regime name that dims the other quadrants and labels the leaders.",
  },
  RegimeTable: {
    props: RegimeTableSchema,
    description:
      "Sortable table of regime points: asset, price change, OI change, aggregated OI, funding APR, 24h volume and regime tag. Pass any subset of points, e.g. the filtered + sorted quadrant list. title is an optional caption.",
  },
  Row: {
    props: RowSchema,
    description:
      "Horizontal responsive group of Metric tiles. Children must be Metric (or Note) components.",
  },
  Dashboard: {
    props: DashboardSchema,
    description:
      "Root component: the whole answer as a panel with a title, an optional subtitle and vertically stacked block children.",
  },
} as const;

// ---------------------------------------------------------------------------
// Query tools (executed in the browser by the tool provider)
// ---------------------------------------------------------------------------

export const toolSchemas = {
  get_funding: {
    name: "get_funding",
    description:
      "Live Binance USD-M perpetual funding for top-volume USDT pairs. fundingPercent is the current 8h rate in percent (0.0100 means 0.0100%); annualizedPercent is fundingPercent × 3 × 365; change24hPercent is the 24h price change in percent; nextFundingAt is epoch milliseconds; volume24hUsd is 24h quote volume. sort: 'volume_desc' (default), 'funding_desc' (highest funding first) or 'funding_asc'. limit: 1-25.",
    inputSchema: {
      type: "object",
      properties: {
        sort: { type: "string", enum: ["volume_desc", "funding_desc", "funding_asc"] },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        updatedAt: { type: "number" },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              symbol: { type: "string" },
              base: { type: "string" },
              priceUsd: { type: "number" },
              change24hPercent: { type: "number" },
              fundingPercent: { type: "number" },
              annualizedPercent: { type: "number" },
              nextFundingAt: { type: "number" },
              volume24hUsd: { type: "number" },
            },
          },
        },
      },
    },
  },
  get_funding_matrix: {
    name: "get_funding_matrix",
    description:
      "Compare current 8h funding percent for the same assets on Binance, OKX and Bybit. Each row: asset, binance, okx, bybit (percent per 8h, null when unavailable) and spreadPercent = highest venue minus lowest venue. sort: 'spread_desc' (default), 'binance_desc' or 'asset_asc'. limit: 1-25.",
    inputSchema: {
      type: "object",
      properties: {
        sort: { type: "string", enum: ["spread_desc", "binance_desc", "asset_asc"] },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        updatedAt: { type: "number" },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              asset: { type: "string" },
              binance: { type: ["number", "null"] },
              okx: { type: ["number", "null"] },
              bybit: { type: ["number", "null"] },
              spreadPercent: { type: ["number", "null"] },
            },
          },
        },
      },
    },
  },
  get_liquidations: {
    name: "get_liquidations",
    description:
      "Liquidations of major perpetual pairs (BTC, ETH, SOL, …) aggregated across venues for a time window: 'h1', 'h4', 'h12' or 'h24' (default 'h24'). Returns USD totals (totalUsd, longUsd, shortUsd, count), series (up to 24 hourly buckets with longUsd, shortUsd, totalUsd), topSymbols (per-asset breakdown) and recent (latest individual liquidations, up to limit). limit: 1-25.",
    inputSchema: {
      type: "object",
      properties: {
        window: { type: "string", enum: ["h1", "h4", "h12", "h24"] },
        limit: { type: "integer", minimum: 1, maximum: 25 },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        window: { type: "string" },
        source: { type: "string" },
        updatedAt: { type: "number" },
        totalUsd: { type: "number" },
        longUsd: { type: "number" },
        shortUsd: { type: "number" },
        count: { type: "number" },
        series: {
          type: "array",
          items: {
            type: "object",
            properties: {
              time: { type: "number" },
              longUsd: { type: "number" },
              shortUsd: { type: "number" },
              totalUsd: { type: "number" },
            },
          },
        },
        topSymbols: {
          type: "array",
          items: {
            type: "object",
            properties: {
              symbol: { type: "string" },
              base: { type: "string" },
              totalUsd: { type: "number" },
              longUsd: { type: "number" },
              shortUsd: { type: "number" },
              count: { type: "number" },
            },
          },
        },
        recent: {
          type: "array",
          items: {
            type: "object",
            properties: {
              time: { type: "number" },
              exchange: { type: "string" },
              symbol: { type: "string" },
              side: { type: "string", enum: ["long", "short"] },
              price: { type: "number" },
              sizeUsd: { type: "number" },
            },
          },
        },
      },
    },
  },
  get_regime_map: {
    name: "get_regime_map",
    description:
      "Open-interest × price regime map for the top-volume Binance USD-M perpetuals (about 50 assets). For each asset over the chosen lookback window: priceChangePercent is the % change in Binance mark price; oiChangePercent is the % change in open interest in USD aggregated across Binance, Bybit, OKX and (once collected) Hyperliquid, using the same venues at both ends; fundingAprPercent is the open-interest-weighted annualized funding %; volume24hUsd is Binance 24h quote volume. regime is the quadrant: 'new_longs' (price up, OI up), 'short_squeeze' (price up, OI down), 'new_shorts' (price down, OI up), 'long_flush' (price down, OI down). Also returns counts per quadrant and venue coverage (how many assets include each venue). window is '15m', '1h' (default) or '4h'; points are sorted by 24h volume descending. Optional assets: ['BTC','ETH','SOL'] restricts points, counts and coverage to those symbols (use it for a watchlist).",
    inputSchema: {
      type: "object",
      properties: {
        window: { type: "string", enum: ["15m", "1h", "4h"] },
        assets: {
          type: "array",
          items: { type: "string" },
          description: "Optional asset symbols to filter by, e.g. ['BTC','ETH','SOL'].",
        },
      },
    },
    outputSchema: {
      type: "object",
      properties: {
        window: { type: "string" },
        generatedAt: { type: "number" },
        thenTs: { type: "number" },
        counts: {
          type: "object",
          properties: {
            new_longs: { type: "number" },
            short_squeeze: { type: "number" },
            new_shorts: { type: "number" },
            long_flush: { type: "number" },
          },
        },
        coverage: {
          type: "object",
          properties: {
            binance: { type: "number" },
            bybit: { type: "number" },
            okx: { type: "number" },
            hyperliquid: { type: "number" },
          },
        },
        points: {
          type: "array",
          items: {
            type: "object",
            properties: {
              asset: { type: "string" },
              symbol: { type: "string" },
              priceUsd: { type: "number" },
              priceChangePercent: { type: "number" },
              oiUsd: { type: "number" },
              oiChangeUsd: { type: "number" },
              oiChangePercent: { type: "number" },
              fundingAprPercent: { type: ["number", "null"] },
              volume24hUsd: { type: "number" },
              regime: { type: "string", enum: ["new_longs", "short_squeeze", "new_shorts", "long_flush"] },
              venueCount: { type: "number" },
            },
          },
        },
      },
    },
  },
} satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof toolSchemas;

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

const PREAMBLE = `You are a crypto-derivatives analyst embedded in a real-time trading terminal. You answer ONLY with an OpenUI Lang program composed from the components in this library. Use the Query() tools for every market number: never type market values as literals. Keep answers tight and terminal-dense: a Dashboard with at most four Metrics, the data view(s) that answer the question, and an optional one-sentence Note.`;

const TOOL_EXAMPLES = [
  `root = Dashboard("Binance USD-M funding", "Highest funding among top-volume perpetual pairs", [kpis, table, note])
funding = Query("get_funding", { sort: "funding_desc", limit: 8 }, { rows: [] }, 15)
kpis = Row([k1, k2, k3])
k1 = Metric("Highest funding (8h)", @Max(funding.rows.fundingPercent), "percent", "Top-volume pairs")
k2 = Metric("Annualized at peak", @Max(funding.rows.annualizedPercent), "percent", "3 × 365 compounding")
k3 = Metric("Pairs shown", @Count(funding.rows), "number", "Sorted by funding, descending")
table = FundingTable(funding.rows, "Funding rates")
note = Note("Positive funding means longs pay shorts; the table is sorted by the current 8h rate.")`,
  `root = Dashboard("Funding across venues", "Binance vs OKX vs Bybit, 8h funding in percent", [kpis, matrix, note])
funding = Query("get_funding_matrix", { sort: "spread_desc", limit: 8 }, { rows: [] }, 20)
kpis = Row([k1, k2])
k1 = Metric("Widest spread", @Max(funding.rows.spreadPercent), "percent", "Highest venue minus lowest")
k2 = Metric("Assets compared", @Count(funding.rows), "number", "Sorted by spread, descending")
matrix = FundingMatrixTable(funding.rows, "Funding matrix")
note = Note("Spread is the highest venue's 8h funding minus the lowest; null means that venue did not report a rate.")`,
  `root = Dashboard("Liquidations, last 24 hours", "Major perpetual pairs across venues", [kpis, chart, symbols, recent, note])
liq = Query("get_liquidations", { window: "h24", limit: 10 }, { totalUsd: 0, longUsd: 0, shortUsd: 0, series: [], topSymbols: [], recent: [] }, 30)
kpis = Row([k1, k2, k3])
k1 = Metric("Total liquidated", liq.totalUsd, "usd_compact", "Longs + shorts, last 24h")
k2 = Metric("Long liquidations", liq.longUsd, "usd_compact", "Leveraged longs closed")
k3 = Metric("Short liquidations", liq.shortUsd, "usd_compact", "Leveraged shorts closed")
chart = LiquidationChart(liq.series, "Hourly liquidations, long vs short")
symbols = LiquidationSymbols(liq.topSymbols, "By asset")
recent = LiquidationTable(liq.recent, "Latest liquidations")
note = Note("Long liquidations are shown in red and short liquidations in green.")`,
  `root = Dashboard("Short-squeeze radar", "Price up while open interest falls — last hour", [kpis, scatter, table, note])
regime = Query("get_regime_map", { window: "1h" }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 30)
squeezes = @Sort(@Filter(regime.points, "regime", "==", "short_squeeze"), "priceChangePercent", "desc")
kpis = Row([k1, k2, k3])
k1 = Metric("Short-squeeze candidates", @Count(squeezes), "number", "Price up, OI down, last hour")
k2 = Metric("Strongest price move", @Max(squeezes.priceChangePercent), "percent", "Among the squeeze candidates")
k3 = Metric("Universe", @Count(regime.points), "number", "Top-volume USD-M perps")
scatter = RegimeScatter(regime.points, "Open interest vs price, last hour", "short_squeeze")
table = RegimeTable(squeezes, "Short-squeeze candidates, ranked by price move")
note = Note("Short squeeze = price rising while open interest falls (bottom-right quadrant): shorts are closing, so the move lacks new long money. Bubble size is 24h volume, colour is annualized funding.")`,
  `root = Dashboard("Market regime map", "Top-volume perpetuals: price change vs open interest change, last hour", [kpis, scatter, note])
regime = Query("get_regime_map", { window: "1h" }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 30)
kpis = Row([k1, k2, k3, k4])
k1 = Metric("New longs", regime.counts.new_longs, "number", "Price up, OI up")
k2 = Metric("Short squeeze", regime.counts.short_squeeze, "number", "Price up, OI down")
k3 = Metric("New shorts", regime.counts.new_shorts, "number", "Price down, OI up")
k4 = Metric("Long flush", regime.counts.long_flush, "number", "Price down, OI down")
scatter = RegimeScatter(regime.points, "Open interest vs price, last hour")
note = Note("Each bubble is one asset; the quadrants separate fresh longs, short covering, fresh shorts and long liquidations.")`,
  `root = Dashboard("Where new longs are building", "Price up and open interest up over the last 4 hours", [kpis, scatter, table])
regime = Query("get_regime_map", { window: "4h" }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 60)
longs = @Sort(@Filter(regime.points, "regime", "==", "new_longs"), "oiChangePercent", "desc")
kpis = Row([k1, k2, k3])
k1 = Metric("New-long candidates", @Count(longs), "number", "Price up, OI up, 4h")
k2 = Metric("Largest OI build", @Max(longs.oiChangePercent), "percent", "Among new-long candidates")
k3 = Metric("Quadrant OI", @Sum(longs.oiUsd), "usd_compact", "Aggregated open interest")
scatter = RegimeScatter(regime.points, "Open interest vs price, last 4 hours", "new_longs")
table = RegimeTable(longs, "New longs, ranked by OI growth")`,
];

export const promptOptions: PromptOptions = {
  preamble: PREAMBLE,
  tools: Object.values(toolSchemas),
  toolExamples: TOOL_EXAMPLES,
  additionalRules: [
    "Every market number must come from a Query() result or be computed from it with operators and @-functions. Never write a mock, example or made-up price, funding rate or liquidation value, even if the user asks for data no tool provides — explain the gap in a Note instead.",
    "Define root first, then the statements it reaches; every statement except root must be referenced.",
    "Every block you create (Row, RegimeScatter, tables, chart, Note) must be listed in a parent's children array, including a Note written after root. Statements not reachable from root are silently dropped.",
    "Only the components in this library exist. Never use form controls, selects, buttons, tabs or extra layout cards (no FormControl, Select, SelectItem, Button, Card, Input).",
    "Regime questions: call get_regime_map once with the requested window (default '1h'). Pass the unfiltered regime.points to RegimeScatter with highlight set to the quadrant being discussed, and pass a filtered, sorted list to RegimeTable. Wording map: 'short squeeze / shorts covering / squeezing' → 'short_squeeze'; 'new longs / longs building / fresh money' → 'new_longs'; 'new shorts / shorts building' → 'new_shorts'; 'long flush / longs flushed / long liquidation' → 'long_flush'. Quadrants on the scatter: X is price change (right = up), Y is OI change (up = positive); short squeeze is bottom-right (price ↑, OI ↓).",
    "If the question cannot be answered with the tools, return a Dashboard whose only child is one Note that explains what data is missing. Do not show unrelated live widgets as a substitute.",
    "When the user names an asset, venue or time window, apply it in the Query arguments or with @Filter / @Sort so every widget — including the rows passed to a table, scatter or Note — respects that scope. If you create a filtered or sorted helper (for example 'btc' or 'focus'), pass it into a component; never leave it unused, because unreferenced statements are silently dropped.",
    "Before finishing, re-check that every statement except root is used by a component or another used statement; remove leftover helper statements instead of leaving them orphaned.",
    "Do not use markdown, code fences or prose outside the program.",
    "Funding and percentages are already in percent units: display with format 'percent', never multiply by 100 again.",
    "Use window names 'h1', 'h4', 'h12', 'h24' only for get_liquidations; use the Query tools listed above only.",
  ],
} as PromptOptions;
