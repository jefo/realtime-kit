import { beforeEach, describe, expect, test, vi } from "vitest";
import { render } from "@testing-library/svelte";
import { tick } from "svelte";
import PriceChart from "../src/lib/PriceChart.svelte";
import type { ChartBar } from "../src/lib/chart-types";

const mocks = vi.hoisted(() => {
  const makeSeries = () => {
    const priceScale = { applyOptions: vi.fn() };
    return {
      setData: vi.fn(),
      update: vi.fn(),
      priceScale: vi.fn(() => priceScale),
    };
  };

  const candlestick = makeSeries();
  const line = makeSeries();
  const area = makeSeries();
  const volume = makeSeries();
  const timeScale = { applyOptions: vi.fn(), fitContent: vi.fn() };
  const chart = {
    addCandlestickSeries: vi.fn(() => candlestick),
    addLineSeries: vi.fn(() => line),
    addAreaSeries: vi.fn(() => area),
    addHistogramSeries: vi.fn(() => volume),
    removeSeries: vi.fn(),
    timeScale: vi.fn(() => timeScale),
    remove: vi.fn(),
  };

  return {
    chart,
    timeScale,
    candlestick,
    line,
    area,
    volume,
    createChart: vi.fn(() => chart),
  };
});

vi.mock("lightweight-charts", () => ({
  CrosshairMode: { Normal: 0 },
  createChart: mocks.createChart,
}));

const bars: ChartBar[] = [
  { time: 100, open: 10, high: 12, low: 9, close: 11, volume: 5 },
  { time: 160, open: 11, high: 13, low: 10, close: 12, volume: 8 },
];

describe("PriceChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("renders an accessible container and draws candlesticks with volume", async () => {
    const { container } = render(PriceChart, {
      props: { bars, label: "BTC / USDT 1h" },
    });
    await tick();

    expect(container.querySelector("[role='img']")?.getAttribute("aria-label")).toBe(
      "BTC / USDT 1h",
    );
    expect(mocks.createChart).toHaveBeenCalledOnce();
    expect(mocks.chart.addCandlestickSeries).toHaveBeenCalledOnce();
    expect(mocks.candlestick.setData).toHaveBeenCalledWith([
      { time: 100, open: 10, high: 12, low: 9, close: 11 },
      { time: 160, open: 11, high: 13, low: 10, close: 12 },
    ]);
    expect(mocks.volume.setData).toHaveBeenCalledWith([
      { time: 100, value: 5, color: "rgba(63, 185, 80, 0.32)" },
      { time: 160, value: 8, color: "rgba(63, 185, 80, 0.32)" },
    ]);
    expect(mocks.timeScale.fitContent).toHaveBeenCalled();
  });

  test("switches the series when the style changes", async () => {
    const { rerender } = render(PriceChart, { props: { bars, style: "candles" } });
    await tick();

    await rerender({ bars, style: "line" });
    await tick();

    expect(mocks.chart.removeSeries).toHaveBeenCalledWith(mocks.candlestick);
    expect(mocks.chart.addLineSeries).toHaveBeenCalledOnce();
    expect(mocks.line.setData).toHaveBeenCalledWith([
      { time: 100, value: 11 },
      { time: 160, value: 12 },
    ]);

    await rerender({ bars, style: "area" });
    await tick();

    expect(mocks.chart.removeSeries).toHaveBeenCalledWith(mocks.line);
    expect(mocks.chart.addAreaSeries).toHaveBeenCalledOnce();
    expect(mocks.area.setData).toHaveBeenCalledWith([
      { time: 100, value: 11 },
      { time: 160, value: 12 },
    ]);
  });

  test("redraws data when a new bars array arrives and removes the chart on destroy", async () => {
    const { rerender, unmount } = render(PriceChart, { props: { bars } });
    await tick();

    const next: ChartBar[] = [
      ...bars,
      { time: 220, open: 12, high: 14, low: 11, close: 13, volume: 9 },
    ];
    await rerender({ bars: next });
    await tick();

    expect(mocks.candlestick.setData).toHaveBeenLastCalledWith([
      { time: 100, open: 10, high: 12, low: 9, close: 11 },
      { time: 160, open: 11, high: 13, low: 10, close: 12 },
      { time: 220, open: 12, high: 14, low: 11, close: 13 },
    ]);

    unmount();
    expect(mocks.chart.remove).toHaveBeenCalledOnce();
  });
});
