import { describe, expect, test } from "bun:test";
import {
  AlertRuleSchema,
  describeCondition,
  describeRule,
  evaluateCondition,
  evaluateRule,
  summarizeEvaluation,
  type AlertRule,
  type MarketSnapshot,
} from "../src/lib/alert-rule";

const snapshot: MarketSnapshot = {
  fundingMatrix: {
    BTC: { binance: 0.01, okx: 0.06, bybit: 0.02 },
    ETH: { binance: -0.02, okx: -0.04, bybit: null },
    SOL: { binance: 0.01, okx: null, bybit: null },
  },
  liquidations: {
    windows: { h1: { totalUsd: 25_000_000 }, h24: { totalUsd: 400_000_000 } },
    bySymbol: { BTC: { windows: { h4: { totalUsd: 6_000_000 } } } },
  },
  regimes: {
    "1h": {
      BTC: { priceChangePercent: 0.4, oiChangePercent: -0.6, regime: "short_squeeze" },
      ETH: { priceChangePercent: -1.8, oiChangePercent: 2.1, regime: "new_shorts" },
    },
    "4h": {
      ETH: { priceChangePercent: 5.2, oiChangePercent: 4.8, regime: "new_longs" },
    },
  },
};

describe("alert rule schema", () => {
  test("parses defaults and normalizes assets", () => {
    const parsed = AlertRuleSchema.parse({
      title: "BTC OKX funding spike",
      conditions: [{ metric: "funding_rate", asset: " btc ", venue: "okx", op: ">", value: 0.05 }],
    });
    expect(parsed.logic).toBe("AND");
    expect(parsed.cooldownSec).toBe(1800);
    expect(parsed.conditions[0]).toMatchObject({ metric: "funding_rate", asset: "BTC" });
  });

  test("rejects unknown metrics, windows, venues and empty rules", () => {
    expect(
      AlertRuleSchema.safeParse({
        title: "bad",
        conditions: [{ metric: "macd", asset: "BTC", op: ">", value: 1 }],
      }).success,
    ).toBe(false);
    expect(
      AlertRuleSchema.safeParse({
        title: "bad",
        conditions: [{ metric: "price_change", asset: "BTC", window: "2h", op: ">", value: 1 }],
      }).success,
    ).toBe(false);
    expect(
      AlertRuleSchema.safeParse({
        title: "bad",
        conditions: [{ metric: "funding_rate", asset: "BTC", venue: "kraken", op: ">", value: 1 }],
      }).success,
    ).toBe(false);
    expect(AlertRuleSchema.safeParse({ title: "empty", conditions: [] }).success).toBe(false);
    expect(
      AlertRuleSchema.safeParse({
        title: "cooldown",
        cooldownSec: 5,
        conditions: [{ metric: "funding_spread", asset: "BTC", op: ">", value: 0.01 }],
      }).success,
    ).toBe(false);
  });

  test("describes conditions and rules for the confirm card", () => {
    const rule: AlertRule = {
      title: "Watchlist stress",
      logic: "OR",
      cooldownSec: 1800,
      conditions: [
        { metric: "funding_rate", asset: "BTC", venue: "okx", op: ">", value: 0.05 },
        { metric: "liquidation_total", asset: "ALL", window: "1h", op: ">", value: 20_000_000 },
        { metric: "regime", asset: "ETH", window: "4h", op: "==", value: "new_shorts" },
      ],
    };
    expect(describeCondition(rule.conditions[0])).toBe("BTC OKX funding (8h) > 0.05%");
    expect(describeCondition(rule.conditions[1])).toBe(
      "Total liquidations (major pairs, 1h) > $20.0M",
    );
    expect(describeRule(rule)).toContain(" OR ");
    expect(describeRule(rule)).toContain("ETH regime (4h) == new_shorts");
  });
});

