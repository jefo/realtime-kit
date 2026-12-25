/**
 * Mini eval for the OpenUI terminal prompt.
 *
 * Sends each question straight to the model with the generated system prompt,
 * streams the OpenUI Lang back, validates it with the same library schema the
 * browser renders, and reports latency, token usage and reliability.
 *
 * Usage (from the repository root):
 *   LLM_API_KEY=... bun run example:openui:eval
 *   LLM_API_KEY=... bun run example:openui:eval -- --model deepseek-v4-pro --runs 2
 *   ... -- --only funding_top,liq_24h --out /tmp/openui-eval.json
 */

import { createParser } from "@openuidev/lang-core";
import { libraryJsonSchema, systemPrompt } from "../src/lib/prompt";

const API_BASE = (
  process.env.LLM_API_BASE ??
  process.env.DEEPSEEK_API_BASE ??
  "https://api.deepseek.com/v1"
).replace(/\/$/, "");
const API_KEY = process.env.LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? "";
/** Thinking is off by default so eval runs stay fast and cheap. */
const THINKING = process.env.LLM_THINKING ?? "disabled";

function thinkingField(): Record<string, unknown> {
  return THINKING === "disabled" || THINKING === "enabled"
    ? { thinking: { type: THINKING } }
    : {};
}

interface EvalQuestion {
  id: string;
  turns: string[];
  expectedTools: string[];
  expectedComponents?: string[];
}

const QUESTIONS: EvalQuestion[] = [
  {
    id: "funding_top",
    turns: [
      "Where is funding richest right now? Show the highest-funding perpetual pairs with a table and the key numbers.",
    ],
    expectedTools: ["get_funding"],
    expectedComponents: ["FundingTable"],
  },
  {
    id: "funding_low",
    turns: [
      "Which top-volume pairs have the lowest funding right now? Show them in a table with the key metrics.",
    ],
    expectedTools: ["get_funding"],
    expectedComponents: ["FundingTable"],
  },
  {
    id: "funding_volume",
    turns: ["Show the current funding rates for the most traded perpetual pairs on Binance."],
    expectedTools: ["get_funding"],
    expectedComponents: ["FundingTable"],
  },
  {
    id: "matrix_wide",
    turns: [
      "Compare funding across Binance, OKX and Bybit for the top assets. Show the funding matrix and the widest spreads.",
    ],
    expectedTools: ["get_funding_matrix"],
    expectedComponents: ["FundingMatrixTable"],
  },
  {
    id: "matrix_specific",
    turns: [
      "Is BTC funding higher on Binance, OKX or Bybit right now? Compare BTC and ETH across the three venues.",
    ],
    expectedTools: ["get_funding_matrix"],
    expectedComponents: ["FundingMatrixTable"],
  },
  {
    id: "liq_24h",
    turns: [
      "What got liquidated in the last 24 hours? Show the totals, the hourly long/short split, the hardest-hit assets and the latest large liquidations.",
    ],
    expectedTools: ["get_liquidations"],
    expectedComponents: ["LiquidationChart", "LiquidationSymbols", "LiquidationTable"],
  },
  {
    id: "liq_hour",
    turns: [
      "How much was liquidated in the last hour, and what does the hourly series look like? Break it down by asset.",
    ],
    expectedTools: ["get_liquidations"],
    expectedComponents: ["LiquidationChart", "LiquidationSymbols"],
  },
  {
    id: "liq_recent",
    turns: ["Show the latest large liquidations with exchange, side and notional."],
    expectedTools: ["get_liquidations"],
    expectedComponents: ["LiquidationTable"],
  },
  {
    id: "liq_concentration",
    turns: [
      "Which assets were hit hardest by liquidations today? Show the long/short breakdown.",
    ],
    expectedTools: ["get_liquidations"],
    expectedComponents: ["LiquidationSymbols"],
  },
  {
    id: "followup",
    turns: [
      "Compare funding across Binance, OKX and Bybit for the top assets.",
      "Now show me the highest funding rates on Binance USD-M instead.",
    ],
    expectedTools: ["get_funding_matrix", "get_funding"],
  },
  {
    id: "regime_squeeze",
    turns: [
      "Where are the short squeezes right now? Show assets whose price rose while open interest fell over the last hour.",
    ],
    expectedTools: ["get_regime_map"],
    expectedComponents: ["RegimeScatter", "RegimeTable"],
  },
  {
    id: "regime_overview",
    turns: [
      "Show the market regime map for the last hour: how many coins sit in each quadrant?",
    ],
    expectedTools: ["get_regime_map"],
    expectedComponents: ["RegimeScatter"],
  },
  {
    id: "regime_longs_4h",
    turns: [
      "Over the last 4 hours, where are new longs building? Rank them by open-interest growth.",
    ],
    expectedTools: ["get_regime_map"],
    expectedComponents: ["RegimeScatter", "RegimeTable"],
  },
  {
    id: "no_data",
    turns: ["What was Bitcoin's all-time high price in 2021?"],
    expectedTools: [],
  },
  {
    id: "explain",
    turns: ["Explain the difference between positive and negative funding rates in two sentences."],
    expectedTools: [],
  },
];

