import { fileURLToPath } from "node:url";
import { AlertRuleSchema } from "./src/lib/alert-rule";
import { systemPrompt } from "./src/lib/prompt";
import { parseAlertWithModel } from "./server/alert-parser";
import { AlertEngine, AlertStore, loadMarketSnapshot } from "./server/alerts";
import {
  BriefingManager,
  normalizeWatchlist,
  type BriefingMessage,
} from "./server/briefings";
import {
  checkProgram,
  extractProgramTitle,
  truncateText,
} from "./server/program";
import {
  DailyBudget,
  RateLimiter,
  envInt,
  isAdmin,
  resolveClientIp,
  utcDay,
} from "./server/guard";
import { ShareStore, isShareId, type ClientShareEvent } from "./server/shares";

/**
 * OpenUI terminal server:
 *   POST /api/ask                  — streams OpenUI Lang from the model (plain text)
 *   GET  /api/meta                 — model + configuration for the UI
 *   POST /api/shares               — saves a clean OpenUI Lang screen, returns { id, url }
 *   GET  /api/shares/:id           — shared screen payload (records shared_view)
 *   GET  /api/shares/:id/stats     — funnel counters for one shared screen
 *   POST /api/events               — cta_click / fork_started for a shared screen
 *   GET  /d/:id                    — SPA shell with per-screen title / OG meta
 *   *    /api/*, /rt/*, /udf/*     — proxied to the Realtime Kit live server
 *   GET  *                         — built Vite demo from ./dist
 *
 * Env: LLM_API_KEY (or DEEPSEEK_API_KEY), LLM_MODEL, LLM_API_BASE, LLM_THINKING,
 *      RTK_URL, PORT, SHARE_DB.
 */

const PORT = Number(process.env.PORT ?? 8792);
const RTK_URL = (process.env.RTK_URL ?? "http://localhost:8791").replace(/\/$/, "");
const LLM_API_BASE = (
  process.env.LLM_API_BASE ??
  process.env.DEEPSEEK_API_BASE ??
  "https://api.deepseek.com/v1"
).replace(/\/$/, "");
const LLM_MODEL = process.env.LLM_MODEL ?? "deepseek-flash";
const LLM_API_KEY = process.env.LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? "";
const LLM_MAX_TOKENS = Number(process.env.LLM_MAX_TOKENS ?? 4096);
const LLM_TEMPERATURE = Number(process.env.LLM_TEMPERATURE ?? 0.2);
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 120_000);
/** "disabled" (default) or "enabled" → sent as {"thinking": {"type": …}}; anything else omits the field. */
const LLM_THINKING = process.env.LLM_THINKING ?? "disabled";

function thinkingField(): Record<string, unknown> {
  return LLM_THINKING === "disabled" || LLM_THINKING === "enabled"
    ? { thinking: { type: LLM_THINKING } }
    : {};
}

const SHARE_DB =
  process.env.SHARE_DB ?? fileURLToPath(new URL("./data/shares.db", import.meta.url));
const ALERT_EVAL_MS = Number(process.env.ALERT_EVAL_MS ?? 15_000);
const TELEGRAM_BOT_TOKEN =
  process.env.TELEGRAM_BOT_TOKEN ?? process.env.ALERT_TELEGRAM_BOT_TOKEN ?? "";
const TELEGRAM_CHAT_ID =
  process.env.TELEGRAM_CHAT_ID ?? process.env.ALERT_TELEGRAM_CHAT_ID ?? "";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? "";
