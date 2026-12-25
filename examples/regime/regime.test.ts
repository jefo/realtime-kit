import { describe, expect, test } from "bun:test";
import {
  annualizeFundingPercent,
  bucketStart,
  buildRegimePoint,
  classifyRegime,
  nearestSampleValue,
  percentChange,
  round,
  summarizeRegimes,
  targetBucket,
  type RegimeVenueInput,
} from "./regime";

describe("regime primitives", () => {
  test("classifyRegime maps price × open interest into four quadrants", () => {
    expect(classifyRegime(1.5, 2.0)).toBe("new_longs");
    expect(classifyRegime(1.5, -2.0)).toBe("short_squeeze");
    expect(classifyRegime(-1.5, 2.0)).toBe("new_shorts");
    expect(classifyRegime(-1.5, -2.0)).toBe("long_flush");
    // zero counts as "up" on that axis
    expect(classifyRegime(0, 0)).toBe("new_longs");
    expect(classifyRegime(0, -1)).toBe("short_squeeze");
  });

  test("percentChange and rounding", () => {
    expect(percentChange(105, 100)).toBe(5);
    expect(percentChange(95, 100)).toBe(-5);
    expect(percentChange(100, 0)).toBeNull();
    expect(percentChange(Number.NaN, 100)).toBeNull();
    expect(round(1.23456, 3)).toBe(1.235);
  });

  test("annualizeFundingPercent respects the funding interval", () => {
    // 0.01% every 8h = 10.95% APR
    expect(annualizeFundingPercent(0.0001, 8)).toBe(10.95);
    // 0.01% every 4h = 21.9% APR
    expect(annualizeFundingPercent(0.0001, 4)).toBe(21.9);
    // Hyperliquid pays hourly: 0.00125% per hour = 10.95% APR
    expect(annualizeFundingPercent(0.0000125, 1)).toBe(10.95);
    // missing or invalid interval falls back to 8h
    expect(annualizeFundingPercent(0.0001, null)).toBe(10.95);
    expect(annualizeFundingPercent(0.0001, 0)).toBe(10.95);
    expect(annualizeFundingPercent(null, 8)).toBeNull();
    expect(annualizeFundingPercent(Number.NaN, 8)).toBeNull();
  });

  test("bucket helpers align to 5-minute boundaries", () => {
    const t = 1_798_224_319_000; // 18:45:19 UTC
    expect(bucketStart(t)).toBe(1_798_224_300_000); // 18:45:00
    expect(targetBucket(t, 15 * 60_000)).toBe(1_798_223_400_000); // 18:30:00
    expect(targetBucket(t, 60 * 60_000)).toBe(1_798_220_700_000); // 17:45:00
  });

  test("buildRegimePoint compares the same venue set at both ends", () => {
    const venues: RegimeVenueInput[] = [
      { venue: "binance", oiNowUsd: 600, oiThenUsd: 500, fundingAprPercent: 10 },
      // Bybit has no "then" value, so it must be dropped from both sides of the sum.
      { venue: "bybit", oiNowUsd: 400, oiThenUsd: null, fundingAprPercent: 100 },
      { venue: "okx", oiNowUsd: 250, oiThenUsd: 200, fundingAprPercent: 30 },
    ];
    const point = buildRegimePoint({
      asset: "BTC",
      symbol: "BTCUSDT",
      priceNowUsd: 105,
      priceThenUsd: 100,
      volume24hUsd: 1_000,
      venues,
    });
    expect(point).not.toBeNull();
    expect(point?.venues).toEqual(["binance", "okx"]);
    expect(point?.venueCount).toBe(2);
    expect(point?.oiUsd).toBe(850);
    expect(point?.oiChangeUsd).toBe(150);
    expect(point?.oiChangePercent).toBe(21.4286);
    expect(point?.priceChangePercent).toBe(5);
    // OI-weighted across Binance (600 × 10) and OKX (250 × 30) = 15.882
    expect(point?.fundingAprPercent).toBe(15.882);
    expect(point?.regime).toBe("new_longs");
  });

  test("buildRegimePoint detects a short squeeze from falling OI on rising price", () => {
    const point = buildRegimePoint({
      asset: "SOL",
      symbol: "SOLUSDT",
      priceNowUsd: 152,
      priceThenUsd: 150,
      volume24hUsd: 500,
      venues: [
        { venue: "binance", oiNowUsd: 80, oiThenUsd: 100, fundingAprPercent: -20 },
        { venue: "hyperliquid", oiNowUsd: 20, oiThenUsd: 20, fundingAprPercent: 5 },
      ],
    });
    expect(point?.priceChangePercent).toBe(1.3333);
    expect(point?.oiChangePercent).toBe(-16.6667);
    expect(point?.regime).toBe("short_squeeze");
    expect(point?.fundingAprPercent).toBe(-15);
  });

  test("buildRegimePoint returns null when nothing can be compared", () => {
    const base = {
      asset: "ETH",
      symbol: "ETHUSDT",
      volume24hUsd: 100,
      venues: [
        { venue: "binance" as const, oiNowUsd: 10, oiThenUsd: 9, fundingAprPercent: 1 },
      ],
    };
    expect(buildRegimePoint({ ...base, priceNowUsd: null, priceThenUsd: 100 })).toBeNull();
    expect(buildRegimePoint({ ...base, priceNowUsd: 100, priceThenUsd: null })).toBeNull();
    expect(buildRegimePoint({ ...base, priceNowUsd: 100, priceThenUsd: 100, venues: [] })).toBeNull();
    expect(
      buildRegimePoint({
        ...base,
        priceNowUsd: 100,
        priceThenUsd: 100,
        venues: [{ venue: "okx", oiNowUsd: 10, oiThenUsd: null, fundingAprPercent: 1 }],
      }),
    ).toBeNull();
  });

  test("nearestSampleValue picks the closest poll within tolerance only", () => {
    const samples = [
      { ts: 0, value: 10 },
      { ts: 30_000, value: 11 },
      { ts: 60_000, value: 12 },
    ];
    expect(nearestSampleValue(samples, 29_000, 90_000)).toBe(11);
    expect(nearestSampleValue(samples, 55_000, 90_000)).toBe(12);
    // Target bucket older than the first sample by more than tolerance → venue excluded.
    expect(nearestSampleValue(samples, -120_000, 90_000)).toBeNull();
    expect(nearestSampleValue([], 0, 90_000)).toBeNull();
  });

  test("summarizeRegimes counts quadrants", () => {
    const make = (asset: string, price: number, oi: number) =>
      buildRegimePoint({
        asset,
        symbol: `${asset}USDT`,
        priceNowUsd: 100 + price,
        priceThenUsd: 100,
        volume24hUsd: 1,
        venues: [{ venue: "binance", oiNowUsd: 100 + oi, oiThenUsd: 100, fundingAprPercent: 1 }],
      });
    const points = [
      make("A", 1, 1),
      make("B", 1, -1),
      make("C", -1, 1),
      make("D", -1, -1),
      make("E", 2, 3),
    ].filter((point) => point !== null) as NonNullable<ReturnType<typeof buildRegimePoint>>[];
    expect(summarizeRegimes(points)).toEqual({
      new_longs: 2,
      short_squeeze: 1,
      new_shorts: 1,
      long_flush: 1,
    });
  });
});
