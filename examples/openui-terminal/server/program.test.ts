import { describe, expect, test } from "bun:test";
import { checkProgram, extractProgramTitle, truncateText } from "./program";

const cleanProgram = `root = Dashboard("Short-squeeze radar", "Last hour", [kpis])
regime = Query("get_regime_map", { window: "1h" }, { counts: { new_longs: 0, short_squeeze: 0, new_shorts: 0, long_flush: 0 }, points: [] }, 30)
kpis = Row([k1])
k1 = Metric("Short-squeeze candidates", @Count(@Filter(regime.points, "regime", "==", "short_squeeze")), "number", "Price up, OI down")`;

describe("program validation", () => {
  test("accepts a clean program and extracts the Dashboard title", () => {
    expect(checkProgram(cleanProgram)).toEqual({ ok: true, problems: [] });
    expect(extractProgramTitle(cleanProgram, "fallback")).toBe("Short-squeeze radar");
  });

  test("reports orphaned and invented statements", () => {
    const orphan = checkProgram(
      'root = Dashboard("Empty", null, [note])\nnote = Note("hi")\nunused = Metric("x", 1, "number")',
    );
    expect(orphan.ok).toBe(false);
    expect(orphan.problems.some((problem) => problem.includes("unused statement: unused"))).toBe(true);

    const invented = checkProgram('root = Dashboard("Oops", null, [picker])\npicker = FormControl("Window", [])');
    expect(invented.ok).toBe(false);
    expect(invented.problems.some((problem) => problem.includes("unknown-component"))).toBe(true);
  });

  test("falls back when the title is missing, escaped or absent", () => {
    expect(extractProgramTitle('root = Dashboard("Quote \\"x\\" title", null, [])', "fallback")).toBe(
      'Quote "x" title',
    );
    expect(extractProgramTitle("root = Other(1)", "My fallback question")).toBe("My fallback question");
    expect(truncateText("  a   long\nquestion  ", 10)).toBe("a long qu…");
  });
});
