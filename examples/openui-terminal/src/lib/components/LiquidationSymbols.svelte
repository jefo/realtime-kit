<script lang="ts">
  import { DataTable, type Column } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { LiquidationSymbolsSchema, type LiquidationSymbol } from "../contracts";
  import { formatUsdCompact } from "../format";

  let { props }: ComponentRenderProps<typeof LiquidationSymbolsSchema> = $props();

  const longShare = (row: LiquidationSymbol): number | null =>
    row.totalUsd > 0 ? (row.longUsd / row.totalUsd) * 100 : null;

  const columns: Column<LiquidationSymbol>[] = [
    {
      key: "base",
      header: "Asset",
      value: (row) => row.base,
    },
    {
      key: "totalUsd",
      header: "Total",
      align: "right",
      value: (row) => row.totalUsd,
      format: (value) => formatUsdCompact(value),
    },
    {
      key: "longUsd",
      header: "Longs",
      align: "right",
      value: (row) => row.longUsd,
      format: (value) => formatUsdCompact(value),
      cellClass: () => "gen-long",
    },
    {
      key: "shortUsd",
      header: "Shorts",
      align: "right",
      value: (row) => row.shortUsd,
      format: (value) => formatUsdCompact(value),
      cellClass: () => "gen-short",
    },
    {
      key: "longShare",
      header: "Long share",
      align: "right",
      value: longShare,
      format: (value) => (typeof value === "number" ? `${value.toFixed(1)}%` : "—"),
    },
    {
      key: "count",
      header: "Events",
      align: "right",
      value: (row) => row.count,
      format: (value) => (typeof value === "number" ? value.toLocaleString("en-US") : "—"),
    },
  ];
</script>

<div class="gen-block">
  <DataTable
    rows={props.rows}
    {columns}
    rowKey={(row) => row.base}
    caption={props.title}
    loading={props.rows.length === 0}
    stickyHeader
    maxHeight="320px"
  />
</div>
