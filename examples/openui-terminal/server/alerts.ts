import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  evaluateRule,
  summarizeEvaluation,
  type AlertRegime,
  type AlertRegimeWindow,
  type AlertRule,
  type AlertVenue,
  type MarketSnapshot,
} from "../src/lib/alert-rule";

/**
 * Alerts: a deterministic rule store plus a polling evaluator. The LLM only
 * turns words into a rule at creation time; after the user confirms, nothing
 * about firing depends on a model.
 */

export interface AlertRecord {
  id: string;
  title: string;
  text: string;
  rule: AlertRule;
  status: "active" | "paused";
  createdAt: number;
  lastTriggeredAt: number | null;
  triggerCount: number;
}

export interface AlertTriggerRecord {
  id: number;
  alertId: string;
  alertTitle: string;
  ts: number;
  summary: string;
  values: unknown;
  delivered: string;
}

export interface EvaluationReport {
  evaluated: number;
  triggered: AlertTriggerRecord[];
  errors: string[];
  checkedAt: number;
}

interface AlertRow {
  id: string;
  title: string;
  text: string;
  rule: string;
  status: string;
  createdAt: number;
  lastTriggeredAt: number | null;
  triggerCount: number;
}

interface TriggerRow {
  id: number;
  alertId: string;
  alertTitle: string;
  ts: number;
  summary: string;
  payload: string;
  delivered: string;
}

const ALERT_ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

