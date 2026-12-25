import { describe, expect, test } from "bun:test";
import type { AlertRule, MarketSnapshot } from "../src/lib/alert-rule";
import {
  AlertEngine,
  AlertStore,
  buildMarketSnapshot,
  loadMarketSnapshot,
} from "./alerts";

const snapshot: MarketSnapshot = {
  fundingMatrix: {
    BTC: { binance: 0.01, okx: 0.06, bybit: 0.02 },
  },
  liquidations: {
    windows: { h1: { totalUsd: 25_000_000 } },
    bySymbol: { BTC: { windows: { h1: { totalUsd: 3_000_000 } } } },
  },
  regimes: {
    "1h": {
      BTC: { priceChangePercent: 0.4, oiChangePercent: -0.6, regime: "short_squeeze" },
    },
  },
};

const fundingRule: AlertRule = {
  title: "BTC OKX funding spike",
  logic: "AND",
  cooldownSec: 1800,
  conditions: [{ metric: "funding_rate", asset: "BTC", venue: "okx", op: ">", value: 0.05 }],
};

describe("AlertStore", () => {
  test("stores alerts, status changes and trigger history", () => {
    const store = new AlertStore(":memory:");
    try {
      const created = store.create({ rule: fundingRule, text: "raw words" });
      expect(created).toMatchObject({ title: fundingRule.title, status: "active", triggerCount: 0 });
      expect(created.id).toMatch(/^[A-Za-z0-9_-]{12}$/);
      expect(store.list()).toHaveLength(1);
      expect(store.get(created.id)?.rule).toEqual(fundingRule);

      expect(store.setStatus(created.id, "paused")?.status).toBe("paused");
      expect(store.setStatus(created.id, "active")?.status).toBe("active");

      const trigger = store.recordTrigger(
        created.id,
        1_000,
        "BTC OKX funding (8h) > 0.05% → now 0.0600% per 8h",
        [{ label: "BTC OKX funding (8h) > 0.05%", actual: 0.06, matched: true }],
        "telegram",
      );
      expect(trigger.id).toBeGreaterThan(0);
      expect(trigger.alertTitle).toBe(fundingRule.title);
      const updated = store.get(created.id);
      expect(updated?.triggerCount).toBe(1);
      expect(updated?.lastTriggeredAt).toBe(1_000);
      const triggers = store.listTriggers();
      expect(triggers).toHaveLength(1);
      expect(triggers[0]).toMatchObject({ delivered: "telegram", summary: trigger.summary });
      expect(Array.isArray(triggers[0].values)).toBe(true);

      expect(store.delete(created.id)).toBe(true);
      expect(store.get(created.id)).toBeNull();
      expect(store.listTriggers()).toHaveLength(0);
      expect(store.delete(created.id)).toBe(false);

      const second = store.create({ rule: fundingRule });
      store.setStatus(second.id, "paused");
      const third = store.create({ rule: fundingRule });
      store.recordTrigger(third.id, 1_600, "now", [], "local");
      expect(store.getSummary(1_650)).toMatchObject({ total: 2, active: 1, paused: 1, triggers: 1 });
    } finally {
      store.close();
    }
  });
});

describe("market snapshot", () => {
  test("normalizes RTK payloads into the evaluator snapshot", () => {
    const built = buildMarketSnapshot({
      matrix: {
        matrix: { BTC: { Binance: 0.01, OKX: 0.06, Bybit: null } },
      },
      liquidations: {
        windows: { h1: { totalUsd: 25_000_000 }, h24: { totalUsd: 400_000_000 } },
        bySymbol: { BTC: { windows: { h1: { totalUsd: 3_000_000 } } } },
      },
      regimes: {
        "1h": {
          points: [
            {
              asset: "BTC",
              priceChangePercent: 0.4,
              oiChangePercent: -0.6,
              regime: "short_squeeze",
            },
          ],
        },
      },
    });
    expect(built.fundingMatrix?.BTC).toEqual({ binance: 0.01, okx: 0.06, bybit: null });
    expect(built.liquidations?.windows.h1.totalUsd).toBe(25_000_000);
    expect(built.liquidations?.bySymbol.BTC.windows.h1.totalUsd).toBe(3_000_000);
    expect(built.regimes["1h"]?.BTC.regime).toBe("short_squeeze");
  });

  test("loads only the requested regime windows and tolerates a failed source", async () => {
    const paths: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      paths.push(url.pathname + url.search);
      if (url.pathname === "/api/funding-matrix") {
        return Response.json({ matrix: { BTC: { Binance: 0.01, OKX: 0.06, Bybit: 0.02 } } });
      }
      if (url.pathname === "/api/liquidations") return new Response("down", { status: 502 });
      return Response.json({
        points: [{ asset: "BTC", priceChangePercent: 1, oiChangePercent: 2, regime: "new_longs" }],
      });
    }) as typeof fetch;

    const { snapshot: loaded, errors } = await loadMarketSnapshot(
      "http://rtk.local",
      ["1h", "4h", "1h"],
      fakeFetch,
    );
    expect(paths).toEqual([
      "/api/funding-matrix",
      "/api/liquidations",
      "/api/regime-map?window=1h",
      "/api/regime-map?window=4h",
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("/api/liquidations");
    expect(loaded.fundingMatrix?.BTC.okx).toBe(0.06);
    expect(loaded.liquidations).toBeNull();
    expect(loaded.regimes["1h"]?.BTC.regime).toBe("new_longs");
    expect(loaded.regimes["4h"]?.BTC.priceChangePercent).toBe(1);
  });
});

