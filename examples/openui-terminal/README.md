# Ask the terminal — OpenUI over live data

Ask where leverage is building or where the crowd is offside; a model answers
with a working terminal view instead of prose. This example pairs
[OpenUI](https://github.com/thesysdev/openui) with real Realtime Kit data:

- The model streams **OpenUI Lang** — a compact, line-oriented UI language — not
  JavaScript, JSX or HTML. It is rendered progressively as tokens arrive.
- The view is built from **eleven Svelte 5 components** wrapping
  `@rtkit/terminal-kit` tables and metrics, a liquidation chart and an
  open-interest × price **regime map**. `@openuidev/svelte-lang` renders a model
  program against this typed library.
- **Numbers never come from the model.** It picks a `Query()` tool, arguments,
  layout and derived KPIs; the browser tool provider fetches live data from
  `/api/funding`, `/api/funding-matrix`, `/api/liquidations` and
  `/api/regime-map`. Queries refresh on an interval while the view stays open.
- **Every clean answer is a live link.** Share saves the program and returns
  `/d/:id`; a visitor sees the same screen re-rendered on fresh data and can
  fork it with their own question. The funnel is measured:
  `share_created → shared_view → cta_click → fork_started`.
- **A daily morning briefing.** `/brief` composes a watchlist-personalized
  dashboard for the day (24h liquidations, 4h regime map, watchlist rows,
  funding extremes), saves it as a share, caches it per UTC day + watchlist, and
  lets the reader regenerate or fork it.
- **Natural-language alerts.** `/alerts` turns a sentence into a validated JSON
  rule, shows a confirm card, and a deterministic server evaluator checks armed
  rules against live Realtime Kit data every 15 s. Triggers land in the local
  inbox or in Telegram when a bot token is configured.

![Short-squeeze radar: the regime map highlights the short-squeeze quadrant](docs/screenshot-regime.png)

More: [funding answer](docs/screenshot.png) ·
[liquidations answer](docs/screenshot-liquidations.png) ·
[shared live screen](docs/screenshot-shared.png) ·
[morning briefing](docs/screenshot-briefing.png) ·
[alerts](docs/screenshot-alerts.png).

## How it works

```
 question ──► POST /api/ask ──► LLM (OpenAI-compatible chat completions, streamed)
                                     │
                                     ▼  OpenUI Lang
                     @openuidev/svelte-lang <Renderer> ──► eleven Svelte components
                                     ▲
               Query() tools ◄── /api/* proxy ◄── examples/live-server.ts (Realtime Kit)
```

1. `src/lib/contracts.ts` is the single source of truth: Zod prop schemas and
   descriptions for the components, JSON Schemas for the tools, prompt options
   and six valid examples. It has no Svelte or DOM imports.
2. The browser library (`src/lib/openui.ts`) is built from those contracts with
   `@openuidev/svelte-lang`. The server prompt (`src/lib/prompt.ts`) is generated
   from the same contracts with `@openuidev/lang-core`, so the model is taught
   exactly what the renderer can draw. Both read one file; nothing is generated
   by hand or checked in twice.
3. `server.ts` (Bun) streams `/api/ask` from the model, proxies `/api/*` and
   `/rt/*` to the Realtime Kit live server, and serves the built SPA from `dist/`.
4. `src/lib/tools.ts` is the `toolProvider` used by `Query()`:

| Tool | Reads | Returns |
|---|---|---|
| `get_funding` | `/api/funding` | top-volume Binance USD-M pairs, sorted by funding or volume |
| `get_funding_matrix` | `/api/funding-matrix` | per-asset 8h funding on Binance / OKX / Bybit and the max−min spread |
| `get_liquidations` | `/api/liquidations` | USD totals, hourly long/short buckets, per-asset breakdown, latest events for `h1`–`h24` |
| `get_regime_map` | `/api/regime-map` | top-volume perps as price Δ% × OI Δ% bubbles per quadrant, counts and venue coverage for `15m`, `1h`, `4h`; optional `assets` filter for a watchlist |

| Component | Draws |
|---|---|
| `Dashboard`, `Row` | root panel and responsive KPI row |
| `Metric` | KPI tile (`usd_compact`, `usd`, `percent`, `number`, `text`) |
| `RegimeScatter` | bubble map: price Δ% × OI Δ%, sqrt axes, volume-sized bubbles, funding-coloured, quadrant highlight |
| `RegimeTable` | sortable regime rows: price Δ, OI Δ, OI USD, funding APR, volume, regime tag |
| `FundingTable`, `FundingMatrixTable` | sortable `DataTable`s |
| `LiquidationChart` | stacked hourly long/short bars (no chart library) |
| `LiquidationSymbols`, `LiquidationTable` | per-asset and per-event tables |
| `Note` | one short analyst sentence |

The UI shows what happened on every turn: time to first token, total time,
model, `parsed clean` / issue count, a collapsible diagnostics list and the raw
OpenUI Lang. If the Realtime Kit server is down, the answer is replaced by a
"Live data unavailable" state with a retry button instead of zeros.

## Regime map

`GET /api/regime-map?window=15m|1h|4h` is served by `examples/live-server.ts`
from `examples/regime/` (`regime.ts` pure classification, `collector.ts` data
collection). It answers one question: over the window, did price and aggregate
open interest rise or fall, and on which side?

| Quadrant | Price | Open interest | Meaning |
|---|---|---|---|
| `new_longs` | ↑ | ↑ | fresh leveraged long exposure |
| `short_squeeze` | ↑ | ↓ | shorts closing; move lacks new long money |
| `new_shorts` | ↓ | ↑ | fresh short exposure |
| `long_flush` | ↓ | ↓ | longs closing / liquidated |

Definitions:

- **Universe:** top 50 Binance USD-M perpetuals by 24h quote volume at server
  start (`REGIME_UNIVERSE`), refreshed every 10 min.
- **Price change:** Binance mark price now versus the close of the 1-minute
  candle ending at the target bucket — the nearest 5-minute boundary to
  `now − window`.
- **OI change, USD:** summed over the venues that have both a live value and a
  value at the target bucket for that asset (the same set at both ends):
  - **Binance** — `openInterestHist` 5m + live `openInterest` × mark price;
  - **Bybit** — `open-interest` 5min in base units × bucket price + live tickers
    `openInterestValue`;
  - **OKX** — rubik `open-interest-volume` 5m for the coin (all OKX perpetual
    contracts); rate-limited, so it loads in the background for ~30–40 s after
    start and fills in progressively;
  - **Hyperliquid** — no public OI history, so the collector keeps its own 30 s
    samples of `metaAndAssetCtxs` for five hours and compares against the sample
    closest to the target bucket (±90 s). It joins a window once sampling reaches
    back that far: the 15m window after ~15 min of uptime, 1h after an hour, 4h
    after four hours.
- **Funding APR:** open-interest-weighted annualized funding % — Binance per
  `fundingInfo` interval (default 8h), Bybit `fundingIntervalHour`, OKX
  `fundingTime → nextFundingTime`, Hyperliquid hourly.
- **Coverage** in the response says how many of the 50 assets include each venue;
  an asset is included only if it has at least Binance OI at both ends.

The scatter uses a signed square-root scale on both axes (heavy-tailed % moves
otherwise collapse every other bubble into the centre) and colour-clamps funding
APR at ±50% for the gradient. Ranking, counts and the table always use raw
values. The collector starts in ~7 s (live + Binance/Bybit history); the first
`/api/regime-map` call waits for that pass.

```bash
curl 'http://localhost:8791/api/regime-map?window=1h'
```

Collector env: `REGIME_UNIVERSE` (50), `REGIME_LIVE_MS` (30000),
`REGIME_HISTORY_MS` (150000), `REGIME_UNIVERSE_REFRESH_MS` (600000).

## Share & fork — the distribution slice

![Shared live screen: the saved OpenUI Lang program re-rendered on fresh data with an ask-your-own CTA](docs/screenshot-shared.png)

A finished answer has a **Share live screen** button. It posts `{ question,
program }` to `POST /api/shares`, which validates the program against the same
library schema the renderer uses (a clean root, no parse errors, no unresolved
or orphaned statements) and stores it in SQLite (`SHARE_DB`, default
`examples/openui-terminal/data/shares.db`). The reply is an unguessable id and a
link `/d/:id`.

- **Shared view (`/d/:id`)** — the server injects the screen title and a
  question description into `<title>`, `description` and `og:`/`twitter:` meta
  for link previews. The client fetches `GET /api/shares/:id` and renders the
  saved program with the same `RendererRoot` and `toolProvider`: every `Query()`
  runs again, so the recipient sees current numbers, not a screenshot. A
  "Shared screen · live data · parsed clean" strip replaces generation timings.
- **Fork (`Ask your own question →`)** — records `cta_click` and opens
  `/?fork=id`. The shared screen appears as the first thread turn (`Shared`
  label, composer focused with "ask your own follow-up"); the first question
  sends the shared program as assistant history (`fork_started` is recorded and
  the URL returns to `/`). The question is therefore answered in the context of
  the shared view.
- **Validation & limits** — question 1–600 chars, program 1–20 000 chars, body
  ≤ 32 kB; stored programs are re-parsed, unknown ids return 404. Links are
  view-only and unlisted: no auth, rate limiting, deletion or expiry yet.

| Endpoint | Purpose |
|---|---|
| `POST /api/shares` | save a clean program; returns `{ id, url: "/d/:id", title }` |
| `GET /api/shares/:id` | shared screen payload; records `shared_view` |
| `GET /api/shares/:id/stats` | funnel counters for one screen |
| `POST /api/events` | `cta_click` or `fork_started` for a share id (allow-listed) |
| `GET /d/:id` | SPA shell with per-screen title / OG meta (404 when unknown) |

```bash
curl -sS http://localhost:8792/api/shares/<id>/stats
# {"shareId":"…","title":"Short-squeeze radar","counts":{"share_created":1,"shared_view":2,"cta_click":1,"fork_started":1}}
```

## Morning briefing — the daily ritual slice

![Morning briefing: watchlist, 4h regime map, 24h liquidations, funding extremes and two notes](docs/screenshot-briefing.png)

`/brief` is the morning operation: a trader opens one screen and within minutes
knows what happened overnight, where their watchlist sits in the OI × price
regime, and where funding is crowded. It is the same OpenUI library, saved with
the same share store, so a briefing is automatically a live link and forkable
context.

- **Request:** `POST /api/brief` with `{ watchlist?: string[] | string, refresh?: boolean }`.
  Watchlists are normalized (uppercase `A-Z0-9`, deduped, 1–6 symbols; default
  `BTC, ETH, SOL`). The slot is `<UTC date>|<watchlist>`, so each watchlist gets
  one cached briefing per UTC day.
- **Composition:** the model gets the same system prompt plus a briefing task:
  24h liquidations, `get_regime_map({ window: "4h" })` for the market and
  `get_regime_map({ window: "4h", assets: watchlist })` for the watchlist,
  `get_funding({ sort: "funding_desc", limit: 6 })`, arranged as four Metrics,
  `RegimeScatter`, `RegimeTable` (watchlist), `LiquidationChart`,
  `FundingTable` and two `Note`s. The result is validated with
  `server/program.ts`; if the model fails or returns an unclean program, a
  deterministic fallback template (`fallbackBriefingProgram`) produces the same
  structure — the briefing keeps working without a model key.
- **Result:** the program is stored as a regular share (`share_created`,
  `brief_view`) and mapped to its slot in the `briefings` table; the response is
  `{ shareId, url, title, question, program, watchlist, generator: "model" |
  "template", cached, dateKey }`. `refresh: true` composes a new share and
  replaces the slot; old links keep rendering their old program. Repeated
  reads on the same day return `cached: true` and only bump `brief_view`.
- **UI:** `/brief` has a watchlist input (persisted in `localStorage` as
  `rtk-brief-watchlist`), Apply, Regenerate, Copy live link (the `/d/:id`
  address), and Ask a follow-up (records `cta_click`, opens `/?fork=id`). A
  "Morning briefing" link in the terminal topbar points to `/brief`.
- **Metrics:** `brief_view` counts briefing reads, including cached ones;
  `briefings` rows record which watchlists are actually requested and whether
  the model or the fallback composed them; `cta_click` / `fork_started` reuse
  the share funnel.

```bash
curl -sS -X POST http://localhost:8792/api/brief \
  -H 'content-type: application/json' -d '{"watchlist":["BTC","ETH","SOL"]}'
curl -sS http://localhost:8792/api/shares/<shareId>/stats
```

## Alerts — the conversion slice

![Alerts page: armed BTC funding rule and its triggered inbox entry](docs/screenshot-alerts.png)

`/alerts` is the "word → rule → signal" operation: the model is used **once**,
at creation, to translate a trader's sentence into a strict rule; after the
user confirms, a deterministic evaluator checks the rule against live data and
never calls a model again.

Supported rule conditions (validated by `src/lib/alert-rule.ts`):

| metric | fields | meaning |
|---|---|---|
| `funding_rate` | `asset`, `venue` (`binance`/`okx`/`bybit`), `op`, `value` | current 8h funding percent on one venue |
| `funding_spread` | `asset`, `op`, `value` | max − min funding percent across venues |
| `price_change` | `asset`, `window` (`15m`/`1h`/`4h`), `op`, `value` | percent price change in the window |
| `oi_change` | `asset`, `window`, `op`, `value` | percent open-interest change in the window |
| `liquidation_total` | `asset` (`ALL` or a symbol), `window` (`1h`/`4h`/`12h`/`24h`), `op`, `value` | liquidated USD in the window |
| `regime` | `asset`, `window`, `op` (`==`/`!=`), `value` (`new_longs`/`short_squeeze`/`new_shorts`/`long_flush`) | regime-map quadrant |

Rules combine 1–4 conditions with `AND` / `OR`, carry a title, and a cooldown
(60–86 400 s, default 1800). Example:

```json
{
  "title": "BTC OKX funding spike",
  "logic": "AND",
  "conditions": [{ "metric": "funding_rate", "asset": "BTC", "venue": "okx", "op": ">", "value": 0.05 }],
  "cooldownSec": 1800
}
```

- **Parse:** `POST /api/alerts/parse { text }` asks the model (JSON mode,
  `thinking: disabled`, `temperature: 0`) for the rule, validates it with Zod,
  and retries once with validation feedback if needed. Unsupported requests
  return 422 with the model's reason; a missing key is 503, model failure 502.
  `server/alert-parser.ts` holds the schema description and five examples.
- **Confirm & arm:** the UI shows an `AlertConfirmCard` with the human-readable
  conditions, logic, cooldown and original wording (Edit wording / Cancel /
  Confirm & arm alert). Confirming calls `POST /api/alerts { rule, text }`,
  which re-validates and stores it in the `alerts` table (`SHARE_DB`).
- **Evaluate:** `AlertEngine` (`server/alerts.ts`) runs every `ALERT_EVAL_MS`
  (default 15 000 ms) and on `POST /api/alerts/evaluate` ("Check now"). It loads
  only the regime windows active rules need from `/api/funding-matrix`,
  `/api/liquidations` and `/api/regime-map`, evaluates each active rule, skips
  rules still inside their cooldown, and records a trigger in `alert_triggers`
  with a summary of the values that fired. Rules with missing market data never
  match.
- **Delivery:** by default the trigger stays in the local inbox. With
  `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (or `ALERT_TELEGRAM_*`), the same
  summary is sent through the Telegram Bot API (`PUBLIC_BASE_URL` adds a link
  to `/alerts`); if delivery fails, the trigger is still recorded as `local`.
- **Manage:** `GET /api/alerts` returns alerts, the latest 25 triggers and
  stats; `PATCH /api/alerts/:id { status: "active" | "paused" }` pauses or
  resumes; `DELETE /api/alerts/:id` removes an alert and its triggers. The page
  polls the list every 10 s while open.

```bash
curl -sS -X POST http://localhost:8792/api/alerts/parse \
  -H 'content-type: application/json' \
  -d '{"text":"Alert me when BTC funding on OKX goes above 0.05% per 8h"}'
# → {"rule":{…},"description":"BTC OKX funding (8h) > 0.05%"}
```

## Public pilot — release readiness

Guard rails for showing the demo to real people without burning the model budget or letting anyone rewrite the alerts desk. Everything is configurable through env (`pilot.env.example`).

| Layer | Behaviour |
|---|---|
| Per-IP rate limits (in-memory sliding window) | `/api/*` 300/min total, `/api/ask` 6/min, `/api/brief` 15/min, `/api/alerts/parse` 8/min, `POST /api/shares` 20/min. Exceeded → 429 + `Retry-After`. Client address is the socket IP; set `TRUST_PROXY=1` behind a reverse proxy to use the first `X-Forwarded-For` hop. |
| Daily budgets (SQLite `usage`) | Model calls per UTC day: `ask` 200 (30 per IP), `brief` 80 (12 per IP), `parse` 120 (20 per IP); share creation 100 per IP. `0` disables one cap. `/api/ask` and `/api/alerts/parse` answer 429 when exhausted; a new briefing falls back to the deterministic template (`generator: "template"`) so `/brief` keeps working. Cached briefings and cached market data never consume model budget. |
| Admin token | With `ADMIN_TOKEN` set, every `/api/alerts*` endpoint and `/api/ops` require `x-admin-token: <token>` (or `Authorization: Bearer`), compared in constant time. The `/alerts` page shows a token form and keeps it in `sessionStorage`. Unset = local/dev mode (open, with a startup warning). |
| Public within limits | `/`, `/d/:id`, `/brief`, `/alerts` pages, `GET /api/meta`, shared-screen reads, `/api/events`, `/api/ask`, `/api/brief` stay reachable for visitors. No CORS headers are sent: cross-origin JS cannot read API responses, and admin endpoints need the custom token header. |
| Ops summary | `GET /api/ops` (admin) returns shares total + funnel (`share_created`, `shared_view`, `brief_view`, `cta_click`, `fork_started`), briefings total/today by generator, alerts total/active/paused/triggers/triggers today, LLM calls used today vs limits, uptime and guard mode. |

Not covered by the guard: no user accounts or per-person quotas (limits are per IP + global), no CAPTCHA/bot detection, no WAF or DDoS protection (use the reverse proxy/platform), no provider-side spend alerting beyond the daily caps, and in-memory rate-limit windows reset on restart (daily budgets persist).

Single-container deploy:

```bash
docker build -f examples/openui-terminal/Dockerfile -t rtk-pilot .
docker run -d --name rtk-pilot -p 8792:8792 -v rtk-pilot-data:/data \
  --env-file pilot.env rtk-pilot
# put TLS / reverse proxy in front of :8792; add TRUST_PROXY=1 and PUBLIC_BASE_URL
```

The image starts `examples/live-server.ts` on `:8791` and the OpenUI server on `:8792` in one Bun container and keeps SQLite on the `/data` volume. `pilot.env.example` lists every variable. (Docker is not installed in this workspace, so the image build itself was not run here; `bun run example:openui:build` and both processes are tested directly.)

Pre-flight before posting the link:

1. Set `ADMIN_TOKEN`, `LLM_API_KEY` (with a provider-side spend limit), `PUBLIC_BASE_URL`, and `TRUST_PROXY=1` when behind a proxy.
2. Open `/brief`, share a screen from the terminal and open `/d/:id` → fork CTA; unlock `/alerts` → parse an example → confirm → Check now. Try the demo rule `Alert me when BTC funding on Binance is above -1%` — it fires on the next check.
3. Read `curl -sS -H "x-admin-token: $ADMIN_TOKEN" http://localhost:8792/api/ops` and confirm the counters move.
4. Exhaust a small cap on a staging copy (`LLM_ASK_MAX_PER_IP_PER_DAY=1`, `RL_ASK_PER_MIN=2`) to see 429s and the briefing template fallback; `server/guard.test.ts` covers the same logic.

```bash
curl -sS -H "x-admin-token: $ADMIN_TOKEN" http://localhost:8792/api/ops
```

## Run

```bash
# terminal 1 — live data (Realtime Kit API + SSE + regime collector), :8791
bun run example:live-server

# terminal 2 — OpenUI server, :8792
# any OpenAI-compatible chat completions endpoint; no key is needed for market data
LLM_API_KEY=sk-... LLM_MODEL=deepseek-flash bun run example:openui-server

# dev UI with HMR on :5192 (proxies /api to :8792)
bun run example:openui

# or serve the production build from the OpenUI server: http://localhost:8792
bun run example:openui:build
```

Server environment:

| Variable | Default | Notes |
|---|---|---|
| `LLM_API_KEY` / `DEEPSEEK_API_KEY` | — | required for `/api/ask`; without it `/api/meta` reports `llm:false` |
| `LLM_MODEL` | `deepseek-flash` | the model used for tests for now |
| `LLM_THINKING` | `disabled` | sends `{"thinking":{"type":"disabled"}}`; `enabled` turns reasoning on, any other value omits the field for non-DeepSeek endpoints |
| `LLM_API_BASE` / `DEEPSEEK_API_BASE` | `https://api.deepseek.com/v1` | OpenAI-compatible base URL |
| `LLM_MAX_TOKENS` | `4096` | output cap; only matters when thinking is enabled |
| `RTK_URL` | `http://localhost:8791` | where `examples/live-server.ts` runs |
| `PORT` | `8792` | OpenUI server port |
| `SHARE_DB` | `examples/openui-terminal/data/shares.db` | SQLite file for shared screens, briefing slots, funnel events, alerts and triggers; created on start |
| `ALERT_EVAL_MS` | `15000` | evaluator interval (min 5000); `POST /api/alerts/evaluate` runs it on demand |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | — | optional Telegram delivery for fired alerts (`ALERT_TELEGRAM_*` aliases); unset = local inbox |
| `PUBLIC_BASE_URL` | — | optional base URL appended as a link in Telegram alert messages |
| `ADMIN_TOKEN` | — | protects `/api/alerts*` and `/api/ops` via `x-admin-token` / Bearer; `/alerts` asks once per tab; unset = open local mode with a startup warning |
| `TRUST_PROXY` | — | `1` behind a reverse proxy: take the first `X-Forwarded-For` hop for per-IP limits |
| `RL_*`, `LLM_*_MAX_*`, `SHARES_MAX_PER_IP_PER_DAY` | see Public pilot | per-minute IP limits and daily budgets; `0` disables one cap |

## Eval

`scripts/eval.ts` sends 15 questions (16 turns, including one follow-up and
three regime-map questions) straight to the model with the generated system
prompt, streams OpenUI Lang back and checks it with the same library schema the
browser uses. It reports parse errors, orphaned/unresolved statements, tool and
component coverage, latency and token usage. It needs the same `LLM_API_KEY`:

```bash
# thinking is disabled by default and tests use deepseek-flash only for now
bun run example:openui:eval --runs 2
bun run example:openui:eval --only regime_squeeze,liq_24h --out /tmp/openui-eval.json
```

What "passed" means: the program has a root, no parser errors, no unresolved or
orphaned statements, calls only allowed tools without `Mutation()`, and uses the
tools expected for the question. Expected components are reported separately.

Results on 2026-12-25 (`deepseek-flash`, `thinking: disabled`,
`temperature=0.2`, public exchange data; prompt context ≈ 7.4k tokens including
history, system prompt 27.5k chars):

| Runs | Questions passed | Clean turns | Tools / components hit | Mean total | p95 total | Mean first token |
|---|---|---|---|---|---|---|
| 2 | 14 / 15 | 30 / 32 | 32 / 32, 32 / 32 | 1.3 s | 1.8 s | 0.65 s |

The recurring miss is a formatting slip: in the BTC/ETH matrix question the
model writes an extra filtered/sorted helper (`focus` or `rows`) that no
component references, so it is dropped as orphaned. Everything else passes,
including all three regime-map questions. With thinking enabled (an earlier
prompt revision, also before the briefing work) the eval passed 15/15 over two
runs but averaged 2.2 s with a 1.4 s first token and occasionally spent
reasoning tokens. Thinking is off by default so tests stay fast and cheap;
`deepseek-v4-pro` is not used for now.

The briefing prompt is not part of the 15-question terminal eval; its generator
is covered by `server/briefings.test.ts` (clean fallback, model pass-through,
cache, refresh) and the browser flow is exercised end-to-end. Alerts have their
own unit coverage (`tests/alert-rule.test.ts`, `server/alert-parser.test.ts`,
`server/alerts.test.ts`): schema validation, evaluation semantics, JSON parsing
with retry, store/cooldown/pause/delivery behaviour.

An earlier revision of the prompt (three tools, nine components) passed 8/12 on
`flash`. It was not teaching that unreachable blocks are dropped, so some turns
created a `note` that was never listed in `Dashboard(...)`; one turn invented
`FormControl` / `Select` for an interactive filter; and one ran out of its
1,800-token budget while reasoning. The fixes live in `src/lib/contracts.ts`:
valid examples that reference every block, rules that only listed components
exist and that unanswerable questions get a `Note`-only dashboard, and a
4,096-token default. The regime-map additions passed their first eval without
prompt tuning.

## Limits by feature

What each feature deliberately does not cover yet.

### Ask the terminal
- Needs an OpenAI-compatible model key (`/api/ask` → 503 without it). The eval is small: 14/15 questions on `deepseek-flash` with thinking off over 2 runs; when a program has an orphaned statement the piece is dropped and reported in diagnostics, never executed.
- Data covers only the 4 Query tools: top-50 regime universe, Binance funding/matrix rows and tracked liquidation pairs. Everything else is out of scope.
- History keeps the last 7 messages. Generated views have no interactive filters or forms; windows and sorting are model-picked, tables sort in place.
- No user accounts; abuse control is per-IP rate limits and per-IP/global daily model budgets (see Public pilot). Model calls can still be slow or fail.

### Regime map
- Universe: top 50 Binance USD-M perps by 24h quote volume at server start, refreshed every 10 min. Other assets are absent.
- Coverage varies: at the time of writing Binance 50, Bybit ~47, OKX ~36 (USDT swaps). OKX rubik history loads in the background for ~30–40 s after start (5 req / 2 s limit).
- Hyperliquid has no public OI history: it joins a window only when the server's own 30 s in-memory samples reach back far enough (≈15 min uptime for 15m, 1 h for 1h, 4 h for 4h); a restart resets them.
- `then` is the nearest 5-minute bucket to `now − window` (±2.5 min); each asset aggregates only venues that have both ends. Funding APR assumes standard intervals (`fundingInfo`/8h fallback, Bybit field, OKX schedule, HL hourly).
- Scatter uses sqrt axes and clamps the funding colour at ±50%; metrics and tables use raw values.

### Share & fork
- Stores the OpenUI Lang program, not numbers: recipients see fresh data. Programs are re-parsed against the current library, so later component changes can break old links.
- No auth, ownership, edit, delete, expiry or moderation; anyone with the unlisted 12-char link can view it. Creating a share is rate-limited (20/min) and capped at 100/day per IP. Stats are aggregate counts only; forks are not stored as a graph.
- Per-link OG meta is injected by the Bun server (`:8792`), not by the Vite dev server (`:5192`).

### Morning briefing
- One cached program per UTC day + watchlist (1–6 symbols); "morning" is UTC, not the reader's timezone. No scheduled push/email and no account sync: the watchlist lives in browser `localStorage`.
- The brief is a program, not a snapshot — data is live; Regenerate creates a new share and leaves old links intact. Model-first with deterministic template fallback (`generator: model | template`).
- Watchlist symbols outside the top-50 regime universe get no regime row.
- `brief_view` counts reads; per-person next-day return cannot be measured without accounts. If the daily brief model budget is exhausted, `/brief` serves the deterministic template.

### Alerts
- Only the six supported metrics, 1–4 conditions, flat `AND`/`OR` (no nesting/`NOT`), request ≤ 400 chars. Parsing by the model can misread ambiguous wording — the confirm card is the guardrail; unsupported → 422.
- Per-asset liquidations cover only the majors tracked by `/api/liquidations`; `ALL` means those majors, not the whole market.
- Evaluation is polled every 15 s inside one process: spikes between polls can be missed, triggers during downtime are not replayed, and there is no distributed lease.
- With `ADMIN_TOKEN` set, all `/api/alerts*` endpoints need the admin token (the `/alerts` page asks once per tab); unset, they are open (local mode). One shared desk: no per-user accounts or ownership. Telegram uses one server-side chat id (env), otherwise triggers stay in the local inbox; failed Telegram delivery is not retried. Inbox keeps the latest 25 triggers; deleting an alert deletes its triggers.

### Stack
- Demo, not a hosted service: one Bun process, SQLite in `data/` (gitignored), public exchange APIs without keys (can throttle or fail). The public-pilot guard adds per-IP limits, daily LLM budgets and admin gating (see Public pilot); there are still no accounts, SLA or monitoring.
- Reasoning is off by default (`LLM_THINKING=disabled`); tests use `deepseek-flash` only for now. `@openuidev/svelte-lang@1.3.2` needs Svelte `^5.50.3` (repo: 5.59.1) and lacks React-only provenance/data-source hooks and observability publishing.

## Files

- `src/App.svelte` — hero, thread, streaming `/api/ask` client, composer.
- `src/lib/TurnView.svelte` — one answer: renderer, query error/retry, timing,
  diagnostics, raw OpenUI Lang.
- `src/lib/contracts.ts`, `src/lib/openui.ts`, `src/lib/prompt.ts` — components,
  tools and prompt from one set of contracts.
- `src/lib/components/` — the eleven Svelte components.
- `src/lib/tools.ts`, `src/lib/format.ts` — Query tools and value formatting.
- `src/lib/AlertView.svelte`, `src/lib/alert-rule.ts` — alerts page and the rule
  schema/evaluator shared by client and server; `tests/alert-rule.test.ts`.
- `server.ts` — model streaming, share API + OG meta injection, briefing API,
  alerts API + evaluator start, RTK proxy, static serving. `server/guard.ts`
  holds the rate limiter, SQLite daily budgets, admin auth and client-IP
  resolution; `server/shares.ts` is the SQLite store for shared screens,
  briefing slots and funnel events;
  `server/briefings.ts` composes and caches the briefing; `server/program.ts`
  validates programs and extracts titles; `server/alert-parser.ts` turns words
  into rules; `server/alerts.ts` stores/evaluates/delivers alerts. Each has a
  `*.test.ts` next to it.
- `examples/regime/` (in `examples/`) — pure regime classification, collector
  and unit tests, used by `examples/live-server.ts`.
- `scripts/eval.ts`, `tests/contracts.test.ts` — mini eval and contract tests.
- `Dockerfile`, `pilot.env.example` — single-container pilot image and the
  full environment template.
- `docs/` — screenshots: funding, liquidations, regime map, shared screen,
  morning briefing, alerts.
