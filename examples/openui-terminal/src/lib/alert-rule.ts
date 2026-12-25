import { z } from "zod";

/**
 * Alert rules shared by the client (confirm card, descriptions) and the server
 * (validation, model parsing, deterministic evaluation). No DOM or Node APIs.
 */

export const ALERT_VENUES = ["binance", "okx", "bybit"] as const;
export const ALERT_REGIME_WINDOWS = ["15m", "1h", "4h"] as const;
export const ALERT_LIQUIDATION_WINDOWS = ["1h", "4h", "12h", "24h"] as const;
export const ALERT_REGIMES = [
  "new_longs",
  "short_squeeze",
  "new_shorts",
  "long_flush",
] as const;
export const NUMERIC_OPS = [">", ">=", "<", "<="] as const;

export type AlertVenue = (typeof ALERT_VENUES)[number];
export type AlertRegimeWindow = (typeof ALERT_REGIME_WINDOWS)[number];
export type AlertLiquidationWindow = (typeof ALERT_LIQUIDATION_WINDOWS)[number];
export type AlertRegime = (typeof ALERT_REGIMES)[number];
export type NumericOp = (typeof NUMERIC_OPS)[number];

const AssetSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,12}$/);
const NumericValue = z.number().finite();

const FundingRateConditionSchema = z.object({
  metric: z.literal("funding_rate"),
  asset: AssetSchema,
  venue: z.enum(ALERT_VENUES),
  op: z.enum(NUMERIC_OPS),
  value: NumericValue,
});

const FundingSpreadConditionSchema = z.object({
  metric: z.literal("funding_spread"),
  asset: AssetSchema,
  op: z.enum(NUMERIC_OPS),
  value: NumericValue,
});

const PriceChangeConditionSchema = z.object({
  metric: z.literal("price_change"),
  asset: AssetSchema,
  window: z.enum(ALERT_REGIME_WINDOWS),
  op: z.enum(NUMERIC_OPS),
  value: NumericValue,
});

const OiChangeConditionSchema = z.object({
  metric: z.literal("oi_change"),
  asset: AssetSchema,
  window: z.enum(ALERT_REGIME_WINDOWS),
  op: z.enum(NUMERIC_OPS),
  value: NumericValue,
});

const LiquidationTotalConditionSchema = z.object({
  metric: z.literal("liquidation_total"),
  asset: z.union([AssetSchema, z.literal("ALL")]),
  window: z.enum(ALERT_LIQUIDATION_WINDOWS),
  op: z.enum(NUMERIC_OPS),
  value: NumericValue,
});

const RegimeConditionSchema = z.object({
  metric: z.literal("regime"),
  asset: AssetSchema,
  window: z.enum(ALERT_REGIME_WINDOWS),
  op: z.enum(["==", "!="]),
  value: z.enum(ALERT_REGIMES),
});

export const AlertConditionSchema = z.discriminatedUnion("metric", [
  FundingRateConditionSchema,
  FundingSpreadConditionSchema,
  PriceChangeConditionSchema,
  OiChangeConditionSchema,
  LiquidationTotalConditionSchema,
  RegimeConditionSchema,
]);

export const AlertRuleSchema = z.object({
  title: z.string().trim().min(1).max(80),
  logic: z.enum(["AND", "OR"]).default("AND"),
  conditions: z.array(AlertConditionSchema).min(1).max(4),
  cooldownSec: z.number().int().min(60).max(86_400).default(1800),
});

export type AlertCondition = z.infer<typeof AlertConditionSchema>;
export type AlertRule = z.infer<typeof AlertRuleSchema>;

/** Normalized market data the evaluator checks rules against. */
export interface MarketSnapshot {
  fundingMatrix: Record<string, Partial<Record<AlertVenue, number | null>>> | null;
  liquidations: {
    windows: Record<string, { totalUsd: number }>;
    bySymbol: Record<string, { windows: Record<string, { totalUsd: number }> }>;
  } | null;
  regimes: Partial<
    Record<
      AlertRegimeWindow,
      Record<
        string,
        { priceChangePercent: number; oiChangePercent: number; regime: AlertRegime }
      >
    >
  >;
}

export interface ConditionResult {
  condition: AlertCondition;
  label: string;
  /** Current value (number for numeric metrics, regime name for `regime`); null when data is missing. */
  actual: number | string | null;
  matched: boolean;
  missing: boolean;
}

export interface RuleEvaluation {
  matched: boolean;
  results: ConditionResult[];
}

