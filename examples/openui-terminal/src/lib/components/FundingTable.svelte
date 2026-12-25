<script lang="ts">
  import { DataTable, type Column } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { FundingTableSchema, type FundingRow } from "../contracts";
  import {
    formatAdaptivePrice,
    formatCountdown,
    formatPercentValue,
    formatUsdCompact,
  } from "../format";

  let { props }: ComponentRenderProps<typeof FundingTableSchema> = $props();

  const signClass = (value: unknown): string | undefined => {
    if (typeof value !== "number") return undefined;
    if (value > 0) return "gen-pos";
    if (value < 0) return "gen-neg";
    return undefined;
  };

  const columns: Column<FundingRow>[] = [
    {
      key: "symbol",
      header: "Symbol",
      value: (row) => row.symbol,
    },
    {
      key: "priceUsd",
      header: "Price",
      align: "right",
      value: (row) => row.priceUsd,
      format: (value) => formatAdaptivePrice(value),
    },
    {
      key: "change24hPercent",
      header: "24h",
      align: "right",
      value: (row) => row.change24hPercent,
      format: (value) => formatPercentValue(value, 2),
      cellClass: signClass,
    },
    {
      key: "fundingPercent",
      header: "Funding 8h",
      align: "right",
      value: (row) => row.fundingPercent,
      format: (value) => formatPercentValue(value, 4),
      cellClass: signClass,
    },
    {
      key: "annualizedPercent",
      header: "Annualized",
      align: "right",
      value: (row) => row.annualizedPercent,
      format: (value) => formatPercentValue(value, 1),
      cellClass: signClass,
    },
    {
      key: "nextFundingAt",
      header: "Next in",
      align: "right",
      value: (row) => row.nextFundingAt,
      format: (value) => formatCountdown(value),
    },
    {
      key: "volume24hUsd",
      header: "Volume 24h",
      align: "right",
      value: (row) => row.volume24hUsd,
      format: (value) => formatUsdCompact(value),
    },
  ];
</script>

<div class="gen-block">
  <DataTable
    rows={props.rows}
    {columns}
    rowKey={(row) => row.symbol}
    caption={props.title}
    loading={props.rows.length === 0}
    stickyHeader
    maxHeight="320px"
  />
</div>
