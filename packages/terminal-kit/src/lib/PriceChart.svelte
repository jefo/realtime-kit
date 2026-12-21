<script lang="ts">
  import {
    createChart,
    CrosshairMode,
    type IChartApi,
    type ISeriesApi,
    type UTCTimestamp,
  } from "lightweight-charts";
  import type { ChartBar, ChartStyle } from "./chart-types";

  type PriceSeries = ISeriesApi<"Candlestick"> | ISeriesApi<"Line"> | ISeriesApi<"Area">;

  interface Props {
    bars: readonly ChartBar[];
    style?: ChartStyle;
    showVolume?: boolean;
    label?: string;
    class?: string;
  }

  let {
    bars,
    style = "candles",
    showVolume = true,
    label = "Price chart",
    class: className = "",
  }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let ready = $state(false);

  let chart: IChartApi | null = null;
  let priceSeries: PriceSeries | null = null;
  let volumeSeries: ISeriesApi<"Histogram"> | null = null;
  let activeStyle: ChartStyle | null = null;
  let lastTime = 0;

  function cssVar(name: string, fallback: string): string {
    if (!container) return fallback;
    const value = getComputedStyle(container).getPropertyValue(name).trim();
    return value || fallback;
  }

  function toCandle(bar: ChartBar) {
    return {
      time: bar.time as UTCTimestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    };
  }

  function toLine(bar: ChartBar) {
    return {
      time: bar.time as UTCTimestamp,
      value: bar.close,
    };
  }

  function toVolume(bar: ChartBar) {
    return {
      time: bar.time as UTCTimestamp,
      value: bar.volume ?? 0,
      color:
        bar.close >= bar.open
          ? "rgba(63, 185, 80, 0.32)"
          : "rgba(248, 81, 73, 0.32)",
    };
  }

  function setPriceData(
    series: PriceSeries,
    chartStyle: ChartStyle,
    data: readonly ChartBar[],
  ): void {
    if (chartStyle === "candles") {
      (series as ISeriesApi<"Candlestick">).setData(data.map(toCandle));
    } else if (chartStyle === "line") {
      (series as ISeriesApi<"Line">).setData(data.map(toLine));
    } else {
      (series as ISeriesApi<"Area">).setData(data.map(toLine));
    }
  }

  function updatePriceData(
    series: PriceSeries,
    chartStyle: ChartStyle,
    bar: ChartBar,
  ): void {
    if (chartStyle === "candles") {
      (series as ISeriesApi<"Candlestick">).update(toCandle(bar));
    } else if (chartStyle === "line") {
      (series as ISeriesApi<"Line">).update(toLine(bar));
    } else {
      (series as ISeriesApi<"Area">).update(toLine(bar));
    }
  }

  function createPriceSeries(nextStyle: ChartStyle): void {
    if (!chart) return;
    if (priceSeries) {
      chart.removeSeries(priceSeries);
      priceSeries = null;
    }

    const up = cssVar("--rtk-up", "#3fb950");
    const down = cssVar("--rtk-down", "#f85149");
    const accent = cssVar("--rtk-accent", "#d4af37");

    if (nextStyle === "candles") {
      priceSeries = chart.addCandlestickSeries({
        upColor: up,
        downColor: down,
        borderVisible: false,
        wickUpColor: up,
        wickDownColor: down,
      });
    } else if (nextStyle === "line") {
      priceSeries = chart.addLineSeries({
        color: accent,
        lineWidth: 2,
        priceLineVisible: false,
      });
    } else {
      priceSeries = chart.addAreaSeries({
        lineColor: accent,
        topColor: "rgba(212, 175, 55, 0.26)",
        bottomColor: "rgba(212, 175, 55, 0.02)",
        lineWidth: 2,
        priceLineVisible: false,
      });
    }
    activeStyle = nextStyle;
  }

  function syncData(data: readonly ChartBar[]): void {
    if (!priceSeries || !volumeSeries) return;
    setPriceData(priceSeries, activeStyle ?? "candles", data);
    volumeSeries.setData(showVolume ? data.map(toVolume) : []);
    lastTime = data.at(-1)?.time ?? 0;
    chart?.timeScale().fitContent();
  }

  $effect(() => {
    if (!container) return;

    const muted = cssVar("--rtk-muted", "#8b95a3");
    const border = cssVar("--rtk-border", "#232b35");

    chart = createChart(container, {
      layout: {
        background: { color: "transparent" },
        textColor: muted,
      },
      grid: {
        vertLines: { color: border },
        horzLines: { color: border },
      },
      rightPriceScale: { borderColor: border },
      timeScale: {
        borderColor: border,
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    });

    volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    chart.timeScale().applyOptions({ rightOffset: 4, barSpacing: 7 });

    ready = true;

    return () => {
      ready = false;
      chart?.remove();
      chart = null;
      priceSeries = null;
      volumeSeries = null;
      activeStyle = null;
      lastTime = 0;
    };
  });

  $effect(() => {
    if (!ready) return;

    const nextStyle = style;
    const data = bars;
    const volumeOn = showVolume;

    if (!priceSeries || activeStyle !== nextStyle) {
      createPriceSeries(nextStyle);
    }
    void volumeOn;
    syncData(data);
  });

  /** Apply a live bar update without replacing the whole series. */
  export function update(bar: ChartBar): void {
    if (!priceSeries || !volumeSeries) return;
    if (bar.time < lastTime) return;

    updatePriceData(priceSeries, activeStyle ?? "candles", bar);
    if (showVolume) volumeSeries.update(toVolume(bar));
    lastTime = bar.time;
  }

  export function fitContent(): void {
    chart?.timeScale().fitContent();
  }
</script>

<div
  bind:this={container}
  class="rtk-price-chart {className}"
  role="img"
  aria-label={label}
></div>

<style>
  .rtk-price-chart {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 200px;
    overflow: hidden;
  }
</style>