const TRUST_PROXY = ["1", "true", "yes"].includes((process.env.TRUST_PROXY ?? "").toLowerCase());
const LIMITS = {
  rate: {
    globalPerMin: envInt("RL_GLOBAL_PER_MIN", 300),
    askPerMin: envInt("RL_ASK_PER_MIN", 6),
    briefPerMin: envInt("RL_BRIEF_PER_MIN", 15),
    parsePerMin: envInt("RL_PARSE_PER_MIN", 8),
    sharesPerMin: envInt("RL_SHARES_PER_MIN", 20),
  },
  daily: {
    askGlobal: envInt("LLM_ASK_MAX_PER_DAY", 200),
    askIp: envInt("LLM_ASK_MAX_PER_IP_PER_DAY", 30),
    briefGlobal: envInt("LLM_BRIEF_MAX_PER_DAY", 80),
    briefIp: envInt("LLM_BRIEF_MAX_PER_IP_PER_DAY", 12),
    parseGlobal: envInt("LLM_PARSE_MAX_PER_DAY", 120),
    parseIp: envInt("LLM_PARSE_MAX_PER_IP_PER_DAY", 20),
    sharesIp: envInt("SHARES_MAX_PER_IP_PER_DAY", 100),
  },
};
const rateLimiter = new RateLimiter();
const dailyBudget = new DailyBudget(SHARE_DB);
type ModelKind = "ask" | "brief" | "parse";
const MAX_SHARE_QUESTION_CHARS = 600;
const MAX_SHARE_PROGRAM_CHARS = 20_000;
const shareStore = new ShareStore(SHARE_DB);
let briefingManager: BriefingManager;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function rateLimited(message: string, retryAfterSec: number): Response {
  const response = json({ error: message }, 429);
  response.headers.set("retry-after", String(Math.max(1, Math.ceil(retryAfterSec))));
  return response;
}

function enforceRate(bucket: string, ip: string, limit: number): Response | null {
  const result = rateLimiter.hit(`${bucket}:${ip}`, limit, 60_000);
  if (result.allowed) return null;
  return rateLimited(
    `Too many requests (${bucket}). Retry in ${result.retryAfterSec}s.`,
    result.retryAfterSec,
  );
}

/**
 * Consumes one model-call unit from the per-IP and global daily budgets.
 * Returns a ready-to-show message when either cap is exhausted.
 */
function consumeModelBudget(kind: ModelKind, ip: string): string | null {
  const day = utcDay();
  const limits =
    kind === "ask"
      ? { ip: LIMITS.daily.askIp, global: LIMITS.daily.askGlobal }
      : kind === "brief"
        ? { ip: LIMITS.daily.briefIp, global: LIMITS.daily.briefGlobal }
        : { ip: LIMITS.daily.parseIp, global: LIMITS.daily.parseGlobal };
  const perIp = dailyBudget.consume(`ip:${ip}:${kind}`, limits.ip, day);
  if (!perIp.allowed) {
    return `Daily ${kind} model budget for this address is exhausted (${perIp.limit}/day). It resets at 00:00 UTC.`;
  }
  const global = dailyBudget.consume(kind, limits.global, day);
  if (!global.allowed) {
    return `The pilot's daily ${kind} model budget is exhausted. It resets at 00:00 UTC — the morning briefing still works without the model.`;
  }
  return null;
}

type ChatRole = "user" | "assistant";
interface ChatMessage {
  role: ChatRole;
  content: string;
}

const MAX_TURNS = 8;
const MAX_CONTENT_CHARS = 8_000;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function parseMessages(body: unknown): ChatMessage[] | string {
  if (!body || typeof body !== "object") return "Expected a JSON object with messages";
  const raw = (body as { messages?: unknown }).messages;
  if (!Array.isArray(raw) || raw.length === 0) return "messages must be a non-empty array";
  if (raw.length > MAX_TURNS) return `Too many messages (max ${MAX_TURNS})`;

  const messages: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return "Each message must be an object";
    const { role, content } = item as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") return "Message role must be user or assistant";
    if (typeof content !== "string" || content.trim() === "") return "Message content must be a non-empty string";
    if (content.length > MAX_CONTENT_CHARS) return `Message content is too long (max ${MAX_CONTENT_CHARS} chars)`;
    messages.push({ role, content });
  }
  if (messages[messages.length - 1]?.role !== "user") return "The last message must come from the user";
  return messages;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function replaceMeta(
  html: string,
  options: { title?: string; description?: string },
): string {
  let output = html;
  if (options.title) {
    const title = escapeHtml(options.title);
    output = output.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${title}</title>`);
    output = output.replace(
      /(<meta\s+property="og:title"\s+content=")[^"]*(")/,
      (_match, before: string, after: string) => `${before}${title}${after}`,
    );
  }
  if (options.description) {
    const description = escapeHtml(options.description);
    output = output.replace(
      /(<meta\s+name="description"\s+content=")[^"]*(")/,
      (_match, before: string, after: string) => `${before}${description}${after}`,
    );
    output = output.replace(
      /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
      (_match, before: string, after: string) => `${before}${description}${after}`,
    );
  }
  return output;
}

async function readJsonBody(request: Request, maxChars: number): Promise<unknown> {
  const text = await request.text();
  if (text.length > maxChars) throw new HttpError(413, "Request body is too large");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

/** Non-streaming completion used to compose briefings and parse alert rules. */
async function completeChat(
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  options: { json?: boolean; temperature?: number; maxTokens?: number } = {},
): Promise<string> {
  if (!LLM_API_KEY) throw new Error("LLM_API_KEY is not set");
  const payload: Record<string, unknown> = {
    model: LLM_MODEL,
    messages,
    stream: false,
    temperature: options.temperature ?? 0.3,
    max_tokens: options.maxTokens ?? 2500,
    ...thinkingField(),
  };
  if (options.json) payload.response_format = { type: "json_object" };
  const response = await fetch(`${LLM_API_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`LLM ${response.status}: ${text.slice(0, 200)}`);
  }
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : "";
}

