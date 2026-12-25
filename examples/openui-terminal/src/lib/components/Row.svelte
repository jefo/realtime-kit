<script lang="ts">
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { RowSchema } from "../contracts";

  let { props, renderNode }: ComponentRenderProps<typeof RowSchema> = $props();
</script>

<div class="gen-row">{@render renderNode(props.children)}</div>

<style>
  .gen-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
    align-items: stretch;
    min-width: 0;
  }
</style>
