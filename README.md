# Realtime Kit

[![CI](https://github.com/jefo/realtime-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/jefo/realtime-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Small, tested building blocks for real-time market terminals: normalized
exchange ingest, multiplexed SSE sessions, a UDF datafeed, and Svelte UI
primitives. Framework-agnostic where it matters, no proprietary charting library.

![Realtime Kit terminal](docs/screenshot-terminal.png)

## Status

**0.1 alpha.** The code is tested and the packages build, but the npm name and
scope will be finalized before the first publish. The API may change in 0.x.

Not on npm yet. Install from source:

```bash
git clone https://github.com/jefo/realtime-kit
cd realtime-kit
bun install
bun test
bun run test:ui
```

## What is inside

| Package | What it does |
|---|---|
| [`@rtkit/market-ingest`](packages/market-ingest) | Normalizes exchange events (`quote`, `kline`, `funding`, `liquidation`), reference-counts upstream subscriptions, caches the latest value. Binance connector included. |
| [`@rtkit/subscriptions`](packages/rt-subscriptions) | One SSE stream per session, deterministic subscription keys, bounded queues, first/last subscriber lifecycle hooks, typed client with reconnect. |
| [`@rtkit/udf-datafeed`](packages/udf-datafeed) | UDF server for TradingView-compatible charts: `config`, `symbols`, `history`, `time`, `search`, `quotes`. Bring your own `DataProvider`. |
| [`@rtkit/terminal-kit`](packages/terminal-kit) | Svelte 5 components for dense terminals: table, order book, sparkline, metric, connection badge, theme tokens, plus an optional `PriceChart` on Apache-2.0 `lightweight-charts`. |

Each package is independently usable. There are no runtime dependencies between
them.

## Why

Most real-time dashboards start with one stream per widget and end with duplicate
subscriptions, reconnect storms and a slow consumer that grows memory. These
packages encode the parts that are hard to get right:

- fan-out and multiplexing instead of duplicate upstream connections;
- bounded queues with an explicit overflow policy;
- upstream lifecycle tied to subscriber count;
- a datafeed contract for charts without a vendor library;
- UI primitives that do not pull in a CSS framework; the optional chart entry
  uses Apache-2.0 `lightweight-charts`.

## Demos

```bash
bun run example:udf       # candlestick chart on in-memory data, localhost:8585
bun run example:bridge    # Binance WS -> normalized events -> SSE, localhost:8790
bun run example:terminal  # Svelte terminal dashboard, localhost:5190
```

### Live terminal: one stream, two panels

![Live terminal: one SSE stream updates a candlestick chart and a quotes panel](examples/live-terminal/docs/screenshot.png)

A live Svelte demo where **one SSE session** feeds a price chart, a quotes panel
and a stream log. It subscribes to 12 logical streams (`kline` and `quote` for
six symbols) and updates both panels from the same connection. The chart supports
candles, line and area views plus `1m`–`1d` timeframes; switching the pair keeps
the session, switching the timeframe replaces it with new kline subscriptions.

```bash
# terminal 1
bun run example:live-server   # API + SSE on http://localhost:8791

# terminal 2
bun run example:live          # Vite on http://localhost:5191 (proxies /rt and /api)
```

For a single process, build the demo and let the Bun server serve it:

```bash
bun run example:live:build
bun run example:live-server
# open http://localhost:8791
```

The same server also exposes the data used by the Maximus Arena client:

- `GET /api/funding` — Binance USD-M `premiumIndex` + 24h ticker, crypto
  perpetuals only, refreshed every 10 s;
- `GET /api/funding-matrix` — the same funding data as an asset × exchange
  matrix (Binance / OKX / Bybit), used by the old Maximus table design;
- `GET /api/liquidations` — public OKX liquidation history across 10 major
  pairs, with 1h/4h/12h/24h windows, hourly series for the chart and the latest
  100 events;
- `GET /api/regime-map?window=15m|1h|4h` — open interest in USD aggregated
  across Binance, Bybit, OKX and (once sampled) Hyperliquid, joined with price
  and funding into four OI × price quadrants for the top 50 USD-M perps;
- `GET /api/ticker?symbols=BTCUSDT,ETHUSDT` — 24h quote stats;
- `GET /udf` — UDF history/config for TradingView-compatible charts.

The demo uses public Binance spot market data by default. Set
`MARKET=futures` if your host can reach USD-M futures streams (some regions
block them). It needs a running Bun server: a static host alone is not enough.
The chart is
[`lightweight-charts`](https://github.com/tradingview/lightweight-charts)
(Apache-2.0), not the proprietary TradingView Charting Library.

Deploy the server to any host that runs containers or Bun (Fly.io, Render, a
VPS). The included Dockerfile builds the SPA and serves it from the same Bun
process:

```bash
docker build -f examples/live-terminal/Dockerfile -t rtk-live .
docker run --rm -p 8791:8791 rtk-live
# open http://localhost:8791
```

The terminal demo uses mock data and has no backend. A manual Pages workflow
builds and deploys it: enable **Settings → Pages → Source: GitHub Actions**, then
run the `pages` workflow from the Actions tab.

### Ask the terminal: OpenUI over live data

![OpenUI terminal: the short-squeeze radar with the short-squeeze quadrant highlighted](examples/openui-terminal/docs/screenshot-regime.png)

The same live server can also feed a **generative UI** demo. A question goes to a
model, which streams OpenUI Lang against eleven typed Svelte components; `Query()`
tools load the numbers from the funding, liquidation and open-interest regime
endpoints above, so the model composes the view but never writes market values.
The regime map aggregates open interest across Binance, Bybit, OKX and — once its
own samples reach back far enough — Hyperliquid, and sorts every asset into one of
four quadrants: new longs, short squeeze, new shorts, long flush. A finished
answer can also be shared as a **live link**: `/d/:id` re-renders the saved OpenUI
Lang program on fresh data and lets the visitor fork it with their own question.
`/brief` turns the same pieces into a **daily morning briefing**: a watchlist-aware
dashboard (24h liquidations, 4h regime map, funding extremes) composed once per
UTC day and watchlist, cached, regenerable and shareable the same way. `/alerts`
turns a sentence into a validated JSON rule, shows a confirm card, and a
deterministic server evaluator checks armed rules against live data every 15 s
(triggers go to a local inbox, or to Telegram with a bot token). It uses
`@openuidev/svelte-lang` in the browser and `@openuidev/lang-core` on the server
for the prompt generated from the same component contracts.

```bash
# terminal 1: live data, as above
bun run example:live-server

# terminal 2: OpenUI server on :8792 — needs an OpenAI-compatible model key
LLM_API_KEY=sk-... LLM_MODEL=deepseek-flash bun run example:openui-server

# dev UI on :5192, or build once and open http://localhost:8792
bun run example:openui
# bun run example:openui:build

# mini eval: 15 questions (funding, liquidations, regime map, follow-up),
# parse / tool / latency / token checks
bun run example:openui:eval --runs 2
```

Per-feature limits are listed concisely in
[`examples/openui-terminal/README.md`](examples/openui-terminal/README.md#limits-by-feature).

For a public pilot the example adds a small guard (`server/guard.ts`): per-IP
rate limits, daily LLM budgets and share caps persisted in SQLite, an optional
`ADMIN_TOKEN` protecting `/api/alerts*` and `/api/ops`, and a `/api/ops` funnel
summary. `examples/openui-terminal/Dockerfile` and `pilot.env.example` are
ready for a single-container deploy; see the
[Public pilot section](examples/openui-terminal/README.md#public-pilot--release-readiness).

On `deepseek-flash` with thinking disabled the current prompt passes 14/15
questions (30/32 turns clean over two runs) in ~1.3 s per answer; the one
recurring miss is an unused helper in the BTC/ETH matrix question. With thinking
enabled an earlier prompt passed 15/15 in ~2.2 s. Tests stay on flash with
thinking off for now. Definitions, limits and the eval table are in
[`examples/openui-terminal/README.md`](examples/openui-terminal/README.md).

## Prior art

This is not a replacement for the tools below; it is a different layer.

- **ccxt / cryptofeed** unify exchange APIs. This repo normalizes events for
  transport and UI; a ccxt connector could feed `MarketHub`.
- **better-sse / eventsource** provide SSE plumbing. `@rtkit/subscriptions` adds
  sessions, refcounting, bounded queues and lifecycle hooks.
- **lightweight-charts / TradingView** render charts. `@rtkit/udf-datafeed` is a
  datafeed for UDF-compatible charts, and `@rtkit/terminal-kit/chart` wraps
  `lightweight-charts` when you want a ready-made Svelte price panel.
- **terminal-kit** (the npm package by cronvel) is a terminal-emulator UI
  library, unrelated to this project. The final project name will avoid that
  collision.

## Limitations

Honest list for a 0.1:

- Binance is the only bundled exchange connector; the interfaces are ready for
  more.
- Subscriptions are exact-match; no wildcards or patterns.
- SSE is at-most-once; there is no replay buffer or `Last-Event-ID` replay.
- Authentication and billing are your responsibility. Session IDs are bearer
  capabilities.
- `DataTable` does not virtualize; it is suitable for hundreds, not tens of
  thousands of rows without a controlled/manual mode.
- `PriceChart` is a thin `lightweight-charts` wrapper: candles, line, area and
  volume, without drawing tools or indicators.
- SSR is not covered by tests yet.
- The API may change in 0.x.

## Security

- CORS is disabled by default in both HTTP handlers; opt in with `cors: true` or
  an explicit origin.
- `POST /subscribe` has a request body limit (64 KiB by default).
- Put the gateway behind authentication and a proxy; do not expose it as an open
  proxy to exchange APIs.
- Report vulnerabilities via [SECURITY.md](SECURITY.md), not a public issue.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Bug reports and API feedback are
welcome; this is an early project and the discussion is the point.

More docs: [architecture](docs/architecture.md) · [roadmap](ROADMAP.md) ·
[release process](RELEASE.md).

## License

MIT. See [LICENSE](LICENSE). Not affiliated with TradingView or Binance.
