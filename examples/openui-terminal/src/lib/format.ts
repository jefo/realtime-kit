import { formatCompact, formatPrice } from "@rtkit/terminal-kit";

export type MetricFormat = "usd_compact" | "usd" | "percent" | "number" | "text";

function fixed(value: number, digits: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Render a Metric value according to the format chosen by the model. */
export function formatMetricValue(
  value: unknown,
  format: MetricFormat | undefined,
): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
        ? Number(value)
        : Number.NaN;

  if (format === "text" || format === undefined) {
    if (typeof value === "string") return value;
    return Number.isFinite(numeric) ? fixed(numeric, 2) : String(value);
  }

  if (!Number.isFinite(numeric)) return String(value);

  switch (format) {
    case "usd_compact":
      return `${numeric < 0 ? "-" : ""}$${formatCompact(Math.abs(numeric))}`;
    case "usd":
      return `${numeric < 0 ? "-" : ""}$${formatPrice(Math.abs(numeric))}`;
    case "percent": {
      const digits = Math.abs(numeric) > 0 && Math.abs(numeric) < 0.1 ? 3 : 2;
      const sign = numeric > 0 ? "+" : numeric < 0 ? "-" : "";
      return `${sign}${Math.abs(numeric).toFixed(digits)}%`;
    }
    case "number":
      return fixed(numeric, Number.isInteger(numeric) ? 0 : 2);
    default:
      return String(value);
  }
}

export function formatUsdCompact(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value < 0 ? "-" : ""}$${formatCompact(Math.abs(value))}`;
}

export function formatPercentValue(value: unknown, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

export function formatAdaptivePrice(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const decimals = abs >= 1_000 ? 2 : abs >= 1 ? 4 : 6;
  return formatPrice(value, decimals);
}

export function formatCountdown(target: unknown, now = Date.now()): string {
  if (typeof target !== "number" || !Number.isFinite(target) || target <= 0) return "—";
  const diff = target - now;
  if (diff <= 0) return "now";
  const hours = Math.floor(diff / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatHour(time: unknown): string {
  if (typeof time !== "number" || !Number.isFinite(time)) return "—";
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return "—";
  return `${String(date.getUTCHours()).padStart(2, "0")}:00`;
}

export function formatClock(time: unknown): string {
  if (typeof time !== "number" || !Number.isFinite(time)) return "—";
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return "—";
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}:${String(date.getUTCSeconds()).padStart(2, "0")}`;
}

export function formatWholeNumber(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}
