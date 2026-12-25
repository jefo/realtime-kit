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
        cta_click: 0,
        fork_started: 0,
      });

      expect(store.recordView(id)).toBe(true);
      expect(store.recordView(id)).toBe(true);
      expect(store.recordEvent(id, "cta_click")).toBe(true);
      expect(store.recordEvent(id, "fork_started")).toBe(true);

      stats = store.getStats(id);
      expect(stats?.counts).toEqual({
        share_created: 1,
        shared_view: 2,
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
      first.close();

      const second = new ShareStore(path);
      const loaded = second.getShare(kept);
      expect(loaded?.question).toBe(sample.question);
      expect(loaded?.program).toBe(sample.program);
      expect(second.getStats(kept)?.counts).toEqual({
        share_created: 1,
        shared_view: 1,
        cta_click: 1,
        fork_started: 0,
      });
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
