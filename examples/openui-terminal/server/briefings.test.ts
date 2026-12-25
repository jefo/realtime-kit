import { describe, expect, test } from "bun:test";
import {
  BriefingManager,
  DEFAULT_WATCHLIST,
  briefingSlot,
  extractProgramFromCompletion,
  fallbackBriefingProgram,
  normalizeWatchlist,
} from "./briefings";
import { checkProgram } from "./program";
import { ShareStore } from "./shares";

const DAY = Date.parse("2026-12-25T06:00:00Z");

describe("briefing helpers", () => {
  test("normalizes watchlists from arrays or text", () => {
    expect(normalizeWatchlist(["btc", " ETH ", "btc", "bad symbol!", "sol"])).toEqual([
      "BTC",
      "ETH",
      "SOL",
    ]);
    expect(normalizeWatchlist("doge, 1000pepe  xrp")).toEqual(["DOGE", "1000PEPE", "XRP"]);
    expect(normalizeWatchlist([])).toEqual([...DEFAULT_WATCHLIST]);
    expect(normalizeWatchlist(undefined)).toEqual([...DEFAULT_WATCHLIST]);
    expect(normalizeWatchlist(["a", "b", "c", "d", "e", "f", "g"])).toHaveLength(6);
    expect(briefingSlot(["BTC", "ETH"], DAY)).toBe("2026-12-25|BTC,ETH");
  });

  test("fallback program is clean for every watchlist shape", () => {
    for (const watchlist of [["BTC"], ["BTC", "ETH", "SOL"], ["DOGE", "1000PEPE"]]) {
      const program = fallbackBriefingProgram(watchlist, "2026-12-25");
      expect(checkProgram(program)).toEqual({ ok: true, problems: [] });
      expect(program).toContain(`assets: ${JSON.stringify(watchlist)}`);
      expect(program).toContain("Morning briefing · 2026-12-25");
    }
  });

  test("extracts programs from raw, fenced or chatty replies", () => {
    const program = fallbackBriefingProgram(["BTC"], "2026-12-25");
    expect(extractProgramFromCompletion(program)).toBe(program);
    expect(extractProgramFromCompletion(`Here you go:\n\`\`\`openui\n${program}\n\`\`\``)).toBe(program);
    expect(extractProgramFromCompletion(`Sure! ${program}`)).toBe(program);
  });
});

describe("BriefingManager", () => {
  const template = fallbackBriefingProgram(["BTC", "ETH", "SOL"], "2026-12-25");

  function setup(complete: (messages: unknown[]) => Promise<string>) {
    const store = new ShareStore(":memory:");
    let calls = 0;
    const fallbacks: string[] = [];
    const manager = new BriefingManager({
      store,
      complete: async (messages) => {
        calls += 1;
        return await complete(messages);
      },
      systemPrompt: "system",
      now: () => DAY,
      onFallback: (reason) => fallbacks.push(reason),
    });
    return { store, manager, fallbacks, calls: () => calls };
  }

  test("caches the day's briefing per watchlist and counts brief views", async () => {
    const { store, manager, calls } = setup(async () => template);

    const first = await manager.get(["btc", "ETH", "SOL"]);
    expect(first.generator).toBe("model");
    expect(first.cached).toBe(false);
    expect(first.url).toBe(`/d/${first.shareId}`);
    expect(first.title).toBe("Morning briefing · 2026-12-25");
    expect(calls()).toBe(1);

    const second = await manager.get("BTC, ETH, SOL");
    expect(second.cached).toBe(true);
    expect(second.shareId).toBe(first.shareId);
    expect(second.generator).toBe("model");
    expect(calls()).toBe(1);

    expect(store.getStats(first.shareId)?.counts).toMatchObject({
      share_created: 1,
      brief_view: 2,
    });
    expect(store.getBriefing("2026-12-25|BTC,ETH,SOL")?.shareId).toBe(first.shareId);
    expect(store.getShare(first.shareId)?.question).toBe(
      "Morning briefing for BTC, ETH, SOL · 2026-12-25",
    );

    const other = await manager.get(["DOGE"]);
    expect(other.shareId).not.toBe(first.shareId);
    expect(calls()).toBe(2);
    store.close();
  });

  test("falls back to the template when the model is broken or unavailable", async () => {
    const broken = setup(async () => "I cannot do that.");
    const rejected = await broken.manager.get(["BTC", "ETH", "SOL"]);
    expect(rejected.generator).toBe("template");
    expect(rejected.cached).toBe(false);
    expect(checkProgram(rejected.program)).toEqual({ ok: true, problems: [] });
    expect(broken.fallbacks[0]).toContain("model program rejected");

    const failing = setup(async () => {
      throw new Error("LLM 503");
    });
    const degraded = await failing.manager.get(["BTC", "ETH", "SOL"]);
    expect(degraded.generator).toBe("template");
    expect(failing.fallbacks[0]).toContain("LLM 503");
    failing.store.close();
    broken.store.close();
  });

  test("refresh regenerates and replaces the day's slot", async () => {
    const { store, manager, calls } = setup(async () => template);
    const first = await manager.get(["BTC", "ETH", "SOL"]);
    const refreshed = await manager.get(["BTC", "ETH", "SOL"], { refresh: true });
    expect(refreshed.cached).toBe(false);
    expect(refreshed.shareId).not.toBe(first.shareId);
    expect(calls()).toBe(2);
    expect(store.getBriefing("2026-12-25|BTC,ETH,SOL")?.shareId).toBe(refreshed.shareId);
    // The old link still renders its saved program.
    expect(store.getShare(first.shareId)).not.toBeNull();
    store.close();
  });
});
