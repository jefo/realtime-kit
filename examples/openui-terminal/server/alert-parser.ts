import { AlertRuleSchema, describeRule, type AlertRule } from "../src/lib/alert-rule";

export interface AlertChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AlertCompleteOptions {
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export type AlertComplete = (
  messages: AlertChatMessage[],
  options?: AlertCompleteOptions,
) => Promise<string>;

export type AlertParseResult =
  | { ok: true; rule: AlertRule; description: string }
  | {
      ok: false;
      kind: "unsupported" | "invalid" | "model";
      message: string;
      details?: string[];
    };

export const ALERT_PARSER_SYSTEM = `You convert a trader's alert request into ONE strict JSON object for a deterministic alert engine. Output JSON only — no markdown fences, no commentary.

Supported metrics (exactly these; do not invent names or fields):
1. funding_rate — current 8h funding percent on one venue:
   {"metric":"funding_rate","asset":"BTC","venue":"okx"|"binance"|"bybit","op":op,"value":number}
   value is percent per 8h (0.05 means 0.05%). If no venue is named use "binance". If the user gives APR, convert with per8h = APR / 1095.
2. funding_spread — max minus min funding percent across venues for one asset:
   {"metric":"funding_spread","asset":"BTC","op":op,"value":number}
3. price_change — percent price change over a window:
   {"metric":"price_change","asset":"BTC","window":"15m"|"1h"|"4h","op":op,"value":number}
   "drops/falls by 2% in an hour" → op "<", value -2, window "1h"; "rises 3%" → op ">", value 3.
4. oi_change — percent open-interest change over a window:
   {"metric":"oi_change","asset":"ETH","window":"15m"|"1h"|"4h","op":op,"value":number}
5. liquidation_total — USD liquidations over a window:
   {"metric":"liquidation_total","asset":"ALL"|"BTC"|...,"window":"1h"|"4h"|"12h"|"24h","op":op,"value":number}
   "ALL" means all major pairs; 5M USD → 5000000; 1B USD → 1000000000.
6. regime — regime-map quadrant for an asset over a window:
   {"metric":"regime","asset":"BTC","window":"15m"|"1h"|"4h","op":"=="|"!=","value":"new_longs"|"short_squeeze"|"new_shorts"|"long_flush"}
   Quadrants: new_longs = price up + OI up; short_squeeze = price up + OI down; new_shorts = price down + OI up; long_flush = price down + OI down.

Numeric operators: ">" | ">=" | "<" | "<=".

Output shape: {"title":"short title up to 80 chars","logic":"AND"|"OR","conditions":[condition,...],"cooldownSec":number}

Rules:
- Asset = uppercase base symbol without USDT/perp suffixes (BTCUSDT, BTC-USDT-SWAP → BTC).
- 1–4 conditions. "AND" when all must hold, "OR" when any. One condition → "AND".
- cooldownSec default 1800. Honour "не чаще раза в час" → 3600, "раз в 15 минут" → 900, "once a day" → 86400; allowed range 60..86400.
- Use only supported windows. If the user names an unsupported shorter window (e.g. liquidations in 15m), pick the nearest supported window (1h). If no window is named: "1h" for price_change/oi_change/regime, "24h" for liquidation_total.
- Requests may be in English or Russian; write title in the request's language.
- If the request is not an alert about these markets/metrics or cannot be expressed with them, return {"unsupported":true,"reason":"short explanation"}.

Examples:
{"title":"BTC OKX funding spike","logic":"AND","conditions":[{"metric":"funding_rate","asset":"BTC","venue":"okx","op":">","value":0.05}],"cooldownSec":1800}
{"title":"BTC dump 1.5% in an hour","logic":"AND","conditions":[{"metric":"price_change","asset":"BTC","window":"1h","op":"<","value":-1.5}],"cooldownSec":1800}
{"title":"ETH open interest jump","logic":"AND","conditions":[{"metric":"oi_change","asset":"ETH","window":"4h","op":">","value":5}],"cooldownSec":1800}
{"title":"Liquidation cascade","logic":"AND","conditions":[{"metric":"liquidation_total","asset":"ALL","window":"1h","op":">","value":20000000}],"cooldownSec":1800}
{"title":"BTC short squeeze watch","logic":"AND","conditions":[{"metric":"regime","asset":"BTC","window":"1h","op":"==","value":"short_squeeze"}],"cooldownSec":3600}`;

/** Pull the JSON object out of a raw or fenced model reply. */
export function extractAlertJson(raw: string): unknown {
  let value = raw.trim();
  const fence = value.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) value = fence[1].trim();
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object found");
  return JSON.parse(value.slice(start, end + 1)) as unknown;
}

export async function parseAlertWithModel(
  text: string,
  complete: AlertComplete,
): Promise<AlertParseResult> {
  const request = text.trim();
  const messages: AlertChatMessage[] = [
    { role: "system", content: ALERT_PARSER_SYSTEM },
    { role: "user", content: request },
  ];
  let details: string[] = [];

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let raw: string;
    try {
      raw = await complete(messages, { json: true, temperature: 0 });
    } catch (error) {
      return {
        ok: false,
        kind: "model",
        message: `Model request failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    let parsed: unknown;
    try {
      parsed = extractAlertJson(raw);
    } catch {
      details = ["response was not a JSON object"];
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        {
          role: "user",
          content: "That was not a JSON object. Return only one valid JSON object, no prose or fences.",
        },
      );
      continue;
    }

    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { unsupported?: unknown }).unsupported === true
    ) {
      const reason = (parsed as { reason?: unknown }).reason;
      return {
        ok: false,
        kind: "unsupported",
        message:
          typeof reason === "string" && reason.trim()
            ? reason.trim().slice(0, 300)
            : "This request cannot be expressed as a supported alert.",
      };
    }

    const result = AlertRuleSchema.safeParse(parsed);
    if (result.success) {
      return { ok: true, rule: result.data, description: describeRule(result.data) };
    }
    details = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "rule"}: ${issue.message}`,
    );
    messages.push(
      { role: "assistant", content: raw.slice(0, 2000) },
      {
        role: "user",
        content: `Your JSON failed validation: ${details.join("; ")}. Fix it and return only the corrected JSON object.`,
      },
    );
  }

  return {
    ok: false,
    kind: "invalid",
    message: "Could not turn that request into a valid alert rule.",
    details,
  };
}
