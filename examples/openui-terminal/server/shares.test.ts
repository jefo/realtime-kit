import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ShareStore, isShareId } from "./shares";

const sample = {
  question: "Where are the short squeezes right now?",
  program: 'root = Dashboard("Short-squeeze radar", "Last hour", [kpis])\nkpis = Row([k1])\nk1 = Metric("Candidates", 7, "number")',
  title: "Short-squeeze radar",
};

describe("ShareStore", () => {
  test("creates an unguessable id and returns the stored screen", () => {
    const store = new ShareStore(":memory:");
    try {
      const created = store.createShare(sample);
      expect(isShareId(created.id)).toBe(true);
      expect(created.id.length).toBe(12);
      expect(created.title).toBe(sample.title);
      expect(created.createdAt).toBeGreaterThan(0);

      const loaded = store.getShare(created.id);
      expect(loaded).toEqual(created);
      expect(store.getShare("unknown-id-123")).toBeNull();
      expect(store.getShare("../etc/passwd")).toBeNull();
      expect(store.getShare("")).toBeNull();
    } finally {
      store.close();
    }
  });

  test("records the share funnel: created → view → cta → fork", () => {
    const store = new ShareStore(":memory:");
    try {
      const { id } = store.createShare(sample);

      let stats = store.getStats(id);
      expect(stats?.counts).toEqual({
        share_created: 1,
        shared_view: 0,
        brief_view: 0,
        cta_click: 0,
        fork_started: 0,
      });

      expect(store.recordView(id)).toBe(true);
      expect(store.recordView(id)).toBe(true);
      expect(store.recordEvent(id, "cta_click")).toBe(true);
      expect(store.recordEvent(id, "fork_started")).toBe(true);
      expect(store.recordEvent(id, "brief_view")).toBe(true);

      stats = store.getStats(id);
      expect(stats?.counts).toEqual({
        share_created: 1,
        shared_view: 2,
        brief_view: 1,
        cta_click: 1,
        fork_started: 1,
      });
      expect(stats?.title).toBe(sample.title);

      expect(store.recordView("missing-id-1")).toBe(false);
      expect(store.recordEvent("missing-id-1", "cta_click")).toBe(false);
      expect(store.getStats("missing-id-1")).toBeNull();
    } finally {
      store.close();
    }
  });

  test("ids are unique and screens survive a reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "rtk-shares-"));
    const path = join(dir, "shares.db");
    try {
      const first = new ShareStore(path);
      const ids = new Set<string>();
      for (let i = 0; i < 25; i += 1) {
        const record = first.createShare({ ...sample, title: `Screen ${i}` });
        ids.add(record.id);
        if (i === 0) {
          first.recordView(record.id);
          first.recordEvent(record.id, "cta_click");
        }
      }
      expect(ids.size).toBe(25);
      const kept = [...ids][0];
      first.saveBriefing({
        slot: "2026-12-25|BTC,ETH,SOL",
        shareId: kept,
        watchlist: ["BTC", "ETH", "SOL"],
        generator: "model",
      });
      first.close();

      const second = new ShareStore(path);
      const loaded = second.getShare(kept);
      expect(loaded?.question).toBe(sample.question);
      expect(loaded?.program).toBe(sample.program);
      expect(second.getStats(kept)?.counts).toEqual({
        share_created: 1,
        shared_view: 1,
        brief_view: 0,
        cta_click: 1,
        fork_started: 0,
      });
      expect(second.getBriefing("2026-12-25|BTC,ETH,SOL")).toMatchObject({
        shareId: kept,
        watchlist: ["BTC", "ETH", "SOL"],
        generator: "model",
      });
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("briefings are stored per slot and replaced on refresh", () => {
    const store = new ShareStore(":memory:");
    try {
      expect(store.getBriefing("2026-12-25|BTC,ETH,SOL")).toBeNull();
      const first = store.createShare({ ...sample, title: "Briefing v1" });
      const second = store.createShare({ ...sample, title: "Briefing v2" });
      const slot = "2026-12-25|BTC,ETH,SOL";

      store.saveBriefing({ slot, shareId: first.id, watchlist: ["BTC", "ETH", "SOL"], generator: "model" });
      expect(store.getBriefing(slot)?.shareId).toBe(first.id);

      store.saveBriefing({ slot, shareId: second.id, watchlist: ["BTC", "ETH"], generator: "template" });
      const replaced = store.getBriefing(slot);
      expect(replaced?.shareId).toBe(second.id);
      expect(replaced?.watchlist).toEqual(["BTC", "ETH"]);
      expect(replaced?.generator).toBe("template");

      expect(store.getBriefing("2026-12-26|BTC,ETH,SOL")).toBeNull();

      const funnel = store.getShareFunnel();
      expect(funnel.total).toBe(2);
      expect(funnel.events).toMatchObject({ share_created: 2, shared_view: 0 });
      const stats = store.getBriefingStats("2026-12-25");
      expect(stats).toEqual({ total: 1, today: 1, model: 0, template: 1 });
    } finally {
      store.close();
    }
  });
});
