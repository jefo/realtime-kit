# Live terminal

A live Svelte demo that proves one thing: **one SSE session can drive two
independent panels**.

- Candlestick chart: `lightweight-charts` on Binance klines.
- Quotes panel: bid / ask / spread for six symbols.
- Stream log: both `kline` and `quote` events from the same session.
- Proof strip: one session, 12 logical subscriptions, one upstream WebSocket.

Clicking a row switches the chart. The session id stays the same: the client
already has a kline subscription for every symbol, so switching does not open a
new connection.

## Run

```bash
# from the repository root
bun run example:live-server   # http://localhost:8791
bun run example:live          # http://localhost:5191 (Vite proxy)
```

Or build once and serve the SPA from Bun:

```bash
bun run example:live:build
bun run example:live-server
```

## Data

Public Binance market data. Spot is the default because it works from more
regions. If your host can reach USD-M futures streams:

```bash
MARKET=futures bun run example:live-server
```

The demo does not use the proprietary TradingView Charting Library; the chart is
Apache-2.0 `lightweight-charts`.

## Files

- `src/App.svelte` — session, chart, quotes table, stream log.
- `vite.config.ts` — aliases workspace packages to source and proxies `/rt` and
  `/api` to the Bun server.
- `../live-server.ts` — Binance WS → `MarketHub` → `SubscriptionGateway` → SSE,
  plus the history endpoint and static file serving.
