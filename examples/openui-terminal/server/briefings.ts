import { checkProgram, extractProgramTitle } from "./program";
import type { ShareStore } from "./shares";

/**
 * Morning briefing: a daily, personalized OpenUI screen built around the
 * watchlist. The model writes the program against the same component/tool
 * contracts as the terminal; if it fails or returns an unclean program, a
 * deterministic template keeps the ritual working.
 */

export const DEFAULT_WATCHLIST = ["BTC", "ETH", "SOL"] as const;
export const MAX_WATCHLIST = 6;
const ASSET_RE = /^[A-Z0-9]{1,12}$/;

export interface BriefingMessage {
  role: "system" | "user";
  content: string;
}

export interface BriefingResult {
  shareId: string;
  url: string;
  title: string;
  question: string;
  program: string;
  createdAt: number;
  watchlist: string[];
  generator: "model" | "template";
  cached: boolean;
  dateKey: string;
}

export interface BriefingManagerOptions {
  store: ShareStore;
  /** Calls the model with system + user messages and returns the raw text. */
  complete: (messages: BriefingMessage[]) => Promise<string>;
  systemPrompt: string;
  now?: () => number;
  onFallback?: (reason: string) => void;
}

export function normalizeWatchlist(input: unknown): string[] {
  const raw: unknown[] = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,\s]+/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const token = item.trim().toUpperCase();
    if (!ASSET_RE.test(token) || out.includes(token)) continue;
    out.push(token);
    if (out.length >= MAX_WATCHLIST) break;
  }
  return out.length > 0 ? out : [...DEFAULT_WATCHLIST];
}

/** UTC calendar day; the briefing slot is per day and per watchlist. */
export function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function briefingSlot(watchlist: string[], nowMs: number): string {
  return `${utcDateKey(nowMs)}|${watchlist.join(",")}`;
}

/**
 * Deterministic fallback: the same morning brief composed from the shared
 * library/tool contracts with no model call. Also used as the worked example
 * inside the briefing prompt.
 */
export function fallbackBriefingProgram(watchlist: string[], dateKey: string): string {
  const assets = JSON.stringify(watchlist);
  const label = watchlist.join(", ");
  return `root = Dashboard("Morning briefing · ${dateKey}", "Overnight liquidations, open-interest regime and funding — watchlist: ${label}", [kpis, regimeScatter, watchTable, liqChart, fundingTable, regimeNote, liqNote])
liq = Query("get_liquidations", { window: "h24", limit: 10 }, { totalUsd: 0, longUsd: 0, shortUsd: 0, series: [], topSymbols: [], recent: [] }, 60)
regime = Query("get_regime_map", { window: "4h" }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 60)
watch = Query("get_regime_map", { window: "4h", assets: ${assets} }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 60)
funding = Query("get_funding", { sort: "funding_desc", limit: 6 }, { rows: [] }, 60)
kpis = Row([k1, k2, k3, k4])
k1 = Metric("Liquidated, 24h", liq.totalUsd, "usd_compact", "Longs + shorts across major pairs")
k2 = Metric("Long share of liquidations", liq.totalUsd > 0 ? @Round(liq.longUsd / liq.totalUsd * 100, 1) : 0, "percent", "Rekt longs vs shorts")
k3 = Metric("New longs / short squeezes", regime.counts.new_longs + " / " + regime.counts.short_squeeze, "text", "Market regime, last 4h")
k4 = Metric("Watchlist in short squeeze", @Count(@Filter(watch.points, "regime", "==", "short_squeeze")), "number", "${label} · 4h")
regimeScatter = RegimeScatter(regime.points, "Market regime, last 4 hours")
watchTable = RegimeTable(watch.points, "Your watchlist — ${label} (4h)")
liqChart = LiquidationChart(liq.series, "Liquidations, last 24 hours")
fundingTable = FundingTable(funding.rows, "Highest funding now")
regimeNote = Note("Regime, last 4h: " + regime.counts.new_longs + " assets in new longs, " + regime.counts.short_squeeze + " in short squeeze, " + regime.counts.new_shorts + " in new shorts, " + regime.counts.long_flush + " in long flush. Watchlist rows show where ${label} sit right now.")
liqNote = Note("Start with liquidations and the regime map: a price move with falling open interest is a squeeze, not fresh money; the funding table flags crowded positioning.")`;
}

