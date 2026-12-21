export type ChartStyle = "candles" | "line" | "area";

export interface ChartBar {
  /** Unix timestamp in seconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}
