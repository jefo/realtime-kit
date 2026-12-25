<script lang="ts">
  import { Metric as RtkMetric } from "@rtkit/terminal-kit";
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { MetricSchema } from "../contracts";
  import { formatMetricValue } from "../format";

  let { props }: ComponentRenderProps<typeof MetricSchema> = $props();
  const display = $derived(formatMetricValue(props.value, props.format));
</script>

<RtkMetric label={props.label} value={display} hint={props.hint} />
