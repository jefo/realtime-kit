<script lang="ts">
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { LiquidationChartSchema } from "../contracts";
  import { formatHour, formatUsdCompact } from "../format";

  let { props }: ComponentRenderProps<typeof LiquidationChartSchema> = $props();

  const total = (point: { longUsd: number; shortUsd: number; totalUsd?: number }): number =>
    typeof point.totalUsd === "number" && Number.isFinite(point.totalUsd)
      ? point.totalUsd
      : point.longUsd + point.shortUsd;

  const points = $derived(props.series ?? []);
  const peak = $derived(
    points.reduce((max, point) => Math.max(max, total(point)), 0) || 1,
  );
  const first = $derived(points[0]);
  const last = $derived(points[points.length - 1]);

  const share = (value: number): number => {
    const scaled = (value / peak) * 100;
    if (!Number.isFinite(scaled) || scaled <= 0) return 0;
    return Math.min(100, scaled);
  };
</script>

<div class="gen-chart">
  {#if props.title}
    <h4>{props.title}</h4>
  {/if}
  {#if points.length === 0}
    <p class="gen-empty">Loading…</p>
  {:else}
    <div class="gen-plot" role="img" aria-label={props.title ?? "Hourly liquidations"}>
      {#each points as point (point.time)}
        <div
          class="gen-col"
          title={`${formatHour(point.time)} UTC — long ${formatUsdCompact(point.longUsd)}, short ${formatUsdCompact(point.shortUsd)}, total ${formatUsdCompact(total(point))}`}
        >
          <div class="gen-bar-long" style="height: {share(point.longUsd)}%"></div>
          <div class="gen-bar-short" style="height: {share(point.shortUsd)}%"></div>
        </div>
      {/each}
    </div>
    <div class="gen-axis">
      <span>{formatHour(first.time)} UTC</span>
      <span class="gen-peak">peak {formatUsdCompact(peak)}/h</span>
      <span>{formatHour(last.time)} UTC</span>
    </div>
    <div class="gen-legend">
      <span><i class="gen-swatch-long"></i>Long liquidations</span>
      <span><i class="gen-swatch-short"></i>Short liquidations</span>
    </div>
  {/if}
</div>

<style>
  .gen-chart {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: var(--rtk-radius, 10px);
    background: var(--rtk-panel, #11161c);
  }

  h4 {
    margin: 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .gen-empty {
    margin: 0;
    padding: 28px 0;
    color: var(--rtk-faint, #7f8a99);
    font-size: 12px;
    text-align: center;
  }

  .gen-plot {
    display: flex;
    gap: 3px;
    align-items: flex-end;
    height: 132px;
    padding-top: 4px;
    border-bottom: 1px solid var(--rtk-border, #232b35);
  }

  .gen-col {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    justify-content: flex-end;
    min-width: 0;
    height: 100%;
  }

  .gen-bar-long {
    min-height: 1px;
    border-radius: 2px 2px 0 0;
    background: var(--rtk-down, #f85149);
    opacity: 0.86;
  }

  .gen-bar-short {
    border-radius: 0 0 0 0;
    background: var(--rtk-up, #3fb950);
    opacity: 0.86;
  }

  .gen-col:hover .gen-bar-long,
  .gen-col:hover .gen-bar-short {
    opacity: 1;
  }

  .gen-axis {
    display: flex;
    justify-content: space-between;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .gen-peak {
    color: var(--rtk-muted, #8b95a3);
  }

  .gen-legend {
    display: flex;
    gap: 14px;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11px;
  }

  .gen-legend span {
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }

  .gen-swatch-long,
  .gen-swatch-short {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 2px;
  }

  .gen-swatch-long {
    background: var(--rtk-down, #f85149);
  }

  .gen-swatch-short {
    background: var(--rtk-up, #3fb950);
  }
</style>
