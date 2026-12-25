import { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Public-pilot guard rails: per-IP sliding-window rate limits, daily LLM and
 * storage budgets persisted in SQLite, admin-token checks and client IP
 * resolution. No external dependencies.
 */

export function utcDay(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function secondsUntilUtcMidnight(ms = Date.now()): number {
  const date = new Date(ms);
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - ms) / 1000));
}

export interface RateHit {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

/** In-memory sliding-window limiter. A denied hit does not consume quota. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private lastSweep = 0;

  hit(key: string, limit: number, windowMs: number, now = Date.now()): RateHit {
    if (limit <= 0) return { allowed: true, remaining: Number.POSITIVE_INFINITY, retryAfterSec: 0 };
    this.sweep(now);
    const cutoff = now - windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= limit) {
      this.hits.set(key, timestamps);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((timestamps[0] + windowMs - now) / 1000)),
      };
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return { allowed: true, remaining: limit - timestamps.length, retryAfterSec: 0 };
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    const oldest = now - 60 * 60_000;
    for (const [key, timestamps] of this.hits) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1] < oldest) {
        this.hits.delete(key);
      }
    }
  }
}

export interface BudgetConsume {
  allowed: boolean;
  used: number;
  limit: number;
}

/**
 * Daily counters persisted in SQLite. Limits <= 0 mean unlimited (useful to
 * disable a single cap). `consume` is atomic: it increments only when allowed.
 */
export class DailyBudget {
  private readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS usage (
        day TEXT NOT NULL,
        name TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (day, name)
      );
    `);
  }

  consume(name: string, limit: number, day = utcDay()): BudgetConsume {
    if (limit <= 0) return { allowed: true, used: 0, limit };
    const run = this.db.transaction((key: string, cap: number, date: string): BudgetConsume => {
      const row = this.db
        .prepare("SELECT count FROM usage WHERE day = ? AND name = ?")
        .get(date, key) as { count: number } | null;
      const used = row?.count ?? 0;
      if (used >= cap) return { allowed: false, used, limit: cap };
      this.db
        .prepare(
          "INSERT INTO usage (day, name, count) VALUES (?, ?, 1) ON CONFLICT(day, name) DO UPDATE SET count = count + 1",
        )
        .run(date, key);
      return { allowed: true, used: used + 1, limit: cap };
    });
    return run(name, limit, day);
  }

  peek(name: string, day = utcDay()): number {
    const row = this.db
      .prepare("SELECT count FROM usage WHERE day = ? AND name = ?")
      .get(day, name) as { count: number } | null;
    return row?.count ?? 0;
  }

  summary(day = utcDay(), names?: string[]): Record<string, number> {
    const rows = this.db
      .prepare("SELECT name, count FROM usage WHERE day = ? ORDER BY name")
      .all(day) as Array<{ name: string; count: number }>;
    const out: Record<string, number> = {};
    for (const row of rows) {
      if (names && !names.includes(row.name)) continue;
      out[row.name] = row.count;
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}

/** True when the request may use admin endpoints: no token configured, or header/bearer matches. */
export function isAdmin(request: Request, adminToken: string): boolean {
  if (!adminToken) return true;
  const headerToken = request.headers.get("x-admin-token")?.trim() ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  const bearer = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : "";
  const provided = headerToken || bearer;
  if (!provided) return false;
  const encoder = new TextEncoder();
  const expected = encoder.encode(adminToken);
  const actual = encoder.encode(provided);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Client address for rate limits. Behind a trusted reverse proxy the first
 * X-Forwarded-For hop is used; otherwise the socket address from Bun.
 */
export function resolveClientIp(
  request: Request,
  socketAddress: string | null | undefined,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for");
    const first = forwarded?.split(",")[0]?.trim();
    if (first) return first;
    const real = request.headers.get("x-real-ip")?.trim();
    if (real) return real;
  }
  return socketAddress && socketAddress.length > 0 ? socketAddress : "local";
}

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}
