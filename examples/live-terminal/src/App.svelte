<script lang="ts">
  import { onMount } from "svelte";
  import {
    createChart,
    CrosshairMode,
    type IChartApi,
    type ISeriesApi,
    type UTCTimestamp,
  } from "lightweight-charts";
  import {
    SubscriptionsClient,
    type ClientEnvelope,
    type Subscription,
  } from "@rtkit/subscriptions";
  import {
    ConnectionBadge,
    DataTable,
    formatInteger,
    formatPrice,
    formatTime,
    type Column,
  } from "@rtkit/terminal-kit";

  type Bar = {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  };

  type KlineEvent = {
    type: "kline";
    symbol: string;
    interval: string;
    openTime: number;
    closeTime: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    closed: boolean;
    ts: number;
  };

  type QuoteEvent = {
    type: "quote";
    symbol: string;
    bid: number;
    ask: number;
    bidSize?: number;
    askSize?: number;
    ts: number;
  };

  type QuoteRow = {
    symbol: string;
    label: string;
    bid: number;
    ask: number;
    spreadBps: number;
    decimals: number;
    hasQuote: boolean;
  };

  type LogRow = {
    id: number;
    topic: string;
    detail: string;
    ts: number;
  };

  type Stats = {
    events: number;
    kline: number;
    quote: number;
    subscriptions: number;
    sessionId: string;
    upstream: string;
    serverSessions: number;
    market: string;
  };

  type Timeframe = (typeof TIMEFRAMES)[number];
  type ChartStyle = "candles" | "line" | "area";
  type PriceSeries = ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;

  const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT"];
  const TIMEFRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"] as const;
  const CHART_STYLES: Array<{ id: ChartStyle; label: string }> = [
    { id: "candles", label: "Candles" },
    { id: "line", label: "Line" },
    { id: "area", label: "Area" },
  ];
  const MAX_LOG = 7;

  let selected = $state("BTCUSDT");
  let interval = $state<Timeframe>("1m");
  let chartStyle = $state<ChartStyle>("candles");
  let historyLoading = $state(false);
  let quoteRows = $state<QuoteRow[]>([]);
  let logRows = $state<LogRow[]>([]);
  let stats = $state<Stats>({
    events: 0,
    kline: 0,
    quote: 0,
    subscriptions: 0,
    sessionId: "—",
    upstream: "idle",
    serverSessions: 0,
    market: "spot",
  });
  let connection = $state<"connecting" | "live" | "reconnecting" | "offline">("connecting");
  let latency = $state(0);
  let clock = $state(Date.now());
  let chartError = $state<string | null>(null);
  let selectedBar = $state<KlineEvent | null>(null);
  let selectedQuote = $state<QuoteEvent | null>(null);
  let chartEl = $state<HTMLDivElement | null>(null);

  let chart: IChartApi | null = null;
  let priceSeries: PriceSeries | null = null;
  let volume: ISeriesApi<"Histogram"> | null = null;
  let client: SubscriptionsClient | null = null;

  const quotes = new Map<string, QuoteEvent>();
  const klines = new Map<string, KlineEvent>();
  const history = new Map<string, Bar[]>();
  const lastBarTime = new Map<string, number>();
  let historyReady = "";
  let subscribeToken = 0;

  let logSeq = 0;
  let pendingLog: LogRow[] = [];
  let counters = { events: 0, kline: 0, quote: 0 };
  let disposed = false;

  function barKey(symbol: string, timeframe: string): string {
    return `${symbol}:${timeframe}`;
  }

  function activeKey(): string {
    return barKey(selected, interval);
  }

  const badgeStatus = $derived(
    connection === "live"
      ? "live"
      : connection === "offline"
        ? "offline"
        : connection,
  );
  const selectedLabel = $derived(selected.replace("USDT", " / USDT"));
  const selectedPrice = $derived(selectedBar?.close ?? selectedQuote?.bid ?? 0);
  const selectedDecimals = $derived(decimalsFor(selectedPrice));
  const sessionShort = $derived(
    stats.sessionId === "—" ? "—" : stats.sessionId.slice(0, 8),
  );

  function decimalsFor(price: number): number {
    if (!Number.isFinite(price) || price === 0) return 2;
    if (price >= 100) return 2;
    if (price >= 1) return 3;
    if (price >= 0.1) return 4;
    return 5;
  }

  function toQuoteRow(symbol: string): QuoteRow {
    const quote = quotes.get(symbol);
    const bid = quote?.bid ?? 0;
    const ask = quote?.ask ?? 0;
    const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : 0;
    return {
      symbol,
      label: symbol.replace("USDT", " / USDT"),
      bid,
      ask,
      spreadBps: mid > 0 ? ((ask - bid) / mid) * 10_000 : 0,
      decimals: decimalsFor(mid || bid || ask),
      hasQuote: quote !== undefined,
    };
  }

  const columns: Column<QuoteRow>[] = [
    {
      key: "symbol",
      header: "Market",
      value: (row) => row.symbol,
      format: (_value, row) => row.label,
    },
    {
      key: "bid",
      header: "Bid",
      align: "right",
      value: (row) => row.bid,
      format: (value, row) =>
        row.hasQuote ? formatPrice(Number(value), row.decimals) : "—",
      cellClass: (_value, row) => (row.hasQuote ? "up" : ""),
    },
    {
      key: "ask",
      header: "Ask",
      align: "right",
      value: (row) => row.ask,
      format: (value, row) =>
        row.hasQuote ? formatPrice(Number(value), row.decimals) : "—",
      cellClass: (_value, row) => (row.hasQuote ? "down" : ""),
    },
    {
      key: "spread",
      header: "Spread",
      align: "right",
      value: (row) => row.spreadBps,
      format: (value, row) =>
        row.hasQuote ? `${Number(value).toFixed(1)} bps` : "—",
    },
  ];

  function toCandle(bar: Bar) {
    return {
      time: bar.time as UTCTimestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    };
  }

  function toLine(bar: Bar) {
    return {
      time: bar.time as UTCTimestamp,
      value: bar.close,
    };
  }

  function toVolume(bar: Bar) {
    return {
      time: bar.time as UTCTimestamp,
      value: bar.volume,
      color:
        bar.close >= bar.open
          ? "rgba(63, 185, 80, 0.32)"
          : "rgba(248, 81, 73, 0.32)",
    };
  }

  function setPriceSeriesData(series: PriceSeries, bars: Bar[], style: ChartStyle): void {
    if (style === "candles") {
      (series as ISeriesApi<"Candlestick">).setData(bars.map(toCandle));
    } else if (style === "line") {
      (series as ISeriesApi<"Line">).setData(bars.map(toLine));
    } else {
      (series as ISeriesApi<"Area">).setData(bars.map(toLine));
    }
  }

  function updatePriceSeries(series: PriceSeries, bar: Bar, style: ChartStyle): void {
    if (style === "candles") {
      (series as ISeriesApi<"Candlestick">).update(toCandle(bar));
    } else if (style === "line") {
      (series as ISeriesApi<"Line">).update(toLine(bar));
    } else {
      (series as ISeriesApi<"Area">).update(toLine(bar));
    }
  }

  function createPriceSeries(): void {
    if (!chart) return;
    if (priceSeries) {
      chart.removeSeries(priceSeries);
      priceSeries = null;
    }
    if (chartStyle === "candles") {
      priceSeries = chart.addCandlestickSeries({
        upColor: "#3fb950",
        downColor: "#f85149",
        borderVisible: false,
        wickUpColor: "#3fb950",
        wickDownColor: "#f85149",
      });
    } else if (chartStyle === "line") {
      priceSeries = chart.addLineSeries({
        color: "#d4af37",
        lineWidth: 2,
        priceLineVisible: false,
      });
    } else {
      priceSeries = chart.addAreaSeries({
        lineColor: "#d4af37",
        topColor: "rgba(212, 175, 55, 0.26)",
        bottomColor: "rgba(212, 175, 55, 0.02)",
        lineWidth: 2,
        priceLineVisible: false,
      });
    }
  }

  function clearChartView(): void {
    if (priceSeries) setPriceSeriesData(priceSeries, [], chartStyle);
    volume?.setData([]);
    lastBarTime.set(activeKey(), 0);
    historyReady = "";
  }

  function applyHistory(key: string): void {
    if (!priceSeries || !volume) return;
    const bars = history.get(key) ?? [];
    setPriceSeriesData(priceSeries, bars, chartStyle);
    volume.setData(bars.map(toVolume));
    lastBarTime.set(key, bars.at(-1)?.time ?? 0);
    historyReady = key;
    historyLoading = false;
    chart?.timeScale().fitContent();

    const latest = klines.get(key);
    if (latest) updateChart(latest, true);
  }

  async function loadHistory(symbol: string, timeframe: Timeframe): Promise<void> {
    const key = barKey(symbol, timeframe);
    if (history.has(key)) {
      if (key === activeKey()) applyHistory(key);
      return;
    }

    if (key === activeKey()) {
      historyLoading = true;
      chartError = null;
    }

    try {
      const response = await fetch(
        `/api/history?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=500`,
      );
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`history ${response.status}: ${body.slice(0, 120)}`);
      }
      const data = (await response.json()) as { bars: Bar[] };
      history.set(key, data.bars);
      if (key === activeKey()) applyHistory(key);
    } catch (error) {
      if (key === activeKey()) {
        chartError = error instanceof Error ? error.message : String(error);
        historyLoading = false;
      }
    }
  }

  function updateChart(kline: KlineEvent, force = false): void {
    if (!priceSeries || !volume) return;
    const key = barKey(kline.symbol, kline.interval);
    if (!force && (key !== activeKey() || historyReady !== key)) return;

    const time = Math.floor(kline.openTime / 1_000);
    const last = lastBarTime.get(key) ?? 0;
    if (time < last) return;

    const bar: Bar = {
      time,
      open: kline.open,
      high: kline.high,
      low: kline.low,
      close: kline.close,
      volume: kline.volume,
    };

    updatePriceSeries(priceSeries, bar, chartStyle);
    volume.update(toVolume(bar));
    lastBarTime.set(key, time);

    const bars = history.get(key);
    if (bars) {
      const tail = bars.at(-1);
      if (!tail || time > tail.time) bars.push(bar);
      else if (time === tail.time) bars[bars.length - 1] = bar;
    }
    selectedBar = kline;
  }

  function selectSymbol(symbol: string): void {
    if (symbol === selected) return;
    selected = symbol;
    selectedQuote = quotes.get(symbol) ?? null;
    chartError = null;
    const key = activeKey();
    selectedBar = klines.get(key) ?? null;
    if (history.has(key)) {
      applyHistory(key);
    } else {
      clearChartView();
      void loadHistory(symbol, interval);
    }
  }

  function selectTimeframe(next: Timeframe): void {
    if (next === interval) return;
    interval = next;
    chartError = null;
    const key = activeKey();
    selectedBar = klines.get(key) ?? null;
    if (history.has(key)) {
      applyHistory(key);
    } else {
      clearChartView();
      void loadHistory(selected, interval);
    }
    // A new interval needs new kline subscriptions, so the one SSE session is
    // replaced; switching the pair keeps the existing session.
    void subscribeSession(interval, 0, true);
  }

  function selectChartStyle(style: ChartStyle): void {
    if (style === chartStyle) return;
    chartStyle = style;
    createPriceSeries();
    const key = activeKey();
    if (history.has(key)) {
      applyHistory(key);
    } else if (priceSeries) {
      setPriceSeriesData(priceSeries, [], chartStyle);
    }
  }

  function pushLog(topic: string, detail: string): void {
    logSeq += 1;
    pendingLog.push({ id: logSeq, topic, detail, ts: Date.now() });
    if (pendingLog.length > 40) pendingLog = pendingLog.slice(-40);
  }

  function handleEvent(event: ClientEnvelope): void {
    const data = event.data as KlineEvent | QuoteEvent | undefined;
    if (!data || typeof data !== "object") return;

    counters.events += 1;

    if (event.topic === "kline") {
      const kline = data as KlineEvent;
      counters.kline += 1;
      klines.set(barKey(kline.symbol, kline.interval), kline);
      updateChart(kline);
      pushLog(
        "kline",
        `${kline.symbol} ${kline.interval} · ${formatPrice(
          kline.close,
          decimalsFor(kline.close),
        )}${kline.closed ? " · closed" : ""}`,
      );
      return;
    }

    if (event.topic === "quote") {
      const quote = data as QuoteEvent;
      counters.quote += 1;
      quotes.set(quote.symbol, quote);
      latency = Math.max(0, Date.now() - quote.ts);
      if (quote.symbol === selected) selectedQuote = quote;
      if (Math.random() < 0.12) {
        pushLog(
          "quote",
          `${quote.symbol} · ${formatPrice(
            quote.bid,
            decimalsFor(quote.bid),
          )} / ${formatPrice(quote.ask, decimalsFor(quote.ask))}`,
        );
      }
    }
  }

  function flushUi(): void {
    quoteRows = SYMBOLS.map(toQuoteRow);
    if (pendingLog.length > 0) {
      logRows = [...pendingLog].reverse().concat(logRows).slice(0, MAX_LOG);
      pendingLog = [];
    }
  }

  async function pollStatus(): Promise<void> {
    try {
      const response = await fetch("/api/status");
      if (!response.ok) return;
      const data = (await response.json()) as {
        upstream: string;
        market?: string;
        gateway?: { sessions?: number };
      };
      stats = {
        ...stats,
        upstream: data.upstream,
        market: data.market ?? stats.market,
        serverSessions: data.gateway?.sessions ?? 0,
      };
    } catch {
      stats = { ...stats, upstream: "unknown" };
    }
  }

  function buildSubscriptions(timeframe: Timeframe): Subscription[] {
    const subscriptions: Subscription[] = [];
    for (const symbol of SYMBOLS) {
      subscriptions.push({ topic: "quote", params: { symbol } });
      subscriptions.push({
        topic: "kline",
        params: { symbol, interval: timeframe },
      });
    }
    return subscriptions;
  }

  async function subscribeSession(
    timeframe: Timeframe,
    attempt = 0,
    replace = false,
  ): Promise<void> {
    if (!client) return;
    const token = ++subscribeToken;
    if (replace) client.close();

    try {
      const info = await client.subscribe(buildSubscriptions(timeframe));
      if (token !== subscribeToken || disposed) return;
      stats = {
        ...stats,
        subscriptions: info.subscriptions.length,
        sessionId: info.id,
      };
      chartError = null;
    } catch (error) {
      if (token !== subscribeToken || disposed) return;
      if (attempt < 8) {
        connection = "reconnecting";
        setTimeout(() => {
          if (!disposed && token === subscribeToken) {
            void subscribeSession(timeframe, attempt + 1);
          }
        }, 1_500);
      } else {
        connection = "offline";
        chartError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  onMount(() => {
    if (!chartEl) return;

    chart = createChart(chartEl, {
      layout: {
        background: { color: "transparent" },
        textColor: "#8b95a3",
      },
      grid: {
        vertLines: { color: "#1a212a" },
        horzLines: { color: "#1a212a" },
      },
      rightPriceScale: { borderColor: "#232b35" },
      timeScale: {
        borderColor: "#232b35",
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    });

    createPriceSeries();

    volume = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chart.timeScale().applyOptions({ rightOffset: 4, barSpacing: 7 });

    const subscriptionClient = new SubscriptionsClient({
      url: "/rt",
      reconnect: true,
    });
    client = subscriptionClient;

    subscriptionClient.onState((state, error) => {
      connection =
        state === "open"
          ? "live"
          : state === "closed"
            ? "offline"
            : (state as "connecting" | "reconnecting");
      if (error) chartError = error.message;
    });
    subscriptionClient.onAny(handleEvent);

    void subscribeSession(interval);
    void loadHistory(selected, interval);
    void pollStatus();

    const uiTimer = setInterval(flushUi, 120);
    const statsTimer = setInterval(() => {
      stats = { ...stats, ...counters };
    }, 250);
    const clockTimer = setInterval(() => {
      clock = Date.now();
    }, 1_000);
    const statusTimer = setInterval(() => void pollStatus(), 2_000);

    return () => {
      disposed = true;
      clearInterval(uiTimer);
      clearInterval(statsTimer);
      clearInterval(clockTimer);
      clearInterval(statusTimer);
      subscriptionClient.close();
      chart?.remove();
      chart = null;
      priceSeries = null;
      volume = null;
    };
  });
</script>

<div class="rtk-surface">
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">RTK</span>
        <span class="brand-name">live terminal</span>
      </div>
      <div class="topbar-right">
        <ConnectionBadge status={badgeStatus} latencyMs={latency} />
        <span class="session-chip">session {sessionShort}</span>
      </div>
    </header>

    <section class="proof" aria-labelledby="proof-title">
      <div class="proof-copy">
        <p class="kicker">one connection · two panels</p>
        <h1 id="proof-title">
          Один поток.<br />
          Два живых экрана.
        </h1>
        <p class="lede">
          График и панель котировок обновляются из одной SSE-сессии. Внутри —
          12 логических подписок: kline и quote по шести парам. Клик по строке
          меняет график без нового соединения, а смена таймфрейма заменяет
          сессию под новый набор kline-подписок.
        </p>
      </div>

      <dl class="proof-stats">
        <div>
          <dt>SSE sessions</dt>
          <dd>1</dd>
        </div>
        <div>
          <dt>Logical subs</dt>
          <dd>{stats.subscriptions || "—"}</dd>
        </div>
        <div>
          <dt>Upstream</dt>
          <dd class:ok={stats.upstream === "open"}>{stats.upstream}</dd>
        </div>
        <div>
          <dt>Events</dt>
          <dd>{formatInteger(stats.events)}</dd>
        </div>
      </dl>
    </section>

    <div class="flow" aria-label="Путь данных">
      <span class="flow-label">one path</span>
      <span class="flow-node">Binance WS</span>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <span class="flow-node">MarketHub</span>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <span class="flow-node flow-node-accent">1 SSE session</span>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <span class="flow-chips">
        <span class="chip chip-kline">kline ×6 · {interval}</span>
        <span class="chip chip-quote">quote ×6</span>
      </span>
    </div>

    <main class="grid">
      <section class="card chart-card" aria-labelledby="chart-title">
        <div class="card-head">
          <div>
            <strong id="chart-title">{selectedLabel}</strong>
            <span class="muted"> · {interval} · Binance {stats.market}</span>
          </div>
          <div class="last">
            <span class="last-value">
              {selectedPrice
                ? formatPrice(selectedPrice, selectedDecimals)
                : "—"}
            </span>
            <span class="last-label">last</span>
          </div>
        </div>

        <div class="chart-controls">
          <div class="seg" role="group" aria-label="Timeframe">
            {#each TIMEFRAMES as timeframe (timeframe)}
              <button
                type="button"
                class:active={timeframe === interval}
                aria-pressed={timeframe === interval}
                onclick={() => selectTimeframe(timeframe)}
              >
                {timeframe}
              </button>
            {/each}
          </div>
          <div class="seg" role="group" aria-label="Chart type">
            {#each CHART_STYLES as style (style.id)}
              <button
                type="button"
                class:active={style.id === chartStyle}
                aria-pressed={style.id === chartStyle}
                onclick={() => selectChartStyle(style.id)}
              >
                {style.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="chart" bind:this={chartEl}></div>

        {#if historyLoading}
          <p class="muted chart-loading" role="status">
            Loading {selectedLabel} · {interval} history…
          </p>
        {/if}

        {#if chartError}
          <p class="error" role="status">{chartError}</p>
        {/if}

        <div class="chart-foot">
          <span>O {selectedBar ? formatPrice(selectedBar.open, selectedDecimals) : "—"}</span>
          <span>H {selectedBar ? formatPrice(selectedBar.high, selectedDecimals) : "—"}</span>
          <span>L {selectedBar ? formatPrice(selectedBar.low, selectedDecimals) : "—"}</span>
          <span>C {selectedBar ? formatPrice(selectedBar.close, selectedDecimals) : "—"}</span>
          <span class="muted">{formatTime(clock, { seconds: true })} UTC</span>
        </div>
      </section>

      <aside class="card quotes-card" aria-labelledby="quotes-title">
        <div class="card-head">
          <strong id="quotes-title">Quotes</strong>
          <span class="muted">click a row to switch</span>
        </div>

        <DataTable
          rows={quoteRows}
          {columns}
          rowKey={(row) => row.symbol}
          selectedKey={selected}
          onRowClick={(row) => selectSymbol(row.symbol)}
          maxHeight="none"
        />

        <dl class="session">
          <div>
            <dt>session</dt>
            <dd>{sessionShort}</dd>
          </div>
          <div>
            <dt>upstream</dt>
            <dd class:ok={stats.upstream === "open"}>{stats.upstream}</dd>
          </div>
          <div>
            <dt>kline / quote</dt>
            <dd>{stats.kline} / {stats.quote}</dd>
          </div>
          <div>
            <dt>server sessions</dt>
            <dd>{stats.serverSessions}</dd>
          </div>
        </dl>
      </aside>

      <section class="card log-card" aria-labelledby="log-title">
        <div class="card-head">
          <strong id="log-title">Stream log</strong>
          <span class="muted">same session · last {MAX_LOG}</span>
        </div>

        <ol class="log">
          {#each logRows as row (row.id)}
            <li>
              <span class="topic" data-topic={row.topic}>{row.topic}</span>
              <span class="detail">{row.detail}</span>
              <span class="time">{formatTime(row.ts, { seconds: true })}</span>
            </li>
          {:else}
            <li class="empty">Ожидаю события из одной SSE-сессии…</li>
          {/each}
        </ol>
      </section>
    </main>

    <footer class="footer">
      <span>one SSE session · kline + quote</span>
      <span>Binance {stats.market} · public market data</span>
    </footer>
  </div>
</div>

<style>
  :global(html),
  :global(body) {
    margin: 0;
    min-height: 100%;
    background: #0b0e11;
  }

  :global(#app) {
    min-height: 100vh;
  }

  .rtk-surface {
    min-height: 100vh;
    background:
      radial-gradient(900px 420px at 18% -10%, rgba(212, 175, 55, 0.08), transparent 60%),
      #0b0e11;
    color: #e6e9ee;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }

  .shell {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 1320px;
    margin: 0 auto;
    padding: 16px;
    min-height: 100vh;
    box-sizing: border-box;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 2px 2px 6px;
  }

  .brand {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-family: var(--rtk-mono);
  }

  .brand-mark {
    color: var(--rtk-accent);
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.12em;
  }

  .brand-name {
    color: var(--rtk-muted);
    font-size: 10px;
    letter-spacing: 0.18em;
    text-transform: uppercase;
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .session-chip {
    padding: 4px 9px;
    border: 1px solid var(--rtk-border);
    border-radius: 999px;
    color: var(--rtk-faint);
    font-family: var(--rtk-mono);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .proof {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(320px, 0.72fr);
    gap: clamp(20px, 4vw, 56px);
    align-items: end;
    padding: clamp(24px, 4vw, 48px) 0 clamp(18px, 3vw, 32px);
    border-bottom: 1px solid var(--rtk-border);
  }

  .kicker {
    margin: 0 0 14px;
    color: var(--rtk-accent);
    font-family: var(--rtk-mono);
    font-size: 10px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }

  .proof h1 {
    margin: 0;
    max-width: 12ch;
    font-size: clamp(38px, 5.6vw, 76px);
    font-weight: 600;
    line-height: 0.94;
    letter-spacing: -0.05em;
  }

  .lede {
    max-width: 58ch;
    margin: 22px 0 0;
    color: var(--rtk-muted);
    font-size: clamp(14px, 1.4vw, 16px);
    line-height: 1.55;
  }

  .proof-stats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0;
    margin: 0;
    border-top: 1px solid var(--rtk-border);
    border-left: 1px solid var(--rtk-border);
  }

  .proof-stats div {
    padding: 14px 16px;
    border-right: 1px solid var(--rtk-border);
    border-bottom: 1px solid var(--rtk-border);
  }

  .proof-stats dt {
    color: var(--rtk-faint);
    font-family: var(--rtk-mono);
    font-size: 9px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .proof-stats dd {
    margin: 6px 0 0;
    color: var(--rtk-text);
    font-family: var(--rtk-mono);
    font-size: 20px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .ok {
    color: var(--rtk-up) !important;
  }

  .flow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
    padding: 10px 12px;
    border: 1px solid var(--rtk-border);
    border-radius: var(--rtk-radius);
    background: var(--rtk-panel);
    font-family: var(--rtk-mono);
    font-size: 10px;
    color: var(--rtk-muted);
  }

  .flow-label {
    color: var(--rtk-faint);
    font-size: 9px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    margin-right: 4px;
  }

  .flow-node {
    padding: 5px 8px;
    border: 1px solid var(--rtk-border-strong);
    border-radius: 4px;
    color: var(--rtk-text);
  }

  .flow-node-accent {
    border-color: var(--rtk-accent);
    color: var(--rtk-accent);
  }

  .flow-arrow {
    color: var(--rtk-faint);
  }

  .flow-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .chip {
    padding: 5px 8px;
    border: 1px solid var(--rtk-border);
    border-radius: 4px;
    background: var(--rtk-panel-2);
  }

  .chip-kline {
    color: #8ecbff;
  }

  .chip-quote {
    color: #9be49b;
  }

  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(320px, 0.62fr);
    grid-template-areas:
      "chart quotes"
      "log quotes";
    gap: 12px;
    align-items: stretch;
  }

  .card {
    padding: 12px 14px;
    border: 1px solid var(--rtk-border);
    border-radius: var(--rtk-radius);
    background: var(--rtk-panel);
    min-width: 0;
  }

  .chart-card {
    grid-area: chart;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 460px;
  }

  .quotes-card {
    grid-area: quotes;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .log-card {
    grid-area: log;
  }

  .card-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  .card-head strong {
    color: var(--rtk-text);
    font-family: var(--rtk-mono);
    font-size: 13px;
    letter-spacing: 0.02em;
  }

  .muted {
    color: var(--rtk-muted);
    font-size: 10px;
  }

  .last {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .last-value {
    color: var(--rtk-text);
    font-family: var(--rtk-mono);
    font-size: 18px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .last-label {
    color: var(--rtk-faint);
    font-family: var(--rtk-mono);
    font-size: 9px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .chart-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .seg {
    display: inline-flex;
    overflow: hidden;
    border: 1px solid var(--rtk-border);
    border-radius: 6px;
    background: var(--rtk-panel-2);
  }

  .seg button {
    appearance: none;
    border: 0;
    border-right: 1px solid var(--rtk-border);
    background: transparent;
    color: var(--rtk-muted);
    padding: 5px 9px;
    font-family: var(--rtk-mono);
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }

  .seg button:last-child {
    border-right: 0;
  }

  .seg button:hover {
    color: var(--rtk-text);
  }

  .seg button.active {
    background: rgba(212, 175, 55, 0.14);
    color: var(--rtk-accent);
  }

  .chart {
    flex: 1;
    min-height: 360px;
    border: 1px solid var(--rtk-border);
    border-radius: var(--rtk-radius-sm);
    overflow: hidden;
  }

  .chart-loading {
    margin: 0;
  }

  .chart-foot {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px 14px;
    padding-top: 4px;
    border-top: 1px solid var(--rtk-border);
    color: var(--rtk-muted);
    font-family: var(--rtk-mono);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }

  .error {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid rgba(248, 81, 73, 0.4);
    border-radius: var(--rtk-radius-sm);
    background: rgba(248, 81, 73, 0.08);
    color: var(--rtk-down);
    font-family: var(--rtk-mono);
    font-size: 10px;
  }

  .quotes-card :global(.rtk-table-wrap) {
    border: 0;
    border-radius: 0;
  }

  .quotes-card :global(.rtk-table thead th:first-child),
  .quotes-card :global(.rtk-table tbody td:first-child) {
    padding-left: 0;
  }

  :global(.rtk-table td.up) {
    color: var(--rtk-up);
  }

  :global(.rtk-table td.down) {
    color: var(--rtk-down);
  }

  .session {
    display: grid;
    gap: 0;
    margin: 6px 0 0;
    border-top: 1px solid var(--rtk-border);
  }

  .session div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 14px;
    padding: 8px 0;
    border-bottom: 1px solid var(--rtk-border);
  }

  .session dt {
    color: var(--rtk-faint);
    font-family: var(--rtk-mono);
    font-size: 9px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .session dd {
    margin: 0;
    color: var(--rtk-muted);
    font-family: var(--rtk-mono);
    font-size: 10px;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .log {
    display: grid;
    gap: 0;
    margin: 8px 0 0;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--rtk-border);
  }

  .log li {
    display: grid;
    grid-template-columns: 68px minmax(0, 1fr) auto;
    align-items: baseline;
    gap: 10px;
    padding: 8px 0;
    border-bottom: 1px solid var(--rtk-border);
    font-family: var(--rtk-mono);
    font-size: 10px;
  }

  .log .empty {
    display: block;
    color: var(--rtk-faint);
    padding: 14px 0;
  }

  .topic {
    width: fit-content;
    padding: 2px 6px;
    border: 1px solid var(--rtk-border);
    border-radius: 3px;
    color: var(--rtk-muted);
    font-size: 9px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .topic[data-topic="kline"] {
    border-color: rgba(142, 203, 255, 0.4);
    color: #8ecbff;
  }

  .topic[data-topic="quote"] {
    border-color: rgba(155, 228, 155, 0.4);
    color: #9be49b;
  }

  .detail {
    overflow: hidden;
    color: var(--rtk-text);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .time {
    color: var(--rtk-faint);
    font-variant-numeric: tabular-nums;
  }

  .footer {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 2px 12px;
    color: var(--rtk-faint);
    font-family: var(--rtk-mono);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  @media (max-width: 980px) {
    .proof {
      grid-template-columns: 1fr;
      align-items: start;
    }

    .grid {
      grid-template-columns: 1fr;
      grid-template-areas:
        "chart"
        "quotes"
        "log";
    }

    .chart-card {
      min-height: 420px;
    }
  }

  @media (max-width: 560px) {
    .shell {
      padding: 10px;
    }

    .proof-stats {
      grid-template-columns: 1fr;
    }

    .proof h1 {
      font-size: clamp(34px, 12vw, 52px);
    }

    .flow {
      font-size: 9px;
    }

    .chart-foot {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .log li {
      grid-template-columns: 64px minmax(0, 1fr);
    }

    .log .time {
      display: none;
    }

    .footer {
      flex-direction: column;
    }
  }
</style>
