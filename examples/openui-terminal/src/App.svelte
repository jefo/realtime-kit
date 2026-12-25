<script lang="ts">
  import { onMount, tick } from "svelte";
  import { ThemeProvider } from "@rtkit/terminal-kit";
  import type { OpenUIError } from "@openuidev/svelte-lang";
  import TurnView from "./lib/TurnView.svelte";
  import type { AskMessage, Turn } from "./lib/types";
  import "./app.css";

  const SUGGESTIONS = [
    {
      label: "Where are the short squeezes right now?",
      question:
        "Where are the short squeezes right now? Show the market regime map for the last hour with the assets whose price rose while open interest fell.",
    },
    {
      label: "Where is funding richest right now?",
      question:
        "Where is funding richest right now? Show the highest-funding perpetual pairs with a table and the key numbers.",
    },
    {
      label: "Compare funding across Binance, OKX, Bybit",
      question:
        "Compare funding across Binance, OKX and Bybit for the top assets. Show the funding matrix and the widest spreads.",
    },
    {
      label: "What got liquidated in the last 24 hours?",
      question:
        "What got liquidated in the last 24 hours? Show the totals, the hourly long/short split, the hardest-hit assets and the latest large liquidations.",
    },
    {
      label: "Which pairs have the lowest funding?",
      question:
        "Which top-volume pairs have the lowest funding right now? Show them in a table with the key metrics.",
    },
  ];

  let turns = $state<Turn[]>([]);
  let input = $state("");
  let busy = $state(false);
  let meta = $state<{ model: string; llm: boolean } | null>(null);
  let turnSeq = 0;

  onMount(() => {
    fetch("/api/meta")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { model: string; llm: boolean } | null) => {
        if (data) meta = data;
      })
      .catch(() => undefined);
  });

  function buildHistory(upTo: number, nextQuestion: string): AskMessage[] {
    const messages: AskMessage[] = [];
    for (const turn of turns.slice(0, upTo)) {
      if (turn.failure || !turn.program.trim()) continue;
      messages.push({ role: "user", content: turn.question });
      messages.push({ role: "assistant", content: turn.program });
    }
    messages.push({ role: "user", content: nextQuestion });
    return messages.slice(-7);
  }

  async function ask(questionText?: string) {
    const question = (questionText ?? input).trim();
    if (!question || busy) return;

    const history = buildHistory(turns.length, question);
    input = "";

    const id = ++turnSeq;
    turns.push({
      id,
      question,
      program: "",
      streaming: true,
      startedAt: performance.now(),
      firstTokenAt: null,
      finishedAt: null,
      errors: [],
      failure: null,
      model: null,
    });
    const index = turns.length - 1;
    busy = true;

    await tick();
    document
      .querySelector(`[data-turn="${id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });

    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: history }),
      });

      if (!response.ok) {
        let message = `Request failed (${response.status})`;
        try {
          const data = (await response.json()) as { error?: string };
          if (data?.error) message = data.error;
        } catch {
          const raw = await response.text().catch(() => "");
          if (raw) message = raw.slice(0, 400);
        }
        throw new Error(message);
      }
      if (!response.body) throw new Error("The server returned an empty stream");

      const model = response.headers.get("x-llm-model");
      if (model) turns[index].model = model;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        if (!chunk) continue;
        if (turns[index].firstTokenAt === null) {
          turns[index].firstTokenAt = performance.now();
        }
        turns[index].program += chunk;
      }
      const tail = decoder.decode();
      if (tail) turns[index].program += tail;

      if (!turns[index].program.trim()) {
        throw new Error("The model returned an empty OpenUI Lang program");
      }
    } catch (error) {
      turns[index].failure = error instanceof Error ? error.message : String(error);
    } finally {
      turns[index].streaming = false;
      turns[index].finishedAt = performance.now();
      busy = false;
    }
  }

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    void ask();
  }

  function handleErrors(index: number, errors: OpenUIError[]) {
    if (turns[index]) turns[index].errors = errors;
  }

  function resetChat() {
    if (busy) return;
    turns = [];
    input = "";
  }
</script>

<ThemeProvider>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">RTK</span>
        <span class="brand-name">Ask the terminal</span>
      </div>
      <div class="topbar-right">
        <span class="chip">OpenUI Lang</span>
        {#if meta}
          <span class="chip">{meta.model}</span>
        {/if}
        {#if turns.length > 0}
          <button type="button" class="ghost" onclick={resetChat} disabled={busy}>New question</button>
        {/if}
      </div>
    </header>

    <main class="stage">
      {#if turns.length === 0}
        <section class="hero">
          <p class="kicker">Realtime Kit × OpenUI</p>
          <h1>Ask in words.<br />Get a live terminal.</h1>
          <p class="lede">
            A model composes this view from eleven Svelte components as OpenUI Lang streams in.
            Every number is fetched by <code>Query()</code> tools from Realtime Kit — funding,
            open-interest regimes, venue spreads, liquidations — never typed by the model.
          </p>

          <div class="suggestions">
            {#each SUGGESTIONS as suggestion}
              <button type="button" class="suggestion" onclick={() => ask(suggestion.question)}>
                <span>{suggestion.label}</span>
                <span class="arrow" aria-hidden="true">→</span>
              </button>
            {/each}
          </div>

          <div class="proof">
            <div class="proof-step">
              <span class="step-num">01</span>
              <div>
                <h2>Ask</h2>
                <p>One question. No dashboard configuration.</p>
              </div>
            </div>
            <div class="proof-step">
              <span class="step-num">02</span>
              <div>
                <h2>Compose</h2>
                <p>The model streams OpenUI Lang against typed component contracts.</p>
              </div>
            </div>
            <div class="proof-step">
              <span class="step-num">03</span>
              <div>
                <h2>Hydrate</h2>
                <p>Query() tools load live RTK data and refresh it while the view stays open.</p>
              </div>
            </div>
          </div>
        </section>
      {:else}
        <section class="thread" aria-live="polite">
          {#each turns as turn, i (turn.id)}
            <article class="turn" data-turn={turn.id}>
              <div class="question">
                <span class="who">You</span>
                <p>{turn.question}</p>
              </div>
              <div class="answer">
                <div class="answer-head">
                  <span class="who answer-who">Terminal</span>
                </div>
                <TurnView {turn} onErrors={(errors) => handleErrors(i, errors)} />
              </div>
            </article>
          {/each}
        </section>
      {/if}
    </main>

    <div class="composer-wrap">
      {#if turns.length > 0 && !busy}
        <div class="follow-ups">
          {#each SUGGESTIONS.slice(0, 3) as suggestion}
            <button type="button" class="follow-up" onclick={() => ask(suggestion.question)}>
              {suggestion.label}
            </button>
          {/each}
        </div>
      {/if}
      <form class="composer" onsubmit={handleSubmit}>
        <input
          class="ask-input"
          bind:value={input}
          placeholder="Ask about funding, liquidations or venue spreads…"
          aria-label="Question for the terminal"
          autocomplete="off"
          disabled={busy}
        />
        <button class="ask-button" type="submit" disabled={busy || !input.trim()}>
          {busy ? "Composing…" : "Ask"}
        </button>
      </form>
      <p class="fineprint">
        {#if meta && !meta.llm}
          <span class="warn">LLM_API_KEY is not set on the server — /api/ask will return 503.</span>
        {:else if meta}
          {meta.model} writes OpenUI Lang · numbers come from Realtime Kit
        {:else}
          The model composes the view; Realtime Kit supplies the numbers.
        {/if}
      </p>
    </div>
  </div>
</ThemeProvider>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 1040px;
    min-height: 100vh;
    margin: 0 auto;
    padding: 14px 16px 0;
    background:
      radial-gradient(900px 420px at 15% -12%, rgba(212, 175, 55, 0.09), transparent 62%),
      radial-gradient(700px 360px at 95% 0%, rgba(63, 185, 80, 0.05), transparent 60%),
      #0b0e11;
  }

  .topbar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 4px 2px 10px;
  }

  .brand {
    display: flex;
    gap: 9px;
    align-items: baseline;
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
  }

  .brand-mark {
    color: var(--rtk-accent, #d4af37);
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.12em;
  }

  .brand-name {
    color: var(--rtk-muted, #8b95a3);
    font-size: 10px;
    letter-spacing: 0.18em;
    text-transform: uppercase;
  }

  .topbar-right {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    justify-content: flex-end;
  }

  .chip {
    padding: 4px 9px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    color: var(--rtk-muted, #8b95a3);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }

  .ghost {
    padding: 4px 10px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    background: transparent;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11px;
    cursor: pointer;
  }

  .ghost:hover:not(:disabled) {
    border-color: var(--rtk-border-strong, #313c4a);
    color: var(--rtk-text, #e6e9ee);
  }

  .ghost:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .stage {
    flex: 1;
    min-width: 0;
  }

  .hero {
    max-width: 760px;
    margin: 0 auto;
    padding: clamp(28px, 7vh, 76px) 0 24px;
  }

  .kicker {
    margin: 0 0 16px;
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10.5px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }

  .hero h1 {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: clamp(38px, 6.4vw, 68px);
    font-weight: 600;
    letter-spacing: -0.045em;
    line-height: 0.96;
  }

  .lede {
    max-width: 60ch;
    margin: 22px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: clamp(14px, 1.5vw, 16px);
    line-height: 1.6;
  }

  .lede code {
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--rtk-panel-2, #161c24);
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 0.88em;
  }

  .suggestions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-top: 28px;
  }

  .suggestion {
    display: flex;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 12px;
    background: var(--rtk-panel, #11161c);
    color: var(--rtk-text, #e6e9ee);
    font-size: 13px;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background 0.15s ease,
      transform 0.15s ease;
  }

  .suggestion:hover {
    border-color: rgba(212, 175, 55, 0.5);
    background: var(--rtk-panel-2, #161c24);
    transform: translateY(-1px);
  }

  .arrow {
    flex: none;
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
  }

  .proof {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 18px;
    margin-top: 40px;
    padding-top: 20px;
    border-top: 1px solid var(--rtk-border, #232b35);
  }

  .proof-step {
    display: flex;
    gap: 10px;
    align-items: flex-start;
  }

  .step-num {
    flex: none;
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    letter-spacing: 0.08em;
    line-height: 1.9;
  }

  .proof-step h2 {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .proof-step p {
    margin: 4px 0 0;
    color: var(--rtk-faint, #7f8a99);
    font-size: 11.5px;
    line-height: 1.5;
  }

  .thread {
    display: flex;
    flex-direction: column;
    gap: 26px;
    max-width: 900px;
    margin: 0 auto;
    padding: 14px 0 28px;
  }

  .turn {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    scroll-margin-top: 12px;
  }

  .question {
    display: flex;
    gap: 10px;
    align-items: baseline;
    align-self: flex-end;
    max-width: min(100%, 640px);
    padding: 10px 14px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 14px 14px 4px 14px;
    background: var(--rtk-panel-2, #161c24);
  }

  .question p {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 13.5px;
    line-height: 1.5;
  }

  .who {
    flex: none;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9.5px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .answer {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .answer-head {
    display: flex;
    gap: 8px;
    align-items: center;
    padding-left: 2px;
  }

  .answer-who {
    color: var(--rtk-accent, #d4af37);
  }

  .composer-wrap {
    position: sticky;
    bottom: 0;
    z-index: 5;
    padding: 10px 0 14px;
    background: linear-gradient(180deg, rgba(11, 14, 17, 0) 0%, #0b0e11 28%);
  }

  .follow-ups {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
  }

  .follow-up {
    padding: 5px 10px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    background: rgba(17, 22, 28, 0.85);
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
    cursor: pointer;
  }

  .follow-up:hover {
    border-color: rgba(212, 175, 55, 0.45);
    color: var(--rtk-text, #e6e9ee);
  }

  .composer {
    display: flex;
    gap: 8px;
    padding: 7px;
    border: 1px solid var(--rtk-border-strong, #313c4a);
    border-radius: 14px;
    background: var(--rtk-panel, #11161c);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  }

  .composer:focus-within {
    border-color: rgba(212, 175, 55, 0.55);
  }

  .ask-input {
    flex: 1;
    min-width: 0;
    padding: 8px 10px;
    border: 0;
    outline: none;
    background: transparent;
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-font, ui-sans-serif, system-ui, sans-serif);
    font-size: 13.5px;
  }

  .ask-input::placeholder {
    color: var(--rtk-faint, #7f8a99);
  }

  .ask-input:disabled {
    opacity: 0.6;
  }

  .ask-button {
    flex: none;
    padding: 8px 16px;
    border: 0;
    border-radius: 10px;
    background: var(--rtk-accent, #d4af37);
    color: #17130a;
    font-size: 12.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
  }

  .ask-button:hover:not(:disabled) {
    background: #e2bf4c;
  }

  .ask-button:disabled {
    background: var(--rtk-panel-3, #1c242e);
    color: var(--rtk-faint, #7f8a99);
    cursor: default;
  }

  .fineprint {
    margin: 8px 2px 0;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    letter-spacing: 0.02em;
  }

  .fineprint .warn {
    color: var(--rtk-down, #f85149);
  }

  @media (max-width: 680px) {
    .suggestions {
      grid-template-columns: 1fr;
    }

    .proof {
      grid-template-columns: 1fr;
      gap: 12px;
    }

    .question {
      align-self: stretch;
    }
  }
</style>