const LIQUIDATION_WINDOW_KEYS: Record<AlertLiquidationWindow, string> = {
  "1h": "h1",
  "4h": "h4",
  "12h": "h12",
  "24h": "h24",
};

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function compactUsd(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function compactPercent(value: number): string {
  const digits = Math.abs(value) > 0 && Math.abs(value) < 0.1 ? 3 : 2;
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function compare(actual: number, op: NumericOp, value: number): boolean {
  switch (op) {
    case ">":
      return actual > value;
    case ">=":
      return actual >= value;
    case "<":
      return actual < value;
    case "<=":
      return actual <= value;
  }
}

export function describeCondition(condition: AlertCondition): string {
  const asset = condition.asset;
  switch (condition.metric) {
    case "funding_rate":
      return `${asset} ${condition.venue.toUpperCase()} funding (8h) ${condition.op} ${condition.value}%`;
    case "funding_spread":
      return `${asset} funding spread across venues ${condition.op} ${condition.value} pp`;
    case "price_change":
      return `${asset} price change (${condition.window}) ${condition.op} ${condition.value}%`;
    case "oi_change":
      return `${asset} open-interest change (${condition.window}) ${condition.op} ${condition.value}%`;
    case "liquidation_total":
      return condition.asset === "ALL"
        ? `Total liquidations (major pairs, ${condition.window}) ${condition.op} ${compactUsd(condition.value)}`
        : `${asset} liquidations (${condition.window}) ${condition.op} ${compactUsd(condition.value)}`;
    case "regime":
      return `${asset} regime (${condition.window}) ${condition.op} ${condition.value}`;
  }
}

export function describeRule(rule: AlertRule): string {
  return rule.conditions.map(describeCondition).join(rule.logic === "AND" ? " AND " : " OR ");
}

export function formatActualValue(condition: AlertCondition, actual: number | string | null): string {
  if (actual === null) return "no data";
  if (typeof actual === "string") return actual;
  switch (condition.metric) {
    case "funding_rate":
      return `${actual.toFixed(4)}% per 8h`;
    case "funding_spread":
      return `${actual.toFixed(4)} pp`;
    case "price_change":
    case "oi_change":
      return compactPercent(actual);
    case "liquidation_total":
      return compactUsd(actual);
    case "regime":
      return String(actual);
  }
  return String(actual);
}

export function evaluateCondition(
  condition: AlertCondition,
  snapshot: MarketSnapshot,
): { actual: number | string | null; matched: boolean; missing: boolean } {
  switch (condition.metric) {
    case "funding_rate": {
      const value = snapshot.fundingMatrix?.[condition.asset]?.[condition.venue];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { actual: null, matched: false, missing: true };
      }
      return { actual: value, matched: compare(value, condition.op, condition.value), missing: false };
    }
    case "funding_spread": {
      const row = snapshot.fundingMatrix?.[condition.asset];
      const values = ALERT_VENUES.map((venue) => row?.[venue]).filter(
        (value): value is number => typeof value === "number" && Number.isFinite(value),
      );
      if (values.length < 2) return { actual: null, matched: false, missing: true };
      const spread = round(Math.max(...values) - Math.min(...values), 4);
      return {
        actual: spread,
        matched: compare(spread, condition.op, condition.value),
        missing: false,
      };
    }
    case "price_change":
    case "oi_change": {
      const point = snapshot.regimes[condition.window]?.[condition.asset];
      if (!point) return { actual: null, matched: false, missing: true };
      const value =
        condition.metric === "price_change" ? point.priceChangePercent : point.oiChangePercent;
      if (!Number.isFinite(value)) return { actual: null, matched: false, missing: true };
      return { actual: value, matched: compare(value, condition.op, condition.value), missing: false };
    }
    case "regime": {
      const point = snapshot.regimes[condition.window]?.[condition.asset];
      if (!point) return { actual: null, matched: false, missing: true };
      const matched =
        condition.op === "==" ? point.regime === condition.value : point.regime !== condition.value;
      return { actual: point.regime, matched, missing: false };
    }
    case "liquidation_total": {
      const key = LIQUIDATION_WINDOW_KEYS[condition.window];
      const value =
        condition.asset === "ALL"
          ? snapshot.liquidations?.windows[key]?.totalUsd
          : snapshot.liquidations?.bySymbol[condition.asset]?.windows[key]?.totalUsd;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { actual: null, matched: false, missing: true };
      }
      return { actual: value, matched: compare(value, condition.op, condition.value), missing: false };
    }
  }
}

export function evaluateRule(rule: AlertRule, snapshot: MarketSnapshot): RuleEvaluation {
  const results: ConditionResult[] = rule.conditions.map((condition) => {
    const outcome = evaluateCondition(condition, snapshot);
    return {
      condition,
      label: describeCondition(condition),
      actual: outcome.actual,
      matched: outcome.matched,
      missing: outcome.missing,
    };
  });
  const matched =
    rule.logic === "AND"
      ? results.every((result) => result.matched)
      : results.some((result) => result.matched);
  return { matched, results };
}

/** Human-readable line for a triggered alert, listing the values that fired. */
export function summarizeEvaluation(evaluation: RuleEvaluation): string {
  const relevant = evaluation.results.filter((result) => result.matched);
  const chosen = relevant.length > 0 ? relevant : evaluation.results;
  return chosen
    .map(
      (result) =>
        `${result.label} → now ${formatActualValue(result.condition, result.actual)}`,
    )
    .join("; ");
}
