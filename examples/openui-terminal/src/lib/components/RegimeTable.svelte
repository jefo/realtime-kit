<script lang="ts">
  import { DataTable, type Column } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import {
    REGIME_LABELS,
    RegimeTableSchema,
    type RegimePoint,
  } from "../contracts";
  import { formatPercentValue, formatUsdCompact } from "../format";

  let { props }: ComponentRenderProps<typeof RegimeTableSchema> = $props();

  const signClass = (value: unknown): string | undefined => {
    if (typeof value !== "number") return undefined;
    if (value > 0) return "gen-pos";
    if (value < 0) return "gen-neg";
    return undefined;
  };

  const columns: Column<RegimePoint>[] = [
    {
      key: "asset",
      header: "Asset",
      value: (row) => row.asset,
    },
    {
      key: "priceChangePercent",
      header: "Price Δ",
      align: "right",
      value: (row) => row.priceChangePercent,
      format: (value) => formatPercentValue(value, 2),
      cellClass: signClass,
    },
    {
      key: "oiChangePercent",
      header: "OI Δ",
      align: "right",
      value: (row) => row.oiChangePercent,
      format: (value) => formatPercentValue(value, 2),
      cellClass: signClass,
    },
    {
      key: "oiUsd",
      header: "OI",
      align: "right",
      value: (row) => row.oiUsd,
      format: (value) => formatUsdCompact(value),
    },
    {
      key: "fundingAprPercent",
      header: "Funding APR",
      align: "right",
      value: (row) => row.fundingAprPercent,
      format: (value) =>
        typeof value === "number" ? formatPercentValue(value, 1) : "—",
      cellClass: (value) => {
        if (typeof value !== "number") return undefined;
        return value > 0 ? "gen-funding-pos" : value < 0 ? "gen-funding-neg" : undefined;
      },
    },
    {
      key: "volume24hUsd",
      header: "Volume 24h",
      align: "right",
      value: (row) => row.volume24hUsd,
      format: (value) => formatUsdCompact(value),
    },
    {
      key: "regime",
      header: "Regime",
      value: (row) => row.regime,
      format: (value) =>
        typeof value === "string" && value in REGIME_LABELS
          ? REGIME_LABELS[value as keyof typeof REGIME_LABELS]
          : String(value ?? "—"),
      cellClass: (value) =>
        typeof value === "string" ? `gen-regime-${value}` : undefined,
    },
  ];
</script>

<div class="gen-block">
  <DataTable
    rows={props.rows}
    {columns}
    rowKey={(row) => row.asset}
    caption={props.title}
    loading={props.rows.length === 0}
    stickyHeader
    maxHeight="340px"
  />
</div>
