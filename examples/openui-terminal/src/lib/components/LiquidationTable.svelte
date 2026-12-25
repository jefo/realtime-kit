<script lang="ts">
  import { DataTable, type Column } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { LiquidationTableSchema, type LiquidationEvent } from "../contracts";
  import {
    formatAdaptivePrice,
    formatClock,
    formatUsdCompact,
  } from "../format";

  let { props }: ComponentRenderProps<typeof LiquidationTableSchema> = $props();

  const columns: Column<LiquidationEvent>[] = [
    {
      key: "time",
      header: "Time (UTC)",
      value: (row) => row.time,
      format: (value) => formatClock(value),
    },
    {
      key: "exchange",
      header: "Venue",
      value: (row) => row.exchange,
    },
    {
      key: "symbol",
      header: "Symbol",
      value: (row) => row.symbol,
    },
    {
      key: "side",
      header: "Side",
      value: (row) => row.side,
      format: (value) => (value === "long" ? "Long" : value === "short" ? "Short" : "—"),
      cellClass: (value) => (value === "long" ? "gen-long" : value === "short" ? "gen-short" : undefined),
    },
    {
      key: "price",
      header: "Price",
      align: "right",
      value: (row) => row.price,
      format: (value) => formatAdaptivePrice(value),
    },
    {
      key: "sizeUsd",
      header: "Notional",
      align: "right",
      value: (row) => row.sizeUsd,
      format: (value) => formatUsdCompact(value),
    },
  ];
</script>

<div class="gen-block">
  <DataTable
    rows={props.rows}
    {columns}
    rowKey={(row, index) => `${row.time}-${row.exchange}-${row.symbol}-${index}`}
    caption={props.title}
    loading={props.rows.length === 0}
    stickyHeader
    maxHeight="320px"
  />
</div>
