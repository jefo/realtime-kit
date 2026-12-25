<script lang="ts">
  import { DataTable, type Column } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { FundingMatrixTableSchema, type FundingMatrixRow } from "../contracts";
  import { formatPercentValue } from "../format";

  let { props }: ComponentRenderProps<typeof FundingMatrixTableSchema> = $props();

  const signClass = (value: unknown): string | undefined => {
    if (typeof value !== "number") return undefined;
    if (value > 0) return "gen-pos";
    if (value < 0) return "gen-neg";
    return undefined;
  };

  const venueColumn = (
    key: "binance" | "okx" | "bybit",
    header: string,
  ): Column<FundingMatrixRow> => ({
    key,
    header,
    align: "right",
    value: (row) => row[key],
    format: (value) => (typeof value === "number" ? formatPercentValue(value, 4) : "—"),
    cellClass: signClass,
  });

  const columns: Column<FundingMatrixRow>[] = [
    {
      key: "asset",
      header: "Asset",
      value: (row) => row.asset,
    },
    venueColumn("binance", "Binance"),
    venueColumn("okx", "OKX"),
    venueColumn("bybit", "Bybit"),
    {
      key: "spreadPercent",
      header: "Spread",
      align: "right",
      value: (row) => row.spreadPercent,
      format: (value) => (typeof value === "number" ? `${value.toFixed(4)}%` : "—"),
      cellClass: () => "gen-spread",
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
    maxHeight="320px"
  />
</div>
