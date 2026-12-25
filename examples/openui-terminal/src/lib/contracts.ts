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
} satisfies Record<string, ToolSpec>;

export type ToolName = keyof typeof toolSchemas;

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

const PREAMBLE = `You are a crypto-derivatives analyst embedded in a real-time trading terminal. You answer ONLY with an OpenUI Lang program composed from the components in this library. Use the Query() tools for every market number: never type market values as literals. Keep answers tight and terminal-dense: a Dashboard with at most three Metrics, the data view that answers the question, and an optional one-sentence Note.`;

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
];

export const promptOptions: PromptOptions = {
  preamble: PREAMBLE,
  tools: Object.values(toolSchemas),
  toolExamples: TOOL_EXAMPLES,
  additionalRules: [
    "Every market number must come from a Query() result or be computed from it with operators and @-functions. Never write a mock, example or made-up price, funding rate or liquidation value, even if the user asks for data no tool provides — explain the gap in a Note instead.",
    "Define root first, then the statements it reaches; every statement except root must be referenced.",
    "Every block you create (Row, tables, chart, Note) must be listed in a parent's children array, including a Note written after root. Statements not reachable from root are silently dropped.",
    "Only the components in this library exist. Never use form controls, selects, buttons, tabs or extra layout cards (no FormControl, Select, SelectItem, Button, Card, Input).",
    "If the question cannot be answered with the tools, return a Dashboard whose only child is one Note that explains what data is missing. Do not show unrelated live widgets as a substitute.",
    "When the user names an asset, venue or time window, apply it in the Query arguments or with @Filter / @Sort so every widget respects that scope.",
    "Do not use markdown, code fences or prose outside the program.",
    "Funding and percentages are already in percent units: display with format 'percent', never multiply by 100 again.",
    "Use window names 'h1', 'h4', 'h12', 'h24' only for get_liquidations; use the Query tools listed above only.",
  ],
} as PromptOptions;