briefingManager = new BriefingManager({
  store: shareStore,
  complete: completeChat,
  systemPrompt,
  onFallback: (reason) => console.warn(`[brief] template fallback: ${reason}`),
});

async function handleBrief(request: Request, ip: string): Promise<Response> {
  const body = await readJsonBody(request, 4_000);
  const input =
    body && typeof body === "object"
      ? (body as { watchlist?: unknown; refresh?: unknown })
      : {};
  // Budget is consumed only when a new program would actually call the model;
  // cache hits stay free. Exhaustion falls back to the deterministic template.
  const complete = async (messages: BriefingMessage[]): Promise<string> => {
    const exhaustion = consumeModelBudget("brief", ip);
    if (exhaustion) throw new HttpError(429, exhaustion);
    return await completeChat(messages);
  };
  return json(
    await briefingManager.get(normalizeWatchlist(input.watchlist), {
      refresh: input.refresh === true,
      complete,
    }),
  );
}

const alertStore = new AlertStore(SHARE_DB);

/** Sends fired alerts to Telegram when configured; otherwise they stay in the local inbox. */
async function deliverAlert(
  alert: { title: string },
  trigger: { summary: string; ts: number },
): Promise<string> {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return "local";
  const link = PUBLIC_BASE_URL ? `\n${PUBLIC_BASE_URL}/alerts` : "";
  const response = await fetch(
    `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: `🔔 ${alert.title}\n${trigger.summary}${link}`,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) throw new Error(`Telegram HTTP ${response.status}`);
  return "telegram";
}

const alertEngine = new AlertEngine({
  store: alertStore,
  loadSnapshot: (windows) => loadMarketSnapshot(RTK_URL, windows),
  deliver: deliverAlert,
  intervalMs: ALERT_EVAL_MS,
  log: (message) => console.log(message),
});

/** Admin summary for the pilot: funnel counters, budget usage and guard mode. */
function opsResponse(): Response {
  const now = Date.now();
  const day = utcDay(now);
  return json({
    generatedAt: now,
    day,
    uptimeSec: Math.round(process.uptime()),
    shares: shareStore.getShareFunnel(),
    briefings: shareStore.getBriefingStats(day),
    alerts: alertStore.getSummary(now),
    llm: {
      usedToday: dailyBudget.summary(day, ["ask", "brief", "parse"]),
      limits: {
        ask: LIMITS.daily.askGlobal,
        brief: LIMITS.daily.briefGlobal,
        parse: LIMITS.daily.parseGlobal,
      },
    },
    guard: {
      adminTokenSet: ADMIN_TOKEN.length > 0,
      trustProxy: TRUST_PROXY,
    },
  });
}

async function handleAlertParse(request: Request, ip: string): Promise<Response> {
  if (!LLM_API_KEY) {
    return json({ error: "LLM_API_KEY is not set on the server; alerts need a model once to parse words into a rule." }, 503);
  }
  const body = await readJsonBody(request, 2_000);
  const text =
    body && typeof body === "object" ? (body as { text?: unknown }).text : undefined;
  if (typeof text !== "string" || text.trim().length < 3 || text.trim().length > 400) {
    return json({ error: "text must be 3-400 characters" }, 400);
  }
  const exhaustion = consumeModelBudget("parse", ip);
  if (exhaustion) return json({ error: exhaustion }, 429);
  const result = await parseAlertWithModel(text.trim(), completeChat);
  if (!result.ok) {
    return json(
      { error: result.message, kind: result.kind, details: result.details ?? [] },
      result.kind === "model" ? 502 : 422,
    );
  }
  return json({ rule: result.rule, description: result.description });
}

async function handleAlertCreate(request: Request): Promise<Response> {
  const body = await readJsonBody(request, 8_000);
  const input =
    body && typeof body === "object" ? (body as { rule?: unknown; text?: unknown }) : {};
  const parsed = AlertRuleSchema.safeParse(input.rule);
  if (!parsed.success) {
    return json(
      {
        error: "Invalid alert rule",
        details: parsed.error.issues.map(
          (issue) => `${issue.path.join(".") || "rule"}: ${issue.message}`,
        ),
      },
      400,
    );
  }
  const text = typeof input.text === "string" ? input.text.trim().slice(0, 400) : "";
  const alert = alertStore.create({ rule: parsed.data, text });
  return json({ alert }, 201);
}

function alertsResponse(): Response {
  const alerts = alertStore.list();
  const triggers = alertStore.listTriggers(25);
  return json({
    alerts,
    triggers,
    stats: {
      total: alerts.length,
      active: alerts.filter((alert) => alert.status === "active").length,
      paused: alerts.filter((alert) => alert.status === "paused").length,
      triggers: alertStore.countTriggers(),
    },
  });
}

async function createShare(request: Request, ip: string): Promise<Response> {
  const body = await readJsonBody(request, 32_000);
  const input =
    body && typeof body === "object"
      ? (body as { question?: unknown; program?: unknown })
      : null;
  if (!input) return json({ error: "Expected a JSON object with question and program" }, 400);

  const question = typeof input.question === "string" ? input.question.trim() : "";
  const program = typeof input.program === "string" ? input.program.trim() : "";
  if (!question || question.length > MAX_SHARE_QUESTION_CHARS) {
    return json({ error: `question must be 1-${MAX_SHARE_QUESTION_CHARS} characters` }, 400);
  }
  if (!program || program.length > MAX_SHARE_PROGRAM_CHARS) {
    return json({ error: `program must be 1-${MAX_SHARE_PROGRAM_CHARS} characters` }, 400);
  }

  const check = checkProgram(program);
  if (!check.ok) {
    return json(
      {
        error: "program is not a clean OpenUI Lang program built from this library",
        details: check.problems.slice(0, 8),
      },
      400,
    );
  }

  const title = extractProgramTitle(program, question);
  const shareBudget = dailyBudget.consume(`ip:${ip}:share`, LIMITS.daily.sharesIp);
  if (!shareBudget.allowed) {
    return json(
      {
        error: `Daily share limit for this address is reached (${shareBudget.limit}/day). It resets at 00:00 UTC.`,
      },
      429,
    );
  }
  const record = shareStore.createShare({ question, program, title });
  return json(
    { id: record.id, url: `/d/${record.id}`, title: record.title, createdAt: record.createdAt },
    201,
  );
}

function shareResponse(id: string): Response {
  const record = shareStore.getShare(id);
  if (!record) return json({ error: "Shared screen not found" }, 404);
  shareStore.recordView(id);
  return json({
    id: record.id,
    question: record.question,
    program: record.program,
    title: record.title,
    createdAt: record.createdAt,
  });
}

function shareStatsResponse(id: string): Response {
  const stats = shareStore.getStats(id);
  if (!stats) return json({ error: "Shared screen not found" }, 404);
  return json(stats);
}

async function recordShareEvent(request: Request): Promise<Response> {
  const body = await readJsonBody(request, 2_000);
  const input =
    body && typeof body === "object"
      ? (body as { event?: unknown; shareId?: unknown })
      : {};
  const event = input.event;
  if (event !== "cta_click" && event !== "fork_started") {
    return json({ error: "event must be cta_click or fork_started" }, 400);
  }
  if (!isShareId(input.shareId)) {
    return json({ error: "shareId is invalid" }, 400);
  }
  if (!shareStore.recordEvent(input.shareId, event as ClientShareEvent)) {
    return json({ error: "Shared screen not found" }, 404);
  }
  return json({ ok: true });
}

/** Pull the text delta out of one OpenAI-compatible SSE line. */
function extractDelta(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const data = trimmed.slice(5).trim();
  if (!data || data === "[DONE]") return null;
  try {
    const payload = JSON.parse(data) as {
      choices?: Array<{ delta?: { content?: unknown } }>;
      error?: { message?: unknown };
    };
    if (payload.error) {
      console.error("[ask] model stream error:", payload.error.message ?? payload.error);
      return null;
    }
    const content = payload.choices?.[0]?.delta?.content;
    return typeof content === "string" && content.length > 0 ? content : null;
  } catch {
    return null;
  }
}

async function ask(request: Request, ip: string): Promise<Response> {
  if (!LLM_API_KEY) {
    return json(
      {
        error:
          "LLM_API_KEY is not set on the server. Start it with LLM_API_KEY=... (or DEEPSEEK_API_KEY=...) and LLM_MODEL=deepseek-flash.",
      },
      503,
    );
  }

  const body = await request.json().catch(() => null);
  const messages = parseMessages(body);
  if (typeof messages === "string") return json({ error: messages }, 400);
  const exhaustion = consumeModelBudget("ask", ip);
  if (exhaustion) return json({ error: exhaustion }, 429);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  const abortUpstream = () => controller.abort();
  request.signal.addEventListener("abort", abortUpstream);

  let upstream: Response;
  try {
    upstream = await fetch(`${LLM_API_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [{ role: "system", content: systemPrompt }, ...messages],
        stream: true,
        temperature: LLM_TEMPERATURE,
        max_tokens: LLM_MAX_TOKENS,
        ...thinkingField(),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abortUpstream);
    return json(
      { error: `LLM request failed: ${error instanceof Error ? error.message : String(error)}` },
      502,
    );
  }

  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abortUpstream);
    const text = await upstream.text().catch(() => "");
    let detail = text.slice(0, 600);
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) detail = parsed.error.message;
    } catch {
      // keep the raw text
    }
    const status = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    return json({ error: `LLM ${upstream.status}: ${detail || upstream.statusText}` }, status);
  }

  const upstreamBody = upstream.body;
  const stream = new ReadableStream<Uint8Array>({
    async start(streamController) {
      const reader = upstreamBody.getReader();
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buffer = "";
      const emitLine = (line: string) => {
        const delta = extractDelta(line);
        if (delta) streamController.enqueue(encoder.encode(delta));
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            emitLine(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) emitLine(buffer);
      } catch (error) {
        console.error("[ask] stream failed:", error instanceof Error ? error.message : error);
      } finally {
        clearTimeout(timer);
        request.signal.removeEventListener("abort", abortUpstream);
        try {
          streamController.close();
        } catch {
          // already closed by the client
        }
      }
    },
    cancel() {
      controller.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      "x-llm-model": LLM_MODEL,
    },
  });
}

