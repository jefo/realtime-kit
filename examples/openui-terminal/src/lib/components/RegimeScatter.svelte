<script lang="ts">
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import {
    REGIME_LABELS,
    RegimeScatterSchema,
    type RegimeName,
    type RegimePoint,
  } from "../contracts";
  import { formatPercentValue, formatUsdCompact } from "../format";

  let { props }: ComponentRenderProps<typeof RegimeScatterSchema> = $props();

  const SPAN = 45; // percent of the plot used on each side of zero
  const ASPECT_Y = 9 / 16; // plot height in width-percent units (16:9)
  const QUADRANT_ORDER: RegimeName[] = [
    "new_longs",
    "short_squeeze",
    "new_shorts",
    "long_flush",
  ];
  const PLACEMENTS = ["right", "left", "above", "below"] as const;
  type Placement = (typeof PLACEMENTS)[number];
  interface LabelLayout {
    asset: string;
    left: number;
    top: number;
    placement: Placement;
  }

  function niceBound(raw: number): number {
    const target = Math.max(raw * 1.12, 0.05);
    const magnitude = 10 ** Math.floor(Math.log10(target));
    for (const step of [1, 2, 2.5, 5, 10]) {
      if (step * magnitude >= target) return step * magnitude;
    }
    return 10 * magnitude;
  }

  /** Signed square-root scale: heavy-tailed % moves stay on screen, small moves remain readable. */
  function scaledRatio(value: number, bound: number): number {
    if (!Number.isFinite(value) || bound <= 0) return 0;
    const clamped = Math.max(-bound, Math.min(bound, value));
    return Math.sign(clamped) * Math.sqrt(Math.abs(clamped) / bound);
  }

  function fundingColor(funding: number | null): string {
    if (funding === null || !Number.isFinite(funding)) return "rgb(110, 120, 134)";
    const t = Math.max(-1, Math.min(1, funding / 50));
    const negative: [number, number, number] = [74, 143, 224];
    const neutral: [number, number, number] = [110, 120, 134];
    const positive: [number, number, number] = [224, 164, 58];
    const from = t < 0 ? negative : neutral;
    const to = t < 0 ? neutral : positive;
    const k = Math.abs(t);
    const [r, g, b] = from.map((channel, i) => Math.round(channel + (to[i] - channel) * k));
    return `rgb(${r}, ${g}, ${b})`;
  }

  function tickLabel(value: number, decimals: number): string {
    if (value === 0) return "0%";
    const sign = value > 0 ? "+" : "";
    return `${sign}${value.toFixed(decimals)}%`;
  }

  function tooltip(point: RegimePoint): string {
    const funding =
      point.fundingAprPercent === null
        ? "n/a"
        : formatPercentValue(point.fundingAprPercent, 1);
    return [
      `${point.asset} · ${REGIME_LABELS[point.regime]}`,
      `Price ${formatPercentValue(point.priceChangePercent, 2)} · OI ${formatPercentValue(point.oiChangePercent, 2)}`,
      `Open interest ${formatUsdCompact(point.oiUsd)} · Funding APR ${funding}`,
      `24h volume ${formatUsdCompact(point.volume24hUsd)} · ${point.venueCount} venue${point.venueCount === 1 ? "" : "s"}`,
    ].join("\n");
  }

  const points = $derived(props.points ?? []);
  const highlight = $derived(props.highlight);
  const maxAbsX = $derived(
    niceBound(points.reduce((max, p) => Math.max(max, Math.abs(p.priceChangePercent || 0)), 0)),
  );
  const maxAbsY = $derived(
    niceBound(points.reduce((max, p) => Math.max(max, Math.abs(p.oiChangePercent || 0)), 0)),
  );
  const maxVolume = $derived(
    points.reduce((max, p) => Math.max(max, p.volume24hUsd || 0), 0) || 1,
  );
  const tickFractions = [-1, -0.5, 0, 0.5, 1];
  // Position is linear in sqrt(%), so the midpoint tick is a quarter of the bound.
  const xTicks = $derived(
    tickFractions.map((f) => ({ f, value: f * Math.abs(f) * maxAbsX, pos: 50 + f * SPAN })),
  );
  const yTicks = $derived(
    tickFractions.map((f) => ({ f, value: f * Math.abs(f) * maxAbsY, pos: 50 - f * SPAN })),
  );
  const xDecimals = $derived(maxAbsX / 4 < 0.1 ? 3 : maxAbsX / 4 < 1 ? 2 : 1);
  const yDecimals = $derived(maxAbsY / 4 < 0.1 ? 3 : maxAbsY / 4 < 1 ? 2 : 1);

  function xPos(point: RegimePoint): number {
    return 50 + scaledRatio(point.priceChangePercent, maxAbsX) * SPAN;
  }
  function yPos(point: RegimePoint): number {
    return 50 - scaledRatio(point.oiChangePercent, maxAbsY) * SPAN;
  }
  function bubbleSize(volume: number): number {
    return 1.3 + 4.5 * Math.sqrt(Math.max(0, volume) / maxVolume);
  }

  const labelLayouts = $derived.by((): LabelLayout[] => {
    const pool = highlight ? points.filter((p) => p.regime === highlight) : points;
    const candidates = [...pool]
      .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
      .slice(0, 6);
    const boxes: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    const layouts: LabelLayout[] = [];

    for (const point of candidates) {
      const x = xPos(point);
      const y = yPos(point);
      const radius = bubbleSize(point.volume24hUsd) / 2;
      const width = Math.max(3, point.asset.length * 0.85 + 0.6);
      const height = 1.6;
      const yw = y * ASPECT_Y;
      const padded = 0.35;

      const placements: Record<Placement, { left: number; top: number; box: { x0: number; x1: number; y0: number; y1: number } }> = {
        right: {
          left: x + radius + 0.4,
          top: y,
          box: { x0: x + radius + 0.4, x1: x + radius + 0.4 + width, y0: yw - height / 2, y1: yw + height / 2 },
        },
        left: {
          left: x - radius - 0.4,
          top: y,
          box: { x0: x - radius - 0.4 - width, x1: x - radius - 0.4, y0: yw - height / 2, y1: yw + height / 2 },
        },
        above: {
          left: x,
          top: y - (radius + 0.4) / ASPECT_Y,
          box: { x0: x - width / 2, x1: x + width / 2, y0: yw - radius - 0.4 - height, y1: yw - radius - 0.4 },
        },
        below: {
          left: x,
          top: y + (radius + 0.4) / ASPECT_Y,
          box: { x0: x - width / 2, x1: x + width / 2, y0: yw + radius + 0.4, y1: yw + radius + 0.4 + height },
        },
      };

      const fits = (box: { x0: number; x1: number; y0: number; y1: number }): boolean => {
        if (box.x0 < 2 || box.x1 > 98 || box.y0 < 1.5 || box.y1 > 55) return false;
        return !boxes.some(
          (other) =>
            box.x0 < other.x1 + padded &&
            box.x1 > other.x0 - padded &&
            box.y0 < other.y1 + padded &&
            box.y1 > other.y0 - padded,
        );
      };

      let choice: Placement = PLACEMENTS.find((placement) => fits(placements[placement].box)) ?? "right";
      if (!fits(placements[choice].box) && choice === "right") {
        // Right is the default; if nothing fits, still pick the least cluttered option.
        choice = PLACEMENTS.reduce((best, placement) =>
          overlap(placements[placement].box, boxes) < overlap(placements[best].box, boxes) ? placement : best,
        );
      }
      boxes.push(placements[choice].box);
      layouts.push({
        asset: point.asset,
        left: placements[choice].left,
        top: placements[choice].top,
        placement: choice,
      });
    }
    return layouts;
  });

  function overlap(box: { x0: number; x1: number; y0: number; y1: number }, boxes: Array<{ x0: number; x1: number; y0: number; y1: number }>): number {
    return boxes.reduce((area, other) => {
      const w = Math.max(0, Math.min(box.x1, other.x1) - Math.max(box.x0, other.x0));
      const h = Math.max(0, Math.min(box.y1, other.y1) - Math.max(box.y0, other.y0));
      return area + w * h;
    }, 0);
  }