export function briefingUserPrompt(watchlist: string[], dateKey: string): string {
  const label = watchlist.join(", ");
  const example = fallbackBriefingProgram(watchlist, dateKey);
  return `Create today's MORNING BRIEFING as one OpenUI Lang program (no markdown fences, no prose).
UTC date: ${dateKey}
Watchlist: ${label}

Goal: a trader's 5-minute morning check — overnight liquidations, the open-interest × price regime (last 4h), where the watchlist sits in it, and funding extremes.

Use Query with these calls and refresh every 60 seconds:
- get_liquidations({ window: "h24", limit: 10 })
- get_regime_map({ window: "4h" }) for the whole market
- get_regime_map({ window: "4h", assets: ${JSON.stringify(watchlist)} }) for the watchlist
- get_funding({ sort: "funding_desc", limit: 6 })

Required Dashboard children in this order: [kpis, regimeScatter, watchTable, liqChart, fundingTable, regimeNote, liqNote].
- kpis: a Row of four Metric tiles — liquidated USD (format usd_compact), long share of liquidations (format percent, guard division by zero), market regime as text "new longs / short squeezes", and the number of watchlist assets in 'short_squeeze'.
- regimeScatter: RegimeScatter(regime.points, title).
- watchTable: RegimeTable(watch.points, title) — must use the watchlist query.
- liqChart: LiquidationChart(liq.series, title).
- fundingTable: FundingTable(funding.rows, title).
- regimeNote and liqNote: short analyst sentences; regimeNote may concatenate regime.counts values. Never type market numbers as literals.

Stay close to this valid program — you may improve wording, titles and hints, but keep every statement referenced from root and the component/tool argument order exact:

${example}`;
}

export function buildBriefingMessages(
  watchlist: string[],
  dateKey: string,
  systemPrompt: string,
): BriefingMessage[] {
  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: briefingUserPrompt(watchlist, dateKey) },
  ];
}

/** Accept raw OpenUI Lang, or pull the fenced block / root statement out of a chatty reply. */
export function extractProgramFromCompletion(text: string): string {
  let value = text.trim();
  const fence = value.match(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)```/);
  if (fence) value = fence[1].trim();
  const root = value.match(/\broot\s*=/);
  if (root && root.index !== undefined) return value.slice(root.index).trim();
  const start = value.search(/(?:^|\n)\s*\$?[A-Za-z_][A-Za-z0-9_]*\s*=/);
  if (start > 0) value = value.slice(start).trim();
  return value;
}

export class BriefingManager {
  private readonly store: ShareStore;
  private readonly complete: (messages: BriefingMessage[]) => Promise<string>;
  private readonly systemPrompt: string;
  private readonly now: () => number;
  private readonly onFallback?: (reason: string) => void;
  private readonly pending = new Map<string, Promise<BriefingResult>>();

  constructor(options: BriefingManagerOptions) {
    this.store = options.store;
    this.complete = options.complete;
    this.systemPrompt = options.systemPrompt;
    this.now = options.now ?? (() => Date.now());
    this.onFallback = options.onFallback;
  }

  async get(
    watchlistInput: unknown,
    options: {
      refresh?: boolean;
      /** Optional per-call override of the model caller (e.g. budget-checked, IP-aware). */
      complete?: (messages: BriefingMessage[]) => Promise<string>;
    } = {},
  ): Promise<BriefingResult> {
    const watchlist = normalizeWatchlist(watchlistInput);
    const nowMs = this.now();
    const dateKey = utcDateKey(nowMs);
    const slot = briefingSlot(watchlist, nowMs);
    const complete = options.complete ?? this.complete;

    if (!options.refresh) {
      const existing = this.store.getBriefing(slot);
      if (existing) {
        const share = this.store.getShare(existing.shareId);
        if (share) {
          this.store.recordEvent(share.id, "brief_view");
          return {
            shareId: share.id,
            url: `/d/${share.id}`,
            title: share.title,
            question: share.question,
            program: share.program,
            createdAt: share.createdAt,
            watchlist: existing.watchlist,
            generator: existing.generator === "model" ? "model" : "template",
            cached: true,
            dateKey,
          };
        }
      }
      const inflight = this.pending.get(slot);
      if (inflight) return inflight;
      const task = this.create(watchlist, dateKey, slot, complete);
      this.pending.set(slot, task);
      task.then(
        () => this.pending.delete(slot),
        () => this.pending.delete(slot),
      );
      return task;
    }

    return this.create(watchlist, dateKey, slot, complete);
  }

  private async create(
    watchlist: string[],
    dateKey: string,
    slot: string,
    complete: (messages: BriefingMessage[]) => Promise<string>,
  ): Promise<BriefingResult> {
    let program: string;
    let generator: "model" | "template" = "model";
    try {
      const raw = await complete(
        buildBriefingMessages(watchlist, dateKey, this.systemPrompt),
      );
      const candidate = extractProgramFromCompletion(raw);
      const check = checkProgram(candidate);
      if (candidate.length > 0 && check.ok) {
        program = candidate;
      } else {
        generator = "template";
        program = fallbackBriefingProgram(watchlist, dateKey);
        this.onFallback?.(
          `model program rejected: ${check.problems.slice(0, 3).join("; ") || "empty response"}`,
        );
      }
    } catch (error) {
      generator = "template";
      program = fallbackBriefingProgram(watchlist, dateKey);
      this.onFallback?.(
        `model call failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const question = `Morning briefing for ${watchlist.join(", ")} · ${dateKey}`;
    const title = extractProgramTitle(program, "Morning briefing");
    const share = this.store.createShare({ question, program, title });
    this.store.saveBriefing({ slot, shareId: share.id, watchlist, generator });
    this.store.recordEvent(share.id, "brief_view");
    return {
      shareId: share.id,
      url: `/d/${share.id}`,
      title: share.title,
      question: share.question,
      program: share.program,
      createdAt: share.createdAt,
      watchlist,
      generator,
      cached: false,
      dateKey,
    };
  }
}