async function proxyToRtk(request: Request, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ error: "Method not allowed" }, 405);
  }
  const target = `${RTK_URL}${url.pathname}${url.search}`;
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers: { accept: request.headers.get("accept") ?? "*/*" },
      signal: AbortSignal.timeout(30_000),
    });
    const headers = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) headers.set("content-type", contentType);
    headers.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (error) {
    return json(
      {
        error: `Realtime Kit API is unreachable at ${RTK_URL} (${error instanceof Error ? error.message : String(error)}). Start it with: bun run example:live-server`,
      },
      502,
    );
  }
}

const dist = new URL("./dist/", import.meta.url);

function safeRelative(pathname: string): string | null {
  try {
    const raw = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    if (!raw || raw.includes("..") || raw.startsWith("/")) return null;
    return raw;
  } catch {
    return null;
  }
}

async function indexHtmlResponse(
  options: { title?: string; description?: string; status?: number } = {},
): Promise<Response> {
  const index = Bun.file(new URL("index.html", dist));
  if (!(await index.exists())) {
    return new Response(
      "Demo is not built yet. Run `bun run example:openui:build` first.",
      { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
  const html = replaceMeta(await index.text(), options);
  return new Response(html, {
    status: options.status ?? 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

async function staticResponse(pathname: string): Promise<Response> {
  const rel = safeRelative(pathname);
  if (rel) {
    const file = Bun.file(new URL(rel, dist));
    if (await file.exists()) {
      return new Response(file, {
        headers: { "content-type": file.type || "application/octet-stream" },
      });
    }
  }

  return await indexHtmlResponse();
}

alertEngine.start();

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  idleTimeout: 120,
  async fetch(request, server) {
    const url = new URL(request.url);
    const ip = resolveClientIp(request, server.requestIP(request)?.address, TRUST_PROXY);

    try {
      if (url.pathname.startsWith("/api/")) {
        const globalLimit = rateLimiter.hit(
          `global:${ip}`,
          LIMITS.rate.globalPerMin,
          60_000,
        );
        if (!globalLimit.allowed) {
          return rateLimited(
            `Too many requests. Retry in ${globalLimit.retryAfterSec}s.`,
            globalLimit.retryAfterSec,
          );
        }
      }

      if (url.pathname === "/api/meta") {
        return json({
          model: LLM_MODEL,
          llm: Boolean(LLM_API_KEY),
          thinking: LLM_THINKING,
          rtk: RTK_URL,
        });
      }

      if (url.pathname === "/api/ops") {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        if (!isAdmin(request, ADMIN_TOKEN)) {
          return json({ error: "Admin token required" }, 401);
        }
        return opsResponse();
      }

      if (url.pathname === "/api/ask") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const limited = enforceRate("ask", ip, LIMITS.rate.askPerMin);
        if (limited) return limited;
        return await ask(request, ip);
      }

      if (url.pathname === "/api/shares") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const limited = enforceRate("shares", ip, LIMITS.rate.sharesPerMin);
        if (limited) return limited;
        return await createShare(request, ip);
      }

      const shareApi = url.pathname.match(/^\/api\/shares\/([A-Za-z0-9_-]{8,32})(\/stats)?$/);
      if (shareApi) {
        if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
        return shareApi[2] ? shareStatsResponse(shareApi[1]) : shareResponse(shareApi[1]);
      }

      if (url.pathname === "/api/events") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return await recordShareEvent(request);
      }

      if (url.pathname === "/api/brief") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const limited = enforceRate("brief", ip, LIMITS.rate.briefPerMin);
        if (limited) return limited;
        return await handleBrief(request, ip);
      }

      if (url.pathname === "/api/alerts" || url.pathname.startsWith("/api/alerts/")) {
        if (!isAdmin(request, ADMIN_TOKEN)) {
          return json({ error: "Admin token required" }, 401);
        }
      }

      if (url.pathname === "/api/alerts/parse") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        const limited = enforceRate("parse", ip, LIMITS.rate.parsePerMin);
        if (limited) return limited;
        return await handleAlertParse(request, ip);
      }

      if (url.pathname === "/api/alerts/evaluate") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return json(await alertEngine.evaluateOnce());
      }

      if (url.pathname === "/api/alerts") {
        if (request.method === "GET") return alertsResponse();
        if (request.method === "POST") return await handleAlertCreate(request);
        return json({ error: "Method not allowed" }, 405);
      }

      const alertApi = url.pathname.match(/^\/api\/alerts\/([A-Za-z0-9_-]{8,32})$/);
      if (alertApi) {
        if (request.method === "PATCH") {
          const body = await readJsonBody(request, 1_000);
          const status =
            body && typeof body === "object"
              ? (body as { status?: unknown }).status
              : undefined;
          if (status !== "active" && status !== "paused") {
            return json({ error: "status must be active or paused" }, 400);
          }
          const alert = alertStore.setStatus(alertApi[1], status);
          return alert ? json({ alert }) : json({ error: "Alert not found" }, 404);
        }
        if (request.method === "DELETE") {
          return alertStore.delete(alertApi[1])
            ? json({ ok: true })
            : json({ error: "Alert not found" }, 404);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      const sharePage = url.pathname.match(/^\/d\/([A-Za-z0-9_-]{8,32})\/?$/);
      if (sharePage && (request.method === "GET" || request.method === "HEAD")) {
        const record = shareStore.getShare(sharePage[1]);
        return record
          ? await indexHtmlResponse({
              title: `${record.title} · RTK Ask`,
              description: truncateText(record.question, 180),
            })
          : await indexHtmlResponse({ status: 404 });
      }

      if (
        (url.pathname === "/brief" || url.pathname === "/brief/") &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return await indexHtmlResponse({
          title: "Morning briefing · RTK Ask",
          description:
            "Today's perpetuals briefing: overnight liquidations, open-interest regime, funding and a watchlist.",
        });
      }

      if (
        (url.pathname === "/alerts" || url.pathname === "/alerts/") &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return await indexHtmlResponse({
          title: "Alerts · RTK Ask",
          description:
            "Describe a market condition in words. The model turns it into a deterministic rule; you confirm; the server fires when it matches.",
        });
      }

      if (
        url.pathname.startsWith("/api/") ||
        url.pathname === "/rt" ||
        url.pathname.startsWith("/rt/") ||
        url.pathname === "/udf" ||
        url.pathname.startsWith("/udf/")
      ) {
        return await proxyToRtk(request, url);
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405 });
      }
      return await staticResponse(url.pathname);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error("[openui-terminal] request failed", error);
      return json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  },
});

