import { describe, expect, test } from "bun:test";
import { AlertRuleSchema } from "../src/lib/alert-rule";
import {
  extractAlertJson,
  parseAlertWithModel,
  type AlertChatMessage,
} from "./alert-parser";

const validRuleJson = JSON.stringify({
  title: "BTC OKX funding spike",
  logic: "AND",
  conditions: [{ metric: "funding_rate", asset: "btc", venue: "okx", op: ">", value: 0.05 }],
  cooldownSec: 1800,
});

describe("alert parser", () => {
  test("extracts JSON from raw, fenced and chatty replies", () => {
    expect(extractAlertJson(validRuleJson)).toMatchObject({ title: "BTC OKX funding spike" });
    expect(extractAlertJson(`Here is the rule:\n\`\`\`json\n${validRuleJson}\n\`\`\``)).toMatchObject({
      title: "BTC OKX funding spike",
    });
    expect(extractAlertJson(`Sure: ${validRuleJson} hope this helps`)).toMatchObject({
      title: "BTC OKX funding spike",
    });
    expect(() => extractAlertJson("no json here")).toThrow();
  });

  test("returns a validated rule and passes JSON mode to the model", async () => {
    const calls: Array<{ messages: AlertChatMessage[]; options?: unknown }> = [];
    const result = await parseAlertWithModel("alert me when BTC funding on OKX is above 0.05%", async (messages, options) => {
      calls.push({ messages, options });
      return validRuleJson;
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rule).toEqual(AlertRuleSchema.parse(JSON.parse(validRuleJson)));
      expect(result.rule.conditions[0]).toMatchObject({ asset: "BTC" });
      expect(result.description).toBe("BTC OKX funding (8h) > 0.05%");
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toMatchObject({ json: true });
    expect(calls[0].messages[0].role).toBe("system");
    expect(calls[0].messages[1]).toEqual({
      role: "user",
      content: "alert me when BTC funding on OKX is above 0.05%",
    });
  });

  test("retries once with validation feedback, then succeeds", async () => {
    const calls: AlertChatMessage[][] = [];
    const result = await parseAlertWithModel("when BTC pumps 2% in an hour", async (messages) => {
      calls.push(messages);
      if (calls.length === 1) {
        return JSON.stringify({
          title: "bad",
          conditions: [{ metric: "price_change", asset: "BTC", window: "2h", op: ">", value: 2 }],
        });
      }
      return validRuleJson;
    });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].some((message) => message.content.includes("failed validation"))).toBe(true);
    expect(calls[1].some((message) => message.role === "assistant")).toBe(true);
  });

  test("surfaces unsupported, invalid and model failures", async () => {
    const unsupported = await parseAlertWithModel("what is the weather?", async () =>
      JSON.stringify({ unsupported: true, reason: "Not a market alert." }),
    );
    expect(unsupported).toMatchObject({ ok: false, kind: "unsupported", message: "Not a market alert." });

    const invalid = await parseAlertWithModel("nonsense", async () =>
      JSON.stringify({ title: "x", conditions: [] }),
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.kind).toBe("invalid");
      expect(invalid.details?.length).toBeGreaterThan(0);
    }

    const failed = await parseAlertWithModel("anything", async () => {
      throw new Error("LLM 401");
    });
    expect(failed).toMatchObject({ ok: false, kind: "model" });
    if (!failed.ok) expect(failed.message).toContain("LLM 401");
  });
});
