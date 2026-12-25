import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DailyBudget,
  RateLimiter,
  isAdmin,
  resolveClientIp,
  secondsUntilUtcMidnight,
  utcDay,
} from "./guard";

describe("time helpers", () => {
  test("UTC day keys and seconds until midnight", () => {
    const nearMidnight = Date.UTC(2026, 11, 25, 23, 59, 30);
    expect(utcDay(nearMidnight)).toBe("2026-12-25");
    expect(secondsUntilUtcMidnight(nearMidnight)).toBe(30);
    expect(utcDay(Date.UTC(2026, 11, 25, 23, 59, 30) + 30_000)).toBe("2026-12-26");
  });
});

describe("RateLimiter", () => {
  test("allows up to the limit per sliding window and reports retry-after", () => {
    const limiter = new RateLimiter();
    expect(limiter.hit("k", 2, 1000, 0)).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.hit("k", 2, 1000, 100)).toMatchObject({ allowed: true, remaining: 0 });
    const denied = limiter.hit("k", 2, 1000, 200);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBe(1);
    // A denied hit does not extend the window; after 1 s the first hit expires.
    expect(limiter.hit("k", 2, 1000, 1000).allowed).toBe(true);
    // Other keys are independent.
    expect(limiter.hit("other", 1, 1000, 200).allowed).toBe(true);
  });

  test("a limit of 0 disables the limiter", () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.hit("k", 0, 1000, i).allowed).toBe(true);
    }
  });
});

describe("DailyBudget", () => {
  test("counts atomically per day/name and blocks over the limit", () => {
    const budget = new DailyBudget(":memory:");
    try {
      const day = "2026-12-25";
      expect(budget.consume("ask", 2, day)).toEqual({ allowed: true, used: 1, limit: 2 });
      expect(budget.consume("ask", 2, day)).toEqual({ allowed: true, used: 2, limit: 2 });
      expect(budget.consume("ask", 2, day)).toEqual({ allowed: false, used: 2, limit: 2 });
      expect(budget.peek("ask", day)).toBe(2);
      expect(budget.consume("brief", 5, day)).toMatchObject({ allowed: true, used: 1 });
      expect(budget.consume("ask", 2, "2026-12-26")).toMatchObject({ allowed: true, used: 1 });

      // Limit 0 disables this cap and is not counted.
      expect(budget.consume("parse", 0, day)).toEqual({ allowed: true, used: 0, limit: 0 });
      expect(budget.peek("parse", day)).toBe(0);

      expect(budget.summary(day, ["ask", "brief", "parse"])).toEqual({ ask: 2, brief: 1 });
      expect(budget.summary(day).ask).toBe(2);
    } finally {
      budget.close();
    }
  });

  test("counts survive a reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "rtk-budget-"));
    const path = join(dir, "usage.db");
    try {
      const first = new DailyBudget(path);
      first.consume("ask", 10, "2026-12-25");
      first.consume("ask", 10, "2026-12-25");
      first.close();

      const second = new DailyBudget(path);
      expect(second.peek("ask", "2026-12-25")).toBe(2);
      expect(second.consume("ask", 3, "2026-12-25")).toEqual({ allowed: true, used: 3, limit: 3 });
      expect(second.consume("ask", 3, "2026-12-25").allowed).toBe(false);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("admin auth and client IP", () => {
  test("isAdmin accepts the header or bearer token only when configured", () => {
    const plain = new Request("http://x/api/ops");
    expect(isAdmin(plain, "")).toBe(true);
    expect(isAdmin(plain, "secret")).toBe(false);
    expect(
      isAdmin(new Request("http://x", { headers: { "x-admin-token": "secret" } }), "secret"),
    ).toBe(true);
    expect(
      isAdmin(new Request("http://x", { headers: { "x-admin-token": "wrong!" } }), "secret"),
    ).toBe(false);
    expect(
      isAdmin(new Request("http://x", { headers: { authorization: "Bearer secret" } }), "secret"),
    ).toBe(true);
    expect(
      isAdmin(new Request("http://x", { headers: { authorization: "Bearer secret-extra" } }), "secret"),
    ).toBe(false);
  });

  test("resolveClientIp uses forwarded headers only when the proxy is trusted", () => {
    const request = new Request("http://x", { headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" } });
    expect(resolveClientIp(request, "198.51.100.1", false)).toBe("198.51.100.1");
    expect(resolveClientIp(request, "198.51.100.1", true)).toBe("203.0.113.9");
    expect(resolveClientIp(new Request("http://x"), "198.51.100.1", true)).toBe("198.51.100.1");
    expect(resolveClientIp(new Request("http://x"), null, false)).toBe("local");
  });
});