async function shutdown(): Promise<void> {
  alertEngine.stop();
  alertStore.close();
  dailyBudget.close();
  shareStore.close();
  await server.stop(true);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

console.log(`OpenUI terminal: http://localhost:${PORT}`);
console.log(`Ask:             POST http://localhost:${PORT}/api/ask`);
console.log(`Model:           ${LLM_MODEL} @ ${LLM_API_BASE} (thinking: ${LLM_THINKING})${LLM_API_KEY ? "" : " — LLM_API_KEY is not set"}`);
console.log(`Realtime Kit:    ${RTK_URL} (proxied /api/*, /rt/*, /udf/*)`);
console.log(`Shares:          POST /api/shares · GET /d/:id · DB ${SHARE_DB}`);
console.log(`Briefing:        POST /api/brief → GET /brief`);
console.log(
  `Alerts:          POST /api/alerts/parse → confirm → POST /api/alerts · eval every ${Math.round(ALERT_EVAL_MS / 1000)}s · delivery ${TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID ? "telegram" : "local inbox"}`,
);
console.log(
  `Pilot guard:     admin ${ADMIN_TOKEN ? "token on" : "off (local mode)"} · per-IP limits/min: global ${LIMITS.rate.globalPerMin}, ask ${LIMITS.rate.askPerMin}, brief ${LIMITS.rate.briefPerMin}, parse ${LIMITS.rate.parsePerMin}, shares ${LIMITS.rate.sharesPerMin}`,
);
console.log(
  `Daily budgets:   ask ${LIMITS.daily.askGlobal} (per IP ${LIMITS.daily.askIp}), brief ${LIMITS.daily.briefGlobal} (per IP ${LIMITS.daily.briefIp}), parse ${LIMITS.daily.parseGlobal} (per IP ${LIMITS.daily.parseIp}), shares/IP ${LIMITS.daily.sharesIp} · 0 = unlimited`,
);
console.log(`Ops:             GET /api/ops`);
if (!ADMIN_TOKEN) {
  console.warn(
    "[pilot] ADMIN_TOKEN is not set — /api/alerts* and /api/ops are open. Set ADMIN_TOKEN before exposing this server publicly.",
  );
}
console.log("Dev:  bun run example:openui   (Vite on http://localhost:5192 proxies /api here)");
console.log("Prod: bun run example:openui:build && bun run example:openui-server");