describe("AlertEngine", () => {
  function setup(options: {
    deliver?: (alert: unknown, trigger: unknown) => Promise<string>;
  } = {}) {
    const store = new AlertStore(":memory:");
    const requestedWindows: string[][] = [];
    const logs: string[] = [];
    const engine = new AlertEngine({
      store,
      loadSnapshot: async (windows) => {
        requestedWindows.push([...windows]);
        return { snapshot, errors: [] };
      },
      deliver: options.deliver as never,
      now: () => 1_000_000,
      log: (message) => logs.push(message),
    });
    return { store, engine, requestedWindows, logs };
  }

  test("fires matching active alerts, respects cooldown and pause, and delivers", async () => {
    const delivered: string[] = [];
    const { store, engine, requestedWindows } = setup({
      deliver: async (alert, trigger) => {
        delivered.push(`${(alert as { title: string }).title}: ${(trigger as { summary: string }).summary}`);
        return "telegram";
      },
    });
    try {
      const matching = store.create({ rule: fundingRule });
      const paused = store.create({
        rule: { ...fundingRule, title: "paused rule" },
      });
      store.setStatus(paused.id, "paused");
      const notMatching = store.create({
        rule: {
          ...fundingRule,
          title: "far threshold",
          conditions: [{ metric: "funding_rate", asset: "BTC", venue: "okx", op: ">", value: 1 }],
        },
      });
      // Add a regime condition to another alert so its window is requested.
      store.setStatus(paused.id, "active");
      store.setStatus(paused.id, "paused");

      const first = await engine.evaluateOnce(1_000_000);
      expect(first.evaluated).toBe(2); // matching + notMatching are active
      expect(first.triggered).toHaveLength(1);
      expect(first.triggered[0]).toMatchObject({ alertId: matching.id, delivered: "telegram" });
      expect(first.triggered[0].summary).toContain("BTC OKX funding (8h) > 0.05% → now 0.0600% per 8h");
      expect(delivered).toHaveLength(1);
      expect(store.get(matching.id)?.triggerCount).toBe(1);
      expect(store.get(notMatching.id)?.triggerCount).toBe(0);
      expect(store.get(paused.id)?.triggerCount).toBe(0);
      expect(requestedWindows[0]).toEqual([]);

      // Still inside the 1800 s cooldown → no second trigger.
      const second = await engine.evaluateOnce(1_000_000 + 60_000);
      expect(second.triggered).toHaveLength(0);

      // After the cooldown → fires again.
      const third = await engine.evaluateOnce(1_000_000 + 1_800_000);
      expect(third.triggered).toHaveLength(1);
      expect(store.get(matching.id)?.triggerCount).toBe(2);
    } finally {
      store.close();
    }
  });

  test("requests the windows required by regime-based rules and degrades to local delivery", async () => {
    const { store, engine, requestedWindows, logs } = setup({
      deliver: async () => {
        throw new Error("telegram down");
      },
    });
    try {
      store.create({
        rule: {
          title: "ETH new longs and price move",
          logic: "AND",
          cooldownSec: 600,
          conditions: [
            { metric: "price_change", asset: "BTC", window: "1h", op: ">", value: 0.1 },
            { metric: "regime", asset: "BTC", window: "4h", op: "!=", value: "long_flush" },
          ],
        },
      });
      const report = await engine.evaluateOnce(2_000_000);
      expect(requestedWindows[0].sort()).toEqual(["1h", "4h"]);
      // 4h regime data is missing in the snapshot → AND does not fire.
      expect(report.triggered).toHaveLength(0);

      store.create({ rule: fundingRule });
      const report2 = await engine.evaluateOnce(2_000_060);
      expect(report2.triggered).toHaveLength(1);
      expect(report2.triggered[0].delivered).toBe("local");
      expect(logs.some((line) => line.includes("delivery failed"))).toBe(true);
    } finally {
      store.close();
    }
  });
});