const ALL_TOOLS = new Set([
  "get_funding",
  "get_funding_matrix",
  "get_liquidations",
  "get_regime_map",
]);
const ALL_COMPONENTS = new Set([
  "Dashboard",
  "Row",
  "Note",
  "Metric",
  "FundingTable",
  "FundingMatrixTable",
  "LiquidationChart",
  "LiquidationTable",
  "LiquidationSymbols",
  "RegimeScatter",
  "RegimeTable",
]);

interface TurnResult {
  question: string;
  program: string;
  error: string | null;
  firstTokenMs: number | null;
  totalMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  parse: {
    root: boolean;
    incomplete: boolean;
    errors: Array<{ code: string; message: string }>;
    unresolved: string[];
    orphaned: string[];
    clean: boolean;
  };
  tools: { called: string[]; unknown: string[]; mutations: number };
  components: { used: string[]; missingExpected: string[] };
  passed: boolean;
  expectedToolsMet: boolean;
}

interface QuestionResult {
  id: string;
  runs: number;
  turns: TurnResult[];
  passed: boolean;
}

function parseArgs(argv: string[]) {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") continue;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = "true";
      }
    }
  }
  return args;
}

function extractToolCalls(program: string): TurnResult["tools"] {
  const called: string[] = [];
  for (const match of program.matchAll(/Query\(\s*"([^"]+)"/g)) called.push(match[1]);
  const unknown = called.filter((name) => !ALL_TOOLS.has(name));
  const mutations = (program.match(/\bMutation\(/g) ?? []).length;
  return { called: [...new Set(called)], unknown: [...new Set(unknown)], mutations };
}

function extractComponents(program: string): string[] {
  const used: string[] = [];
  for (const match of program.matchAll(/\b([A-Z][A-Za-z0-9_]*)\s*\(/g)) {
    const name = match[1];
    if (ALL_COMPONENTS.has(name)) used.push(name);
  }
  return [...new Set(used)];
}

function validate(program: string, parser: ReturnType<typeof createParser>) {
  const result = parser.parse(program);
  const errors = result.meta.errors.map((error) => ({
    code: error.code,
    message: error.message,
  }));
  const clean =
    result.root !== null &&
    !result.meta.incomplete &&
    errors.length === 0 &&
    result.meta.unresolved.length === 0 &&
    result.meta.orphaned.length === 0;
  return {
    root: result.root !== null,
    incomplete: result.meta.incomplete,
    errors,
    unresolved: result.meta.unresolved,
    orphaned: result.meta.orphaned,
    clean,
  };
}

async function callModel(
  messages: Array<{ role: string; content: string }>,
  model: string,
  temperature: number,
): Promise<{
  program: string;
  firstTokenMs: number | null;
  totalMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
}> {
  const started = performance.now();
  const response = await fetch(`${API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      authorization: `Bearer ${API_KEY}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: systemPrompt }, ...messages],
      stream: true,
      stream_options: { include_usage: true },
      temperature,
      max_tokens: 4096,
      ...thinkingField(),
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw new Error(`model HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let program = "";
  let firstTokenMs: number | null = null;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;

  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let payload: {
      choices?: Array<{ delta?: { content?: unknown } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    const content = payload.choices?.[0]?.delta?.content;
    if (typeof content === "string" && content.length > 0) {
      if (firstTokenMs === null) firstTokenMs = performance.now() - started;
      program += content;
    }
    if (payload.usage) {
      promptTokens = payload.usage.prompt_tokens ?? promptTokens;
      completionTokens = payload.usage.completion_tokens ?? completionTokens;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      consumeLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer);

  return {
    program,
    firstTokenMs,
    totalMs: performance.now() - started,
    promptTokens,
    completionTokens,
  };
}

const args = parseArgs(process.argv.slice(2));
const model = args.model ?? process.env.LLM_MODEL ?? "deepseek-flash";
const runs = Math.max(1, Number(args.runs ?? 1));
const temperature = Number(args.temperature ?? 0.2);
const only = args.only ? new Set(args.only.split(",").map((id) => id.trim())) : null;
const questions = only ? QUESTIONS.filter((question) => only.has(question.id)) : QUESTIONS;

if (!API_KEY) {
  console.error("LLM_API_KEY (or DEEPSEEK_API_KEY) is required to run the eval.");
  process.exit(1);
}

const parser = createParser(libraryJsonSchema, "Dashboard");
const results: QuestionResult[] = [];
const systemChars = systemPrompt.length;

console.log(
  `OpenUI terminal eval · model=${model} · runs=${runs} · temperature=${temperature} · thinking=${THINKING}`,
);
console.log(`System prompt: ${systemChars} chars · questions: ${questions.length}\n`);

for (const question of questions) {
  let allRunsPassed = true;
  const allTurns: TurnResult[] = [];

  for (let run = 0; run < runs; run += 1) {
    const messages: Array<{ role: string; content: string }> = [];
    const runTools = new Set<string>();
    let runPassed = true;

    for (const userTurn of question.turns) {
      messages.push({ role: "user", content: userTurn });
      const started = performance.now();
      let turn: TurnResult;

      try {
        const output = await callModel(messages, model, temperature);
        const parse = validate(output.program, parser);
        const tools = extractToolCalls(output.program);
        const components = extractComponents(output.program);
        for (const name of tools.called) runTools.add(name);
        const expectedToolsMet =
          question.turns.length === 1
            ? question.expectedTools.every((tool) => tools.called.includes(tool))
            : true;
        const missingExpected = (question.expectedComponents ?? []).filter(
          (component) => !components.includes(component),
        );
        const passed =
          parse.clean &&
          expectedToolsMet &&
          tools.unknown.length === 0 &&
          tools.mutations === 0 &&
          output.program.trim().length > 0;

        turn = {
          question: userTurn,
          program: output.program,
          error: null,
          firstTokenMs: output.firstTokenMs,
          totalMs: output.totalMs,
          promptTokens: output.promptTokens,
          completionTokens: output.completionTokens,
          parse,
          tools,
          components: { used: components, missingExpected },
          passed,
          expectedToolsMet,
        };
        messages.push({ role: "assistant", content: output.program });
      } catch (error) {
        turn = {
          question: userTurn,
          program: "",
          error: error instanceof Error ? error.message : String(error),
          firstTokenMs: null,
          totalMs: performance.now() - started,
          promptTokens: null,
          completionTokens: null,
          parse: { root: false, incomplete: true, errors: [], unresolved: [], orphaned: [], clean: false },
          tools: { called: [], unknown: [], mutations: 0 },
          components: { used: [], missingExpected: question.expectedComponents ?? [] },
          passed: false,
          expectedToolsMet: false,
        };
        messages.push({ role: "assistant", content: "" });
      }

      allTurns.push(turn);
      if (!turn.passed) runPassed = false;
    }

    if (question.turns.length > 1) {
      const missingTools = question.expectedTools.filter((tool) => !runTools.has(tool));
      const lastTurn = allTurns[allTurns.length - 1];
      lastTurn.expectedToolsMet = missingTools.length === 0;
      if (missingTools.length > 0) {
        lastTurn.passed = false;
        runPassed = false;
      }
    }

    if (!runPassed) allRunsPassed = false;
  }

  results.push({ id: question.id, runs, turns: allTurns, passed: allRunsPassed });

  const turn = allTurns[0];
  const status = allRunsPassed ? "PASS" : "FAIL";
  const ft = turn.firstTokenMs === null ? "—" : `${Math.round(turn.firstTokenMs)}ms`;
  const comps = turn.components.used.join(",");
  const flags: string[] = [];
  if (turn.error) flags.push(`error=${turn.error}`);
  if (turn.parse.errors.length) flags.push(`errors=${turn.parse.errors.map((e) => e.code).join("|")}`);
  if (turn.parse.orphaned.length) flags.push(`orphaned=${turn.parse.orphaned.join("|")}`);
  if (turn.parse.unresolved.length) flags.push(`unresolved=${turn.parse.unresolved.join("|")}`);
  if (turn.parse.incomplete) flags.push("incomplete");
  if (!turn.expectedToolsMet) flags.push("missing-tool");
  if (turn.tools.unknown.length) flags.push(`unknown-tool=${turn.tools.unknown.join("|")}`);
  if (turn.tools.mutations) flags.push("mutation");
  if (turn.components.missingExpected.length) flags.push(`missing-comp=${turn.components.missingExpected.join("|")}`);
  console.log(
    `${status} ${question.id.padEnd(17)} ${String(Math.round(turn.totalMs)).padStart(5)}ms  ttft ${ft.padStart(6)}  tools[${turn.tools.called.join(",")}]  comps[${comps}]${flags.length ? `  ${flags.join(" ")}` : ""}`,
  );
}

const turns = results.flatMap((result) => result.turns);
const passedQuestions = results.filter((result) => result.passed).length;
const cleanTurns = turns.filter((turn) => turn.parse.clean).length;
const toolTurns = turns.filter((turn) => turn.expectedToolsMet).length;
const errorsByCode = new Map<string, number>();
for (const turn of turns) for (const error of turn.parse.errors) errorsByCode.set(error.code, (errorsByCode.get(error.code) ?? 0) + 1);
const orphanedTurns = turns.filter((turn) => turn.parse.orphaned.length > 0).length;
const unresolvedTurns = turns.filter((turn) => turn.parse.unresolved.length > 0).length;
const componentMisses = turns.filter((turn) => turn.components.missingExpected.length > 0).length;
const latencies = turns.map((turn) => turn.totalMs).sort((a, b) => a - b);
const firstTokens = turns.map((turn) => turn.firstTokenMs).filter((value): value is number => value !== null);
const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const percentile = (values: number[], p: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
};
const completionTokens = turns.map((turn) => turn.completionTokens).filter((value): value is number => value !== null);
const promptTokens = turns.flatMap((turn) => (turn.promptTokens === null ? [] : [turn.promptTokens]));
const firstTurnCompletions = results.flatMap((result) => {
  const firstTurns = result.turns.filter((_, index) => index % Math.max(1, result.runs) === 0);
  return firstTurns.map((turn) => turn.completionTokens).filter((value): value is number => value !== null);
});

console.log("\nSummary");
console.log(`  questions passed:     ${passedQuestions}/${results.length}`);
console.log(`  turns parse clean:    ${cleanTurns}/${turns.length}  (orphaned ${orphanedTurns}, unresolved ${unresolvedTurns})`);
console.log(`  expected tools hit:   ${toolTurns}/${turns.length}`);
console.log(`  expected components:  ${turns.length - componentMisses}/${turns.length}`);
console.log(`  parse errors:         ${errorsByCode.size ? [...errorsByCode.entries()].map(([code, n]) => `${code}×${n}`).join(", ") : "none"}`);
console.log(`  total latency:        mean ${Math.round(mean(latencies))}ms · p50 ${Math.round(percentile(latencies, 50))}ms · p95 ${Math.round(percentile(latencies, 95))}ms`);
console.log(`  first token:          mean ${Math.round(mean(firstTokens))}ms · p95 ${Math.round(percentile(firstTokens, 95))}ms`);
if (completionTokens.length) {
  console.log(
    `  completion tokens:    mean ${Math.round(mean(completionTokens))} · max ${Math.max(...completionTokens)}${promptTokens.length ? ` · prompt ${Math.round(mean(promptTokens))} tokens` : ""}`,
  );
}
if (firstTurnCompletions.length) {
  console.log(`  first-turn tokens:    mean ${Math.round(mean(firstTurnCompletions))}`);
}

if (args.out) {
  const payload = {
    meta: {
      model,
      runs,
      temperature,
      thinking: THINKING,
      systemPromptChars: systemChars,
      ranAt: new Date().toISOString(),
      apiBase: API_BASE,
    },
    summary: {
      passedQuestions,
      totalQuestions: results.length,
      cleanTurns,
      totalTurns: turns.length,
      toolTurns,
      errorsByCode: Object.fromEntries(errorsByCode),
      meanLatencyMs: Math.round(mean(latencies)),
      p95LatencyMs: Math.round(percentile(latencies, 95)),
      meanFirstTokenMs: Math.round(mean(firstTokens)),
    },
    results,
  };
  await Bun.write(args.out, JSON.stringify(payload, null, 2));
  console.log(`\nWrote ${args.out}`);
}

process.exit(passedQuestions === results.length ? 0 : 1);
