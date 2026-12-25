<script lang="ts">
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { NoteSchema } from "../contracts";

  let { props }: ComponentRenderProps<typeof NoteSchema> = $props();
</script>

<p class="gen-note">{props.text}</p>

<style>
  .gen-note {
    margin: 0;
    padding: 9px 12px;
    border-left: 2px solid var(--rtk-accent, #d4af37);
    border-radius: 0 8px 8px 0;
    background: rgba(212, 175, 55, 0.07);
    color: var(--rtk-text, #e6e9ee);
    font-size: 12.5px;
    line-height: 1.5;
  }
</style>