describe("rule evaluation", () => {
  test("evaluates numeric, spread, liquidation and regime conditions", () => {
    expect(
      evaluateCondition(
        { metric: "funding_rate", asset: "BTC", venue: "okx", op: ">", value: 0.05 },
        snapshot,
      ),
    ).toEqual({ actual: 0.06, matched: true, missing: false });

    expect(
      evaluateCondition({ metric: "funding_spread", asset: "BTC", op: ">", value: 0.04 }, snapshot),
    ).toEqual({ actual: 0.05, matched: true, missing: false });

    // Only two venues report ETH; spread = 0.02; one venue (SOL) is not enough.
    expect(
      evaluateCondition({ metric: "funding_spread", asset: "ETH", op: ">=", value: 0.02 }, snapshot),
    ).toMatchObject({ actual: 0.02, matched: true });
    expect(
      evaluateCondition({ metric: "funding_spread", asset: "SOL", op: ">", value: 0 }, snapshot),
    ).toEqual({ actual: null, matched: false, missing: true });

    expect(
      evaluateCondition(
        { metric: "price_change", asset: "ETH", window: "1h", op: "<", value: -1.5 },
        snapshot,
      ),
    ).toEqual({ actual: -1.8, matched: true, missing: false });
    expect(
      evaluateCondition(
        { metric: "oi_change", asset: "ETH", window: "4h", op: ">", value: 5 },
        snapshot,
      ),
    ).toEqual({ actual: 4.8, matched: false, missing: false });
    expect(
      evaluateCondition(
        { metric: "liquidation_total", asset: "ALL", window: "1h", op: ">", value: 20_000_000 },
        snapshot,
      ),
    ).toEqual({ actual: 25_000_000, matched: true, missing: false });
    expect(
      evaluateCondition(
        { metric: "liquidation_total", asset: "BTC", window: "4h", op: ">", value: 5_000_000 },
        snapshot,
      ),
    ).toEqual({ actual: 6_000_000, matched: true, missing: false });
    expect(
      evaluateCondition(
        { metric: "liquidation_total", asset: "DOGE", window: "4h", op: ">", value: 1 },
        snapshot,
      ),
    ).toEqual({ actual: null, matched: false, missing: true });
    expect(
      evaluateCondition(
        { metric: "regime", asset: "BTC", window: "1h", op: "==", value: "short_squeeze" },
        snapshot,
      ),
    ).toEqual({ actual: "short_squeeze", matched: true, missing: false });
    expect(
      evaluateCondition(
        { metric: "regime", asset: "BTC", window: "4h", op: "!=", value: "short_squeeze" },
        snapshot,
      ),
    ).toMatchObject({ actual: null, matched: false, missing: true });
  });

  test("AND requires every condition, OR accepts any, missing data never matches", () => {
    const andRule: AlertRule = {
      title: "AND",
      logic: "AND",
      cooldownSec: 1800,
      conditions: [
        { metric: "funding_rate", asset: "BTC", venue: "okx", op: ">", value: 0.05 },
        { metric: "regime", asset: "BTC", window: "1h", op: "==", value: "short_squeeze" },
      ],
    };
    expect(evaluateRule(andRule, snapshot).matched).toBe(true);

    const andMissing: AlertRule = {
      ...andRule,
      conditions: [
        andRule.conditions[0],
        { metric: "regime", asset: "BTC", window: "4h", op: "==", value: "short_squeeze" },
      ],
    };
    expect(evaluateRule(andMissing, snapshot).matched).toBe(false);

    const orRule: AlertRule = {
      ...andRule,
      logic: "OR",
      conditions: [
        andRule.conditions[0],
        { metric: "price_change", asset: "ETH", window: "1h", op: "<", value: -1.5 },
        { metric: "oi_change", asset: "ETH", window: "4h", op: ">", value: 10 },
      ],
    };
    const evaluation = evaluateRule(orRule, snapshot);
    expect(evaluation.matched).toBe(true);
    expect(evaluation.results.map((result) => result.matched)).toEqual([true, true, false]);

    const summary = summarizeEvaluation(evaluation);
    expect(summary).toContain("BTC OKX funding (8h) > 0.05% → now 0.0600% per 8h");
    expect(summary).toContain("ETH price change (1h) < -1.5% → now -1.80%");
    expect(summary).not.toContain("open-interest change");
  });
});