export class AlertStore {
  private readonly db: Database;
  private readonly listStmt;
  private readonly getStmt;
  private readonly insertStmt;
  private readonly statusStmt;
  private readonly deleteStmt;
  private readonly deleteTriggersStmt;
  private readonly insertTriggerStmt;
  private readonly markTriggeredStmt;
  private readonly triggersStmt;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        rule TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        last_triggered_at INTEGER,
        trigger_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS alert_triggers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        alert_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        summary TEXT NOT NULL,
        payload TEXT NOT NULL,
        delivered TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS alert_triggers_alert_idx ON alert_triggers (alert_id, ts);
    `);
    this.listStmt = this.db.prepare(
      "SELECT id, title, text, rule, status, created_at AS createdAt, last_triggered_at AS lastTriggeredAt, trigger_count AS triggerCount FROM alerts ORDER BY created_at DESC",
    );
    this.getStmt = this.db.prepare(
      "SELECT id, title, text, rule, status, created_at AS createdAt, last_triggered_at AS lastTriggeredAt, trigger_count AS triggerCount FROM alerts WHERE id = ?",
    );
    this.insertStmt = this.db.prepare(
      "INSERT INTO alerts (id, title, text, rule, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)",
    );
    this.statusStmt = this.db.prepare("UPDATE alerts SET status = ? WHERE id = ?");
    this.deleteStmt = this.db.prepare("DELETE FROM alerts WHERE id = ?");
    this.deleteTriggersStmt = this.db.prepare("DELETE FROM alert_triggers WHERE alert_id = ?");
    this.insertTriggerStmt = this.db.prepare(
      "INSERT INTO alert_triggers (alert_id, ts, summary, payload, delivered) VALUES (?, ?, ?, ?, ?)",
    );
    this.markTriggeredStmt = this.db.prepare(
      "UPDATE alerts SET last_triggered_at = ?, trigger_count = trigger_count + 1 WHERE id = ?",
    );
    this.triggersStmt = this.db.prepare(
      "SELECT t.id AS id, t.alert_id AS alertId, COALESCE(a.title, '') AS alertTitle, t.ts AS ts, t.summary AS summary, t.payload AS payload, t.delivered AS delivered FROM alert_triggers t LEFT JOIN alerts a ON a.id = t.alert_id ORDER BY t.ts DESC, t.id DESC LIMIT ?",
    );
  }

  create(input: { rule: AlertRule; text?: string }): AlertRecord {
    const createdAt = Date.now();
    const id = randomBytes(9).toString("base64url");
    this.insertStmt.run(id, input.rule.title, input.text ?? "", JSON.stringify(input.rule), createdAt);
    return {
      id,
      title: input.rule.title,
      text: input.text ?? "",
      rule: input.rule,
      status: "active",
      createdAt,
      lastTriggeredAt: null,
      triggerCount: 0,
    };
  }

  list(): AlertRecord[] {
    return (this.listStmt.all() as AlertRow[]).map(mapAlert);
  }

  get(id: string): AlertRecord | null {
    if (!ALERT_ID_RE.test(id)) return null;
    const row = this.getStmt.get(id) as AlertRow | null;
    return row ? mapAlert(row) : null;
  }

  setStatus(id: string, status: "active" | "paused"): AlertRecord | null {
    if (!this.get(id)) return null;
    this.statusStmt.run(status, id);
    return this.get(id);
  }

  delete(id: string): boolean {
    if (!this.get(id)) return false;
    this.deleteTriggersStmt.run(id);
    this.deleteStmt.run(id);
    return true;
  }

  recordTrigger(
    alertId: string,
    ts: number,
    summary: string,
    values: unknown,
    delivered: string,
  ): AlertTriggerRecord {
    const result = this.insertTriggerStmt.run(alertId, ts, summary, JSON.stringify(values), delivered);
    this.markTriggeredStmt.run(ts, alertId);
    const alert = this.get(alertId);
    return {
      id: Number(result.lastInsertRowid),
      alertId,
      alertTitle: alert?.title ?? "",
      ts,
      summary,
      values,
      delivered,
    };
  }

  countTriggers(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM alert_triggers")
      .get() as { count: number } | null;
    return row?.count ?? 0;
  }

  /** Compact counters for /api/ops. */
  getSummary(now = Date.now()): {
    total: number;
    active: number;
    paused: number;
    triggers: number;
    triggersToday: number;
  } {
    const rows = this.db
      .prepare("SELECT status, COUNT(*) AS count FROM alerts GROUP BY status")
      .all() as Array<{ status: string; count: number }>;
    let active = 0;
    let paused = 0;
    for (const row of rows) {
      if (row.status === "active") active = row.count;
      else if (row.status === "paused") paused = row.count;
    }
    const date = new Date(now);
    const startOfDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const triggersToday = (
      this.db
        .prepare("SELECT COUNT(*) AS count FROM alert_triggers WHERE ts >= ?")
        .get(startOfDay) as { count: number }
    ).count;
    return {
      total: active + paused,
      active,
      paused,
      triggers: this.countTriggers(),
      triggersToday,
    };
  }

  listTriggers(limit = 20): AlertTriggerRecord[] {
    const rows = this.triggersStmt.all(limit) as TriggerRow[];
    return rows.map((row) => ({
      id: row.id,
      alertId: row.alertId,
      alertTitle: row.alertTitle,
      ts: row.ts,
      summary: row.summary,
      values: safeParse(row.payload),
      delivered: row.delivered,
    }));
  }

  close(): void {
    this.db.close();
  }
}

function mapAlert(row: AlertRow): AlertRecord {
  return {
    id: row.id,
    title: row.title,
    text: row.text,
    rule: safeParse(row.rule) as AlertRule,
    status: row.status === "paused" ? "paused" : "active",
    createdAt: row.createdAt,
    lastTriggeredAt: row.lastTriggeredAt,
    triggerCount: row.triggerCount,
  };
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

// --- market snapshot ---------------------------------------------------------

interface RawFundingMatrix {
  matrix?: Record<string, Record<string, number | null | undefined>>;
}

interface RawLiquidations {
  windows?: Record<string, { totalUsd?: number }>;
  bySymbol?: Record<string, { windows?: Record<string, { totalUsd?: number }> }>;
}

interface RawRegime {
  points?: Array<{
    asset: string;
    priceChangePercent: number;
    oiChangePercent: number;
    regime: string;
  }>;
}

const VENUE_KEYS: Record<AlertVenue, string> = {
  binance: "Binance",
  okx: "OKX",
  bybit: "Bybit",
};
const LIQUIDATION_KEYS = ["h1", "h4", "h12", "h24"];

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function buildMarketSnapshot(raw: {
  matrix: RawFundingMatrix | null;
  liquidations: RawLiquidations | null;
  regimes: Partial<Record<AlertRegimeWindow, RawRegime | null>>;
}): MarketSnapshot {
  let fundingMatrix: MarketSnapshot["fundingMatrix"] = null;
  if (raw.matrix?.matrix) {
    fundingMatrix = {};
    for (const [asset, row] of Object.entries(raw.matrix.matrix)) {
      fundingMatrix[asset.toUpperCase()] = {
        binance: finite(row[VENUE_KEYS.binance]),
        okx: finite(row[VENUE_KEYS.okx]),
        bybit: finite(row[VENUE_KEYS.bybit]),
      };
    }
  }

  let liquidations: MarketSnapshot["liquidations"] = null;
  if (raw.liquidations) {
    const windows: Record<string, { totalUsd: number }> = {};
    for (const key of LIQUIDATION_KEYS) {
      const total = finite(raw.liquidations.windows?.[key]?.totalUsd);
      if (total !== null) windows[key] = { totalUsd: total };
    }
    const bySymbol: Record<string, { windows: Record<string, { totalUsd: number }> }> = {};
    for (const [asset, data] of Object.entries(raw.liquidations.bySymbol ?? {})) {
      const perWindow: Record<string, { totalUsd: number }> = {};
      for (const key of LIQUIDATION_KEYS) {
        const total = finite(data.windows?.[key]?.totalUsd);
        if (total !== null) perWindow[key] = { totalUsd: total };
      }
      if (Object.keys(perWindow).length > 0) {
        bySymbol[asset.toUpperCase()] = { windows: perWindow };
      }
    }
    liquidations = { windows, bySymbol };
  }

  const regimes: MarketSnapshot["regimes"] = {};
  for (const [window, payload] of Object.entries(raw.regimes)) {
    if (!payload) continue;
    const map: Record<
      string,
      { priceChangePercent: number; oiChangePercent: number; regime: AlertRegime }
    > = {};
    for (const point of payload.points ?? []) {
      map[point.asset.toUpperCase()] = {
        priceChangePercent: point.priceChangePercent,
        oiChangePercent: point.oiChangePercent,
        regime: point.regime as AlertRegime,
      };
    }
    regimes[window as AlertRegimeWindow] = map;
  }

  return { fundingMatrix, liquidations, regimes };
}

export async function loadMarketSnapshot(
  rtkUrl: string,
  windows: AlertRegimeWindow[],
  fetchImpl: typeof fetch = fetch,
): Promise<{ snapshot: MarketSnapshot; errors: string[] }> {
  const base = rtkUrl.replace(/\/$/, "");
  const errors: string[] = [];
  const get = async <T>(path: string): Promise<T | null> => {
    try {
      const response = await fetchImpl(`${base}${path}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) {
        errors.push(`${path} → HTTP ${response.status}`);
        return null;
      }
      return (await response.json()) as T;
    } catch (error) {
      errors.push(`${path} → ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const uniqueWindows = [...new Set(windows)];
  const [matrix, liquidations, ...regimePayloads] = await Promise.all([
    get<RawFundingMatrix>("/api/funding-matrix"),
    get<RawLiquidations>("/api/liquidations"),
    ...uniqueWindows.map((window) => get<RawRegime>(`/api/regime-map?window=${window}`)),
  ]);
  const regimes: Partial<Record<AlertRegimeWindow, RawRegime | null>> = {};
  uniqueWindows.forEach((window, index) => {
    regimes[window] = regimePayloads[index] ?? null;
  });
  return {
    snapshot: buildMarketSnapshot({ matrix, liquidations, regimes }),
    errors,
  };
}

// --- evaluator ---------------------------------------------------------------

export interface AlertEngineOptions {
  store: AlertStore;
  loadSnapshot: (windows: AlertRegimeWindow[]) => Promise<{ snapshot: MarketSnapshot; errors: string[] }>;
  deliver?: (
    alert: AlertRecord,
    trigger: { summary: string; values: unknown; ts: number },
  ) => Promise<string>;
  now?: () => number;
  intervalMs?: number;
  log?: (message: string) => void;
}

export class AlertEngine {
  private readonly store: AlertStore;
  private readonly loadSnapshot: AlertEngineOptions["loadSnapshot"];
  private readonly deliver?: AlertEngineOptions["deliver"];
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly log: (message: string) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;

  constructor(options: AlertEngineOptions) {
    this.store = options.store;
    this.loadSnapshot = options.loadSnapshot;
    this.deliver = options.deliver;
    this.now = options.now ?? (() => Date.now());
    this.intervalMs = Math.max(5000, options.intervalMs ?? 15_000);
    this.log = options.log ?? ((message) => console.log(message));
  }

  start(): void {
    if (this.timer) return;
    const tick = () => {
      if (this.inFlight) return;
      this.inFlight = true;
      void this.evaluateOnce()
        .catch((error) => {
          this.log(`[alert] evaluation failed: ${error instanceof Error ? error.message : String(error)}`);
        })
        .finally(() => {
          this.inFlight = false;
        });
    };
    this.timer = setInterval(tick, this.intervalMs);
    tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async evaluateOnce(nowMs?: number): Promise<EvaluationReport> {
    const now = nowMs ?? this.now();
    const active = this.store.list().filter((alert) => alert.status === "active");
    if (active.length === 0) {
      return { evaluated: 0, triggered: [], errors: [], checkedAt: now };
    }

    const windows = new Set<AlertRegimeWindow>();
    for (const alert of active) {
      for (const condition of alert.rule.conditions) {
        if (
          condition.metric === "price_change" ||
          condition.metric === "oi_change" ||
          condition.metric === "regime"
        ) {
          windows.add(condition.window);
        }
      }
    }
    const { snapshot, errors } = await this.loadSnapshot([...windows]);

    const triggered: AlertTriggerRecord[] = [];
    for (const alert of active) {
      const evaluation = evaluateRule(alert.rule, snapshot);
      if (!evaluation.matched) continue;
      if (
        alert.lastTriggeredAt !== null &&
        now - alert.lastTriggeredAt < alert.rule.cooldownSec * 1000
      ) {
        continue;
      }

      const summary = summarizeEvaluation(evaluation);
      const values = evaluation.results.map((result) => ({
        label: result.label,
        metric: result.condition.metric,
        actual: result.actual,
        matched: result.matched,
        missing: result.missing,
      }));
      let delivered = "local";
      if (this.deliver) {
        try {
          delivered = await this.deliver(alert, { summary, values, ts: now });
        } catch (error) {
          this.log(
            `[alert] delivery failed for "${alert.title}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const record = this.store.recordTrigger(alert.id, now, summary, values, delivered);
      triggered.push(record);
      this.log(`[alert] fired "${alert.title}" (${delivered}): ${summary}`);
    }
    return { evaluated: active.length, triggered, errors, checkedAt: now };
  }
}
