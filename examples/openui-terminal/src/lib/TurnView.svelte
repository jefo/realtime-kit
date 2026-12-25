<script lang="ts">
  import {
    RendererContent,
    RendererQueryError,
    RendererQueryLoading,
    RendererRetry,
    RendererRoot,
    type OpenUIError,
  } from "@openuidev/svelte-lang";
  import { library } from "./openui";
  import { toolProvider } from "./tools";
  import type { ShareState, Turn } from "./types";

  let {
    turn,
    onErrors,
    onShare,
    shareState,
    sharedLabel,
  }: {
    turn: Turn;
    onErrors: (errors: OpenUIError[]) => void;
    onShare?: () => void;
    shareState?: ShareState;
    /** Tag shown for a turn that was not generated in this session. */
    sharedLabel?: string;
  } = $props();

  let showSource = $state(false);
  let now = $state(performance.now());

  $effect(() => {
    if (!turn.streaming) return;
    now = performance.now();
    const timer = setInterval(() => {
      now = performance.now();
    }, 100);
    return () => clearInterval(timer);
  });

  const elapsedMs = $derived(
    turn.streaming ? now - turn.startedAt : (turn.finishedAt ?? now) - turn.startedAt,
  );
  const elapsedText = $derived(`${Math.max(0, elapsedMs / 1000).toFixed(1)}s`);
  const firstTokenText = $derived(
    turn.firstTokenAt === null
      ? null
      : `${Math.max(0, (turn.firstTokenAt - turn.startedAt) / 1000).toFixed(2)}s`,
  );
  const issueCount = $derived(turn.errors.length);
  const canShare = $derived(
    !turn.streaming &&
      !turn.failure &&
      !turn.shared &&
      turn.program.trim().length > 0 &&
      issueCount === 0,
  );
</script>

