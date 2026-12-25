<script lang="ts">
  import type { ComponentRenderProps } from "@openuidev/svelte-lang";
  import { DashboardSchema } from "../contracts";

  let { props, renderNode }: ComponentRenderProps<typeof DashboardSchema> = $props();
</script>

<section class="gen-dashboard">
  <header class="gen-head">
    <span class="gen-kicker" aria-hidden="true"></span>
    <div class="gen-titles">
      <h3>{props.title}</h3>
      {#if props.subtitle}
        <p>{props.subtitle}</p>
      {/if}
    </div>
  </header>
  <div class="gen-body">{@render renderNode(props.children)}</div>
</section>

<style>
  .gen-dashboard {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    padding: 16px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 16px;
    background:
      linear-gradient(180deg, rgba(212, 175, 55, 0.06), transparent 110px),
      var(--rtk-panel, #11161c);
    box-shadow: var(--rtk-shadow, 0 12px 32px rgba(0, 0, 0, 0.32));
  }

  .gen-head {
    display: flex;
    gap: 10px;
    align-items: stretch;
  }

  .gen-kicker {
    flex: none;
    width: 3px;
    border-radius: 2px;
    background: var(--rtk-accent, #d4af37);
  }

  .gen-titles {
    min-width: 0;
  }

  h3 {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 17px;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.25;
  }

  p {
    margin: 3px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 12px;
    line-height: 1.45;
  }

  .gen-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
</style>