</script>

<div class="gen-regime">
  {#if props.title}
    <h4>{props.title}</h4>
  {/if}

  {#if points.length === 0}
    <p class="gen-empty">Loading…</p>
  {:else}
    <div class="gen-plot-shell">
      <span class="gen-axis-title gen-axis-y">↑ open-interest change, % (√)</span>
      <div
        class="gen-plot"
        role="img"
        aria-label={props.title ?? "Open interest versus price regime map"}
      >
        {#each QUADRANT_ORDER as name}
          <div
            class:hot={highlight === name}
            class="gen-quad {name === 'new_longs' || name === 'short_squeeze'
              ? 'quad-right'
              : 'quad-left'} {name === 'new_longs' || name === 'new_shorts'
              ? 'quad-top'
              : 'quad-bottom'}"
          ></div>
        {/each}

        {#each xTicks as tick}
          <div class="gen-grid-v" class:zero={tick.f === 0} style="left: {tick.pos}%"></div>
        {/each}
        {#each yTicks as tick}
          <div class="gen-grid-h" class:zero={tick.f === 0} style="top: {tick.pos}%"></div>
        {/each}

        <span class="gen-quad-label qr" class:active={highlight === "new_longs"}>New longs</span>
        <span class="gen-quad-label qr-bottom" class:active={highlight === "short_squeeze"}>Short squeeze</span>
        <span class="gen-quad-label ql" class:active={highlight === "new_shorts"}>New shorts</span>
        <span class="gen-quad-label ql-bottom" class:active={highlight === "long_flush"}>Long flush</span>

        {#each points as point (point.asset)}
          <div
            class="gen-bubble"
            class:dim={highlight !== undefined && point.regime !== highlight}
            style="left: {xPos(point)}%; top: {yPos(point)}%; width: {bubbleSize(point.volume24hUsd)}%; background: {fundingColor(point.fundingAprPercent)};"
            title={tooltip(point)}
            aria-label={tooltip(point)}
            data-asset={point.asset}
            data-regime={point.regime}
          ></div>
        {/each}

        {#each labelLayouts as label (label.asset)}
          <span
            class="gen-bubble-label {label.placement}"
            style="left: {label.left}%; top: {label.top}%;"
          >{label.asset}</span>
        {/each}
      </div>

      {#each xTicks as tick}
        <span class="gen-tick gen-tick-x" style="left: {tick.pos}%">{tickLabel(tick.value, xDecimals)}</span>
      {/each}
      {#each yTicks as tick}
        <span class="gen-tick gen-tick-y" style="top: {tick.pos}%">{tickLabel(tick.value, yDecimals)}</span>
      {/each}
      <span class="gen-axis-title gen-axis-x">price change, % (√ scale) →</span>
    </div>

    <div class="gen-legend">
      <span class="gen-legend-colour">
        <em>funding APR</em>
        <i class="gen-gradient"></i>
        <span>−50%</span><span>0</span><span>+50%</span>
      </span>
      <span class="gen-legend-note">sqrt axes · bubble = 24h volume · {points.length} assets</span>
    </div>
  {/if}
</div>

<style>
  .gen-regime {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    padding: 12px 14px 12px;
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
    padding: 56px 0;
    color: var(--rtk-faint, #7f8a99);
    font-size: 12px;
    text-align: center;
  }

  .gen-plot-shell {
    position: relative;
    margin: 22px 0 40px 64px;
  }

  .gen-plot {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    min-height: 240px;
  }

  .gen-quad {
    position: absolute;
    width: 45%;
    height: 45%;
    pointer-events: none;
  }

  .gen-quad.quad-right {
    left: 50%;
  }

  .gen-quad.quad-left {
    left: 5%;
  }

  .gen-quad.quad-top {
    top: 5%;
  }

  .gen-quad.quad-bottom {
    top: 50%;
  }

  .gen-quad.hot {
    background: rgba(212, 175, 55, 0.075);
  }

  .gen-grid-v {
    position: absolute;
    top: 5%;
    width: 1px;
    height: 90%;
    background: rgba(255, 255, 255, 0.045);
    pointer-events: none;
  }

  .gen-grid-v.zero {
    background: var(--rtk-border-strong, #313c4a);
  }

  .gen-grid-h {
    position: absolute;
    left: 5%;
    width: 90%;
    height: 1px;
    background: rgba(255, 255, 255, 0.045);
    pointer-events: none;
  }

  .gen-grid-h.zero {
    background: var(--rtk-border-strong, #313c4a);
  }

  .gen-quad-label {
    position: absolute;
    z-index: 1;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 9.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    opacity: 0.8;
    pointer-events: none;
    white-space: nowrap;
  }

  .gen-quad-label.active {
    color: var(--rtk-accent, #d4af37);
    opacity: 1;
  }

  .gen-quad-label.qr {
    top: 1.5%;
    right: 2%;
  }

  .gen-quad-label.qr-bottom {
    top: 54%;
    right: 2%;
  }

  .gen-quad-label.ql {
    top: 1.5%;
    left: 2%;
  }

  .gen-quad-label.ql-bottom {
    top: 54%;
    left: 2%;
  }

  .gen-bubble {
    position: absolute;
    z-index: 2;
    aspect-ratio: 1;
    min-width: 6px;
    min-height: 6px;
    border: 1px solid rgba(11, 14, 17, 0.75);
    border-radius: 50%;
    transform: translate(-50%, -50%);
    transition:
      opacity 0.15s ease,
      filter 0.15s ease;
  }

  .gen-bubble.dim {
    opacity: 0.2;
  }

  .gen-bubble:hover {
    z-index: 5;
    opacity: 1;
    filter: brightness(1.25);
  }

  .gen-bubble-label {
    position: absolute;
    z-index: 3;
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    text-shadow:
      0 1px 3px rgba(0, 0, 0, 0.95),
      0 0 8px rgba(11, 14, 17, 0.95);
    pointer-events: none;
    white-space: nowrap;
  }

  .gen-bubble-label.right {
    transform: translateY(-50%);
  }

  .gen-bubble-label.left {
    transform: translate(-100%, -50%);
  }

  .gen-bubble-label.above {
    transform: translate(-50%, -100%);
  }

  .gen-bubble-label.below {
    transform: translate(-50%, 0);
  }

  .gen-tick {
    position: absolute;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
    white-space: nowrap;
  }

  .gen-tick-x {
    bottom: -18px;
    transform: translateX(-50%);
  }

  .gen-tick-y {
    right: 100%;
    padding-right: 8px;
    transform: translateY(-50%);
  }

  .gen-axis-title {
    position: absolute;
    color: var(--rtk-muted, #8b95a3);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }

  .gen-axis-x {
    bottom: -36px;
    left: 50%;
    transform: translateX(-50%);
  }

  .gen-axis-y {
    top: 50%;
    left: -86px;
    transform: translateY(-50%) rotate(-90deg);
    transform-origin: center;
  }

  .gen-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    align-items: center;
    justify-content: space-between;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11px;
  }

  .gen-legend-colour {
    display: inline-flex;
    gap: 7px;
    align-items: center;
  }

  .gen-legend-colour em {
    font-style: normal;
  }

  .gen-gradient {
    display: inline-block;
    width: 96px;
    height: 6px;
    border-radius: 999px;
    background: linear-gradient(90deg, rgb(74, 143, 224), rgb(110, 120, 134), rgb(224, 164, 58));
  }

  .gen-legend-note {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  @media (max-width: 680px) {
    .gen-bubble-label {
      display: none;
    }

    .gen-quad-label {
      font-size: 8px;
      letter-spacing: 0.04em;
      opacity: 0.65;
    }

    .gen-plot-shell {
      margin-left: 54px;
    }

    .gen-axis-y {
      left: -74px;
      font-size: 9px;
    }

    .gen-legend {
      font-size: 10px;
    }
  }
</style>