<div class="turn-view">
  {#if turn.failure}
    <div class="failure" role="alert">
      <strong>Request failed</strong>
      <p>{turn.failure}</p>
    </div>
  {/if}

  {#if !turn.program && turn.streaming}
    <div class="composing" aria-live="polite">
      <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
      <span>Composing the view… {elapsedText}</span>
    </div>
  {/if}

  {#if turn.program}
    <div class="render-host">
      <RendererRoot
        response={turn.program}
        {library}
        isStreaming={turn.streaming}
        {toolProvider}
        onError={onErrors}
      >
        <RendererContent />
        <RendererQueryLoading>
          <div class="data-state">Fetching live data from Realtime Kit…</div>
        </RendererQueryLoading>
        <RendererQueryError>
          <div class="query-error" role="alert">
            <div>
              <strong>Live data unavailable</strong>
              <p>Realtime Kit did not answer. Start it with <code>bun run example:live-server</code>, then retry.</p>
            </div>
            <RendererRetry>Retry</RendererRetry>
          </div>
        </RendererQueryError>
      </RendererRoot>
    </div>
  {/if}

  {#if turn.program || turn.failure}
    <div class="meta">
      {#if turn.streaming}
        <span class="meta-item streaming"><span class="pulse"></span>Streaming · {elapsedText}</span>
      {:else if turn.program}
        {#if turn.shared}
          <span class="meta-item shared-tag">{sharedLabel ?? "Shared screen"}</span>
          <span class="meta-item">live data</span>
        {:else}
          <span class="meta-item">OpenUI · {elapsedText}</span>
          {#if firstTokenText}
            <span class="meta-item">first token {firstTokenText}</span>
          {/if}
          {#if turn.model}
            <span class="meta-item">{turn.model}</span>
          {/if}
        {/if}
        <span class="meta-item" class:bad={issueCount > 0}>
          {issueCount === 0 ? "parsed clean" : `${issueCount} issue${issueCount === 1 ? "" : "s"}`}
        </span>
        {#if onShare && canShare}
          {#if shareState?.status === "created" && shareState.url}
            <a
              class="share-url"
              href={shareState.url}
              target="_blank"
              rel="noopener"
              title="Open the shared live screen"
            >{shareState.url.replace(/^https?:\/\//, "")}</a>
          {/if}
          <button
            type="button"
            class="share-button"
            class:copied={shareState?.status === "created" && shareState.copied}
            onclick={onShare}
            disabled={shareState?.status === "creating"}
          >
            {shareState?.status === "creating"
              ? "Creating link…"
              : shareState?.status === "created"
                ? shareState.copied
                  ? "Link copied ✓"
                  : "Copy link"
                : "Share live screen"}
          </button>
          {#if shareState?.status === "error"}
            <span class="meta-item bad">{shareState.message}</span>
          {/if}
        {/if}
        <button
          type="button"
          class="link"
          aria-expanded={showSource}
          onclick={() => (showSource = !showSource)}
        >
          {showSource ? "Hide OpenUI Lang" : "View OpenUI Lang"}
        </button>
      {/if}
    </div>
  {/if}

  {#if issueCount > 0}
    <details class="issues">
      <summary>OpenUI diagnostics ({issueCount})</summary>
      <ul>
        {#each turn.errors as error, i (i)}
          <li><code>{error.source}/{error.code}</code> {error.message}</li>
        {/each}
      </ul>
    </details>
  {/if}

  {#if showSource && turn.program}
    <pre class="source" aria-label="OpenUI Lang source">{turn.program}</pre>
  {/if}
</div>

<style>
  .turn-view {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }

  .render-host {
    min-width: 0;
  }

  .data-state {
    width: fit-content;
    margin-top: 8px;
    padding: 7px 12px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    background: var(--rtk-panel, #11161c);
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
  }

  .query-error {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    padding: 14px 16px;
    border: 1px solid rgba(248, 81, 73, 0.4);
    border-radius: 14px;
    background: rgba(248, 81, 73, 0.07);
  }

  .query-error strong {
    color: var(--rtk-text, #e6e9ee);
    font-size: 13px;
  }

  .query-error p {
    margin: 4px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 12px;
    line-height: 1.5;
  }

  .query-error code {
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 11px;
  }

  .query-error :global(button) {
    flex: none;
    padding: 7px 14px;
    border: 1px solid var(--rtk-border-strong, #313c4a);
    border-radius: 9px;
    background: var(--rtk-panel-2, #161c24);
    color: var(--rtk-text, #e6e9ee);
    font-size: 12px;
    cursor: pointer;
  }

  .query-error :global(button:hover:not(:disabled)) {
    border-color: rgba(212, 175, 55, 0.55);
  }

  .composing {
    display: inline-flex;
    gap: 10px;
    align-items: center;
    width: fit-content;
    padding: 12px 14px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 12px;
    background: var(--rtk-panel, #11161c);
    color: var(--rtk-muted, #8b95a3);
    font-size: 12px;
  }

  .dots {
    display: inline-flex;
    gap: 4px;
  }

  .dots i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--rtk-accent, #d4af37);
    animation: blink 1s infinite ease-in-out;
  }

  .dots i:nth-child(2) {
    animation-delay: 0.15s;
  }

  .dots i:nth-child(3) {
    animation-delay: 0.3s;
  }

  @keyframes blink {
    0%,
    100% {
      opacity: 0.25;
      transform: translateY(0);
    }
    50% {
      opacity: 1;
      transform: translateY(-2px);
    }
  }

  .failure {
    padding: 12px 14px;
    border: 1px solid rgba(248, 81, 73, 0.45);
    border-radius: 12px;
    background: rgba(248, 81, 73, 0.08);
    color: var(--rtk-text, #e6e9ee);
    font-size: 12.5px;
    line-height: 1.5;
  }

  .failure strong {
    color: var(--rtk-down, #f85149);
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .failure p {
    margin: 4px 0 0;
    overflow-wrap: anywhere;
    color: var(--rtk-muted, #8b95a3);
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    align-items: center;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10.5px;
    letter-spacing: 0.02em;
  }

  .meta-item {
    display: inline-flex;
    gap: 6px;
    align-items: center;
  }

  .meta-item.bad {
    color: var(--rtk-down, #f85149);
  }

  .meta-item.streaming {
    color: var(--rtk-accent, #d4af37);
  }

  .pulse {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--rtk-accent, #d4af37);
    animation: blink 1s infinite ease-in-out;
  }

  .link {
    padding: 0;
    border: 0;
    border-bottom: 1px dashed var(--rtk-border-strong, #313c4a);
    background: none;
    color: var(--rtk-muted, #8b95a3);
    font-family: inherit;
    font-size: inherit;
    cursor: pointer;
  }

  .link:hover {
    color: var(--rtk-text, #e6e9ee);
  }

  .shared-tag {
    color: var(--rtk-accent, #d4af37);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .share-button {
    padding: 3px 10px;
    border: 1px solid rgba(212, 175, 55, 0.45);
    border-radius: 999px;
    background: rgba(212, 175, 55, 0.08);
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
    letter-spacing: 0.02em;
    cursor: pointer;
  }

  .share-button:hover:not(:disabled) {
    border-color: var(--rtk-accent, #d4af37);
    background: rgba(212, 175, 55, 0.14);
  }

  .share-button.copied {
    border-color: rgba(63, 185, 80, 0.5);
    background: rgba(63, 185, 80, 0.1);
    color: var(--rtk-up, #3fb950);
  }

  .share-button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .share-url {
    max-width: 240px;
    overflow: hidden;
    color: var(--rtk-muted, #8b95a3);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10.5px;
    text-decoration: none;
    text-overflow: ellipsis;
    white-space: nowrap;
    border-bottom: 1px dashed var(--rtk-border-strong, #313c4a);
  }

  .share-url:hover {
    color: var(--rtk-text, #e6e9ee);
  }

  .issues {
    padding: 8px 12px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 10px;
    background: var(--rtk-panel-2, #161c24);
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
  }

  .issues summary {
    cursor: pointer;
    color: var(--rtk-down, #f85149);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10.5px;
    letter-spacing: 0.04em;
  }

  .issues ul {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 8px 0 2px;
    padding-left: 16px;
  }

  .issues code {
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, monospace);
    font-size: 10px;
  }

  .source {
    margin: 0;
    max-height: 320px;
    padding: 12px 14px;
    overflow: auto;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 10px;
    background: #0a0d10;
    color: #c7d0da;
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>
