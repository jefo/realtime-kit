import { systemPrompt } from "./src/lib/prompt";

/**
 * OpenUI terminal server:
 *   POST /api/ask                  — streams OpenUI Lang from the model (plain text)
 *   GET  /api/meta                 — model + configuration for the UI
 *   *    /api/*, /rt/*, /udf/*     — proxied to the Realtime Kit live server
 *   GET  *                         — built Vite demo from ./dist
 *
 * Env: LLM_API_KEY (or DEEPSEEK_API_KEY), LLM_MODEL, LLM_API_BASE, RTK_URL, PORT.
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

async function ask(request: Request): Promise<Response> {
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

  const index = Bun.file(new URL("index.html", dist));
  if (await index.exists()) {
    return new Response(index, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  return new Response(
    "Demo is not built yet. Run `bun run example:openui:build` first.",
    { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/meta") {
        return json({
          model: LLM_MODEL,
          llm: Boolean(LLM_API_KEY),
          thinking: LLM_THINKING,
          rtk: RTK_URL,
        });
      }

      if (url.pathname === "/api/ask") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return await ask(request);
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
      console.error("[openui-terminal] request failed", error);
      return json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  },
});

async function shutdown(): Promise<void> {
  await server.stop(true);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

console.log(`OpenUI terminal: http://localhost:${PORT}`);
console.log(`Ask:             POST http://localhost:${PORT}/api/ask`);
console.log(`Model:           ${LLM_MODEL} @ ${LLM_API_BASE} (thinking: ${LLM_THINKING})${LLM_API_KEY ? "" : " — LLM_API_KEY is not set"}`);
console.log(`Realtime Kit:    ${RTK_URL} (proxied /api/*, /rt/*, /udf/*)`);
console.log("Dev:  bun run example:openui   (Vite on http://localhost:5192 proxies /api here)");
console.log("Prod: bun run example:openui:build && bun run example:openui-server");
