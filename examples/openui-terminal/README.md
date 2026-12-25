# Ask the terminal — OpenUI over live data

Ask a question about perpetual funding or liquidations; a model answers with a
working terminal view instead of prose. This is a spike that pairs
[OpenUI](https://github.com/thesysdev/openui) with real Realtime Kit data:

- The model streams **OpenUI Lang** — a compact, line-oriented UI language — not
  JavaScript, JSX or HTML. It is rendered progressively as tokens arrive.
- The view is built from nine Svelte 5 components wrapping `@rtkit/terminal-kit`
  tables and metrics plus one liquidation chart. `@openuidev/svelte-lang` renders
  a model program against this typed library.
- **Numbers never come from the model.** It picks a `Query()` tool, arguments,
  layout and derived KPIs; the browser tool provider fetches live data from
  `/api/funding`, `/api/funding-matrix` and `/api/liquidations`. Queries refresh
  on an interval while the view stays open.

![OpenUI terminal answering a funding question](docs/screenshot.png)

More: [liquidations answer](docs/screenshot-liquidations.png).

## How it works

```
 question ──► POST /api/ask ──► LLM (OpenAI-compatible chat completions, streamed)
                                     │
                                     ▼  OpenUI Lang
                     @openuidev/svelte-lang <Renderer> ──► nine Svelte components
                                     ▲
               Query() tools ◄── /api/* proxy ◄── examples/live-server.ts (Realtime Kit)
```

1. `src/lib/contracts.ts` is the single source of truth: Zod prop schemas and
   descriptions for the components, JSON Schemas for the tools, prompt options
   and three valid examples. It has no Svelte or DOM imports.
2. The browser library (`src/lib/openui.ts`) is built from those contracts with
   `@openuidev/svelte-lang`. The server prompt (`src/lib/prompt.ts`) is generated
   from the same contracts with `@openuidev/lang-core`, so the model is taught
   exactly what the renderer can draw. Regenerate nothing; both read one file.
3. `server.ts` (Bun) streams `/api/ask` from the model, proxies `/api/*` and
   `/rt/*` to the Realtime Kit live server, and serves the built SPA from `dist/`.
4. `src/lib/tools.ts` is the `toolProvider` used by `Query()`:

| Tool | Reads | Returns |
|---|---|---|
| `get_funding` | `/api/funding` | rows for top-volume Binance USD-M pairs, sorted by funding or volume |
| `get_funding_matrix` | `/api/funding-matrix` | per-asset 8h funding on Binance / OKX / Bybit and the max−min spread |
| `get_liquidations` | `/api/liquidations` | USD totals, up to 24 hourly long/short buckets, per-asset breakdown, latest events for a window (`h1`–`h24`) |

| Component | Draws |
|---|---|
| `Dashboard`, `Row` | root panel and responsive KPI row |
| `Metric` | KPI tile (`usd_compact`, `usd`, `percent`, `number`, `text`) |
| `FundingTable`, `FundingMatrixTable` | sortable `DataTable`s |
| `LiquidationChart` | stacked hourly long/short bars (no chart library) |
| `LiquidationSymbols`, `LiquidationTable` | per-asset and per-event tables |
| `Note` | one short analyst sentence |

The UI shows what happened on every turn: time to first token, total time,
model, `parsed clean` / issue count, a collapsible diagnostics list and the raw
OpenUI Lang. If the Realtime Kit server is down, the answer is replaced by a
"Live data unavailable" state with a retry button instead of zeros.

## Run

```bash
# terminal 1 — live data (Realtime Kit API + SSE), http://localhost:8791
bun run example:live-server

# terminal 2 — OpenUI server, http://localhost:8792
# any OpenAI-compatible chat completions endpoint; no key is needed for market data
LLM_API_KEY=sk-... LLM_MODEL=deepseek-flash bun run example:openui-server

# dev UI with HMR on http://localhost:5192 (proxies /api to :8792)
bun run example:openui

# or serve the production build from the OpenUI server: http://localhost:8792
bun run example:openui:build
```

Server environment:

| Variable | Default | Notes |
|---|---|---|
| `LLM_API_KEY` / `DEEPSEEK_API_KEY` | — | required for `/api/ask`; without it `/api/meta` reports `llm:false` |
| `LLM_MODEL` | `deepseek-flash` | any model id your endpoint serves |
| `LLM_API_BASE` / `DEEPSEEK_API_BASE` | `https://api.deepseek.com/v1` | OpenAI-compatible base URL |
| `LLM_MAX_TOKENS` | `4096` | reasoning models can spend tokens before visible output |
| `RTK_URL` | `http://localhost:8791` | where `examples/live-server.ts` runs |
| `PORT` | `8792` | OpenUI server port |

## Eval

`scripts/eval.ts` sends 12 questions (13 turns, including one follow-up) straight
to the model with the generated system prompt, streams OpenUI Lang back and
checks it with the same library schema the browser uses. It reports parse
errors, orphaned/unresolved statements, tool and component coverage, latency and
token usage. It needs the same `LLM_API_KEY`:

```bash
bun run example:openui:eval --runs 2
bun run example:openui:eval --model deepseek-v4-pro --runs 1 --out /tmp/openui-eval.json
bun run example:openui:eval --only funding_top,liq_24h
```

What "passed" means: the program has a root, no parser errors, no unresolved or
orphaned statements, calls only allowed tools without `Mutation()`, and uses the
tools expected for the question. Expected components are reported separately.

Results on 2026-12-25 (public exchange data, `temperature=0.2`, prompt ≈ 5.4k tokens):

| Model | Runs | Questions passed | Clean turns | Tools / components hit | Mean total | p95 total | Mean first token |
|---|---|---|---|---|---|---|---|
| `deepseek-flash` | 2 | 10 / 12 | 24 / 26 | 26 / 26, 26 / 26 | 2.0 s | 4.5 s | 1.4 s |
| `deepseek-v4-pro` | 1 | 12 / 12 | 13 / 13 | 13 / 13, 13 / 13 | 12.0 s | 34.7 s | 10.7 s |

The two remaining `flash` failures were rendering-level slips, not fabricated
data or invented components: one run left two helper statements
(`top`, `widest`) unreferenced, and one run stopped one character before
closing the `Note(...)` call. `v4-pro` is clean but spends seconds reasoning
before the first token.

An earlier revision of the prompt passed 8/12 on `flash`. It was not teaching
that unreachable blocks are dropped, so three turns created a `note` that was
never listed in `Dashboard(...)`; one turn invented `FormControl` / `Select`
for an interactive filter; and one turn ran out of its 1,800-token budget while
reasoning. The fixes live in `src/lib/contracts.ts`: valid examples that
reference every block, rules that only listed components exist and that
unanswerable questions get a `Note`-only dashboard, and a 4,096-token default.

## What works and what to know

- **Data stays out of the prompt.** `Query()` results live in the browser and
  never enter the conversation; the model only sees its earlier programs as
  follow-up context. That also means follow-ups are answered from programs, not
  from remembered numbers.
- **Model choice matters.** `deepseek-flash` occasionally emits reasoning tokens
  before its answer (observed 6 s+ first token and one run with no visible output
  before `max_tokens` was raised). For an interactive terminal, prefer a fast
  non-thinking model or a fallback; the eval is there to compare them.
- **The schema is the guardrail.** The renderer receives an allow-listed component
  library and Zod props; an invalid program is reported, not executed. Unknown
  components only remove the smallest broken piece.
- **No interactive controls yet.** Windows (`h1`–`h24`) and sorting are arguments
  the model picks; tables sort in place. Live filters via `$variables` +
  `Query()` re-fetch are the natural next step and are supported by OpenUI Lang,
  but are deliberately left out of this spike.
- **Peer version.** `@openuidev/svelte-lang@1.3.2` needs `svelte ^5.50.3`; this
  repo uses 5.59.1.

## Files

- `src/App.svelte` — hero, thread, streaming `/api/ask` client, composer.
- `src/lib/TurnView.svelte` — one answer: renderer, query error/retry, timing,
  diagnostics, raw OpenUI Lang.
- `src/lib/contracts.ts`, `src/lib/openui.ts`, `src/lib/prompt.ts` — components,
  tools and prompt from one set of contracts.
- `src/lib/components/` — the nine Svelte components.
- `src/lib/tools.ts`, `src/lib/format.ts` — Query tools and value formatting.
- `server.ts` — model streaming, RTK proxy, static serving.
- `scripts/eval.ts`, `tests/contracts.test.ts` — mini eval and contract tests.
- `docs/` — screenshots.
