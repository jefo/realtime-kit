<script lang="ts">
  import { onMount, tick } from "svelte";
  import { ThemeProvider } from "@rtkit/terminal-kit";
  import type { OpenUIError } from "@openuidev/svelte-lang";
  import AlertView from "./lib/AlertView.svelte";
  import TurnView from "./lib/TurnView.svelte";
  import type { AskMessage, BriefingResult, SharedScreen, ShareState, Turn } from "./lib/types";
  import "./app.css";

  const SHARE_ID_RE = /^[A-Za-z0-9_-]{8,32}$/;
  const DEFAULT_WATCHLIST = ["BTC", "ETH", "SOL"];
  const WATCHLIST_KEY = "rtk-brief-watchlist";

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
  let meta = $state<{ model: string; llm: boolean; thinking?: string } | null>(null);
  let turnSeq = 0;

  /** "shared" is the public `/d/:id` view, "brief" the `/brief` ritual, "alerts" the `/alerts` page. */
  let mode = $state<"terminal" | "shared" | "brief" | "alerts">("terminal");
  let sharedStatus = $state<"loading" | "ready" | "missing" | "error">("loading");
  let sharedRecord = $state<SharedScreen | null>(null);
  let sharedTurn = $state<Turn | null>(null);
  let sharedError = $state<string | null>(null);
  let forking = $state(false);

  /** Set when the terminal was opened from a shared screen (`/?fork=id`). */
  let activeForkId = $state<string | null>(null);
  let shareStates = $state<Record<number, ShareState>>({});

  // Morning briefing (/brief)
  let briefStatus = $state<"loading" | "ready" | "error">("loading");
  let briefing = $state<BriefingResult | null>(null);
  let briefTurn = $state<Turn | null>(null);
  let briefError = $state<string | null>(null);
  let briefWatchlist = $state<string[]>([...DEFAULT_WATCHLIST]);
  let briefInput = $state(DEFAULT_WATCHLIST.join(", "));
  let briefBusy = $state(false);
  let briefLinkCopied = $state(false);

  onMount(() => {
    fetch("/api/meta")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { model: string; llm: boolean; thinking?: string } | null) => {
        if (data) meta = data;
      })
      .catch(() => undefined);

    if (window.location.pathname === "/alerts" || window.location.pathname === "/alerts/") {
      mode = "alerts";
      return;
    }

    if (window.location.pathname === "/brief" || window.location.pathname === "/brief/") {
      mode = "brief";
      const stored = loadStoredWatchlist();
      briefWatchlist = stored;
      briefInput = stored.join(", ");
      void requestBriefing(stored, false);
      return;
    }

    const pathMatch = window.location.pathname.match(/^\/d\/([^/]+)\/?$/);
    if (pathMatch) {
      mode = "shared";
      const id = decodeURIComponent(pathMatch[1]);
      if (SHARE_ID_RE.test(id)) void loadSharedScreen(id);
      else sharedStatus = "missing";
      return;
    }

    const forkId = new URLSearchParams(window.location.search).get("fork");
    if (forkId && SHARE_ID_RE.test(forkId)) void loadFork(forkId);
  });

  function sharedTurnFrom(record: SharedScreen): Turn {
    return {
      id: ++turnSeq,
      question: record.question,
      program: record.program,
      streaming: false,
      startedAt: performance.now(),
      firstTokenAt: null,
      finishedAt: null,
      errors: [],
      failure: null,
      model: null,
      shared: true,
    };
  }

  async function loadSharedScreen(id: string) {
    sharedStatus = "loading";
    sharedError = null;
    try {
      const response = await fetch(`/api/shares/${encodeURIComponent(id)}`);
      if (response.status === 404) {
        sharedStatus = "missing";
        return;
      }
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const record = (await response.json()) as SharedScreen;
      sharedRecord = record;
      sharedTurn = sharedTurnFrom(record);
      sharedStatus = "ready";
    } catch (error) {
      sharedError = error instanceof Error ? error.message : String(error);
      sharedStatus = "error";
    }
  }

  async function loadFork(id: string) {
    try {
      const response = await fetch(`/api/shares/${encodeURIComponent(id)}`);
      if (!response.ok) return;
      const record = (await response.json()) as SharedScreen;
      activeForkId = record.id;
      turns = [sharedTurnFrom(record)];
      await tick();
      document.querySelector<HTMLInputElement>(".ask-input")?.focus();
    } catch {
      // The normal terminal still works without the fork context.
    }
  }

  function recordShareEvent(event: "cta_click" | "fork_started", shareId: string) {
    void fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, shareId }),
      keepalive: true,
    }).catch(() => undefined);
  }

  function handleSharedErrors(errors: OpenUIError[]) {
    if (sharedTurn) sharedTurn.errors = errors;
  }

  async function forkSharedScreen() {
    const record = sharedRecord;
    if (!record || forking) return;
    forking = true;
    recordShareEvent("cta_click", record.id);
    window.location.href = `/?fork=${encodeURIComponent(record.id)}`;
  }

  function parseWatchlistInput(value: string): string[] {
    const out: string[] = [];
    for (const part of value.split(/[,\s]+/)) {
      const token = part.trim().toUpperCase();
      if (!/^[A-Z0-9]{1,12}$/.test(token) || out.includes(token)) continue;
      out.push(token);
      if (out.length >= 6) break;
    }
    return out.length > 0 ? out : [...DEFAULT_WATCHLIST];
  }

  function loadStoredWatchlist(): string[] {
    try {
      const raw = window.localStorage.getItem(WATCHLIST_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) return parseWatchlistInput(parsed.join(","));
      }
    } catch {
      // storage can be unavailable in private contexts
    }
    return [...DEFAULT_WATCHLIST];
  }

  function saveWatchlist(watchlist: string[]) {
    try {
      window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify(watchlist));
    } catch {
      // ignore unavailable storage
    }
  }

  async function requestBriefing(watchlist: string[], refresh: boolean) {
    briefBusy = true;
    briefError = null;
    briefLinkCopied = false;
    if (!briefing) briefStatus = "loading";
    try {
      const response = await fetch("/api/brief", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ watchlist, refresh }),
      });
      const data = (await response.json().catch(() => null)) as
        | (BriefingResult & { error?: string })
        | null;
      if (!response.ok || !data?.shareId) {
        throw new Error(data?.error ?? `Briefing request failed (${response.status})`);
      }
      briefing = data;
      briefWatchlist = data.watchlist;
      briefInput = data.watchlist.join(", ");
      briefTurn = sharedTurnFrom({
        id: data.shareId,
        question: data.question,
        program: data.program,
        title: data.title,
        createdAt: data.createdAt,
      });
      briefStatus = "ready";
      saveWatchlist(data.watchlist);
    } catch (error) {
      briefError = error instanceof Error ? error.message : String(error);
      briefStatus = briefing ? "ready" : "error";
    } finally {
      briefBusy = false;
    }
  }

  function applyBriefWatchlist() {
    if (briefBusy) return;
    void requestBriefing(parseWatchlistInput(briefInput), false);
  }

  function regenerateBriefing() {
    if (briefBusy) return;
    void requestBriefing(briefWatchlist, true);
  }

  function handleBriefKey(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      applyBriefWatchlist();
    }
  }

  function handleBriefErrors(errors: OpenUIError[]) {
    if (briefTurn) briefTurn.errors = errors;
  }

  async function copyBriefLink() {
    if (!briefing) return;
    const url = `${window.location.origin}${briefing.url}`;
    briefLinkCopied = await copyText(url);
  }

  function openBriefFork() {
    if (!briefing) return;
    recordShareEvent("cta_click", briefing.shareId);
    window.location.href = `/?fork=${encodeURIComponent(briefing.shareId)}`;
  }

  function goToTerminal() {
    window.location.href = "/";
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function setShareState(turnId: number, state: ShareState) {
    shareStates = { ...shareStates, [turnId]: state };
  }

  async function shareTurn(index: number) {
    const turn = turns[index];
    if (!turn) return;
    const current = shareStates[turn.id];
    if (current?.status === "creating") return;
    if (current?.status === "created" && current.url) {
      const copied = await copyText(current.url);
      setShareState(turn.id, { ...current, copied });
      return;
    }

    setShareState(turn.id, { status: "creating" });
    try {
      const response = await fetch("/api/shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: turn.question, program: turn.program }),
      });
      const data = (await response.json().catch(() => null)) as
        | { id?: string; url?: string; error?: string; details?: string[] }
        | null;
      if (!response.ok || !data?.id) {
        const detail = data?.details?.length ? ` (${data.details.slice(0, 2).join("; ")})` : "";
        throw new Error(`${data?.error ?? `Share failed (${response.status})`}${detail}`);
      }
      const url = `${window.location.origin}${data.url ?? `/d/${data.id}`}`;
      const copied = await copyText(url);
      setShareState(turn.id, { status: "created", url, copied });
    } catch (error) {
      setShareState(turn.id, {
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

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
    const forkId = activeForkId;
    if (forkId) {
      activeForkId = null;
      recordShareEvent("fork_started", forkId);
      window.history.replaceState(null, "", "/");
    }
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
    activeForkId = null;
    shareStates = {};
    if (window.location.search) window.history.replaceState(null, "", "/");
  }
</script>

<ThemeProvider>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">RTK</span>
        <span class="brand-name">
          {mode === "shared"
            ? "Shared screen"
            : mode === "brief"
              ? "Morning briefing"
              : mode === "alerts"
                ? "Alerts"
                : "Ask the terminal"}
        </span>
      </div>
      <div class="topbar-right">
        {#if mode === "shared"}
          <span class="chip">OpenUI Lang</span>
          <span class="chip">live data</span>
          <a class="ghost link-button" href="/">Open terminal</a>
        {:else if mode === "brief"}
          <span class="chip">OpenUI Lang</span>
          {#if meta}
            <span class="chip">{meta.model}</span>
          {/if}
          <a class="ghost link-button" href="/alerts">Alerts</a>
          <a class="ghost link-button" href="/">Open terminal</a>
        {:else if mode === "alerts"}
          <span class="chip">deterministic engine</span>
          <a class="ghost link-button" href="/brief">Morning briefing</a>
          <a class="ghost link-button" href="/">Open terminal</a>
        {:else}
          <span class="chip">OpenUI Lang</span>
          {#if meta}
            <span class="chip">{meta.model}</span>
          {/if}
          <a class="ghost link-button" href="/brief">Morning briefing</a>
          <a class="ghost link-button" href="/alerts">Alerts</a>
          {#if turns.length > 0}
            <button type="button" class="ghost" onclick={resetChat} disabled={busy}>New question</button>
          {/if}
        {/if}
      </div>
    </header>

    <main class="stage">
      {#if mode === "shared"}
        <section class="shared-stage" aria-live="polite">
          {#if sharedStatus === "loading"}
            <p class="kicker">Shared live screen</p>
            <h1 class="shared-title">Opening the shared screen…</h1>
            <div class="shared-skeleton" aria-hidden="true"></div>
          {:else if sharedStatus === "ready" && sharedRecord && sharedTurn}
            <p class="kicker">Shared live screen</p>
            <h1 class="shared-title">{sharedRecord.title}</h1>
            <p class="shared-question"><span>Asked</span> {sharedRecord.question}</p>
            <div class="shared-actions">
              <button
                type="button"
                class="ask-button"
                onclick={forkSharedScreen}
                disabled={forking}
              >
                {forking ? "Opening the terminal…" : "Ask your own question →"}
              </button>
              <span class="shared-hint">
                Rendered live from a saved OpenUI Lang program · fresh numbers on every visit
              </span>
            </div>
            <div class="shared-screen">
              <TurnView turn={sharedTurn} onErrors={handleSharedErrors} />
            </div>
          {:else if sharedStatus === "missing"}
            <div class="shared-empty">
              <p class="kicker">Shared live screen</p>
              <h1 class="shared-title">This screen was not found.</h1>
              <p class="shared-hint">
                The link may be incomplete or the screen was removed. You can still ask the
                terminal your own question.
              </p>
              <button type="button" class="ask-button" onclick={goToTerminal}>
                Open the terminal →
              </button>
            </div>
          {:else}
            <div class="shared-empty">
              <p class="kicker">Shared live screen</p>
              <h1 class="shared-title">Could not load this screen.</h1>
              <p class="shared-hint">{sharedError ?? "The request failed."}</p>
              <button type="button" class="ask-button" onclick={goToTerminal}>
                Open the terminal →
              </button>
            </div>
          {/if}
        </section>
      {:else if mode === "brief"}
        <section class="brief-stage" aria-live="polite">
          <p class="kicker">Morning briefing · {briefing?.dateKey ?? "today"} UTC</p>
          <h1 class="shared-title">Overnight in perpetuals</h1>
          <p class="brief-lede">
            A daily five-minute check composed as a live OpenUI screen: liquidations, the
            open-interest regime map, your watchlist and funding extremes. Numbers refresh while
            you read.
          </p>

          <div class="brief-controls">
            <label class="brief-label" for="brief-watch">Watchlist</label>
            <input
              id="brief-watch"
              class="brief-input"
              bind:value={briefInput}
              placeholder="BTC, ETH, SOL"
              autocomplete="off"
              disabled={briefBusy}
              onkeydown={handleBriefKey}
            />
            <button type="button" class="ghost" onclick={applyBriefWatchlist} disabled={briefBusy}>
              Apply
            </button>
            <button type="button" class="ghost" onclick={regenerateBriefing} disabled={briefBusy}>
              Regenerate
            </button>
          </div>

          {#if briefStatus === "error" && !briefTurn}
            <div class="shared-empty">
              <p class="shared-hint">Could not build the briefing: {briefError ?? "request failed"}.</p>
              <button
                type="button"
                class="ask-button"
                onclick={() => requestBriefing(briefWatchlist, false)}
              >
                Try again →
              </button>
            </div>
          {:else if briefTurn && briefing && briefStatus === "ready"}
            <div class="brief-actions">
              <button type="button" class="ask-button" onclick={openBriefFork} disabled={briefBusy}>
                Ask a follow-up →
              </button>
              <button type="button" class="ghost" onclick={copyBriefLink} disabled={briefBusy}>
                {briefLinkCopied ? "Link copied ✓" : "Copy live link"}
              </button>
              <span class="shared-hint">
                {briefBusy
                  ? "Updating the briefing…"
                  : `${briefing.cached ? "Today's saved brief" : "Freshly generated"} · watchlist ${briefing.watchlist.join(", ")}`}
              </span>
            </div>
            {#if briefError}
              <p class="shared-hint brief-error">{briefError}</p>
            {/if}
            <div class="shared-screen" class:brief-dim={briefBusy}>
              <TurnView
                turn={briefTurn}
                onErrors={handleBriefErrors}
                sharedLabel="Morning briefing"
              />
            </div>
          {:else}
            <div class="brief-loading">
              <div class="shared-skeleton" aria-hidden="true"></div>
              <p class="shared-hint">Building your morning briefing…</p>
            </div>
          {/if}
        </section>
      {:else if mode === "alerts"}
        <AlertView />
      {:else if turns.length === 0}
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
                <h2>Share</h2>
                <p>
                  Every answer is a live link: the screen rerenders on fresh data and can be
                  forked with your own question.
                </p>
              </div>
            </div>
          </div>
        </section>
      {:else}
        <section class="thread" aria-live="polite">
          {#each turns as turn, i (turn.id)}
            <article class="turn" data-turn={turn.id}>
              <div class="question">
                <span class="who">{turn.shared ? "Shared" : "You"}</span>
                <p>{turn.question}</p>
              </div>
              <div class="answer">
                <div class="answer-head">
                  <span class="who answer-who">Terminal</span>
                  {#if turn.shared && activeForkId}
                    <span class="fork-hint">Fork context · the shared screen is sent with your question</span>
                  {/if}
                </div>
                <TurnView
                  {turn}
                  onErrors={(errors) => handleErrors(i, errors)}
                  shareState={shareStates[turn.id]}
                  onShare={() => shareTurn(i)}
                />
              </div>
            </article>
          {/each}
        </section>
      {/if}
    </main>

    {#if mode === "terminal"}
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
            placeholder={activeForkId
              ? "Ask your own follow-up — the shared screen stays as context…"
              : "Ask about funding, liquidations or venue spreads…"}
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
    {/if}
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

  .link-button {
    display: inline-flex;
    align-items: center;
    text-decoration: none;
  }

  /* Morning briefing (/brief) */
  .brief-stage {
    max-width: 900px;
    margin: 0 auto;
    padding: 18px 0 48px;
  }

  .brief-stage .kicker {
    margin-bottom: 12px;
  }

  .brief-lede {
    max-width: 66ch;
    margin: 14px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 14px;
    line-height: 1.6;
  }

  .brief-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    margin-top: 20px;
  }

  .brief-label {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9.5px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .brief-input {
    flex: 0 1 220px;
    min-width: 150px;
    padding: 6px 11px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    outline: none;
    background: var(--rtk-panel, #11161c);
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 11px;
  }

  .brief-input:focus {
    border-color: rgba(212, 175, 55, 0.55);
  }

  .brief-input:disabled {
    opacity: 0.6;
  }

  .brief-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 12px;
    align-items: center;
    margin: 18px 0 22px;
  }

  .brief-actions .ask-button {
    padding: 10px 16px;
    font-size: 13px;
  }

  .brief-actions .ghost {
    padding: 8px 12px;
    font-size: 11.5px;
  }

  .brief-error {
    margin: -10px 0 14px;
    color: var(--rtk-down, #f85149);
  }

  .brief-dim {
    opacity: 0.55;
    transition: opacity 0.2s ease;
  }

  .brief-loading {
    margin-top: 22px;
  }

  .brief-loading .shared-skeleton {
    margin-top: 0;
  }

  .brief-loading .shared-hint {
    display: block;
    margin-top: 10px;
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
    flex-wrap: wrap;
    gap: 8px 12px;
    align-items: center;
    padding-left: 2px;
  }

  .answer-who {
    color: var(--rtk-accent, #d4af37);
  }

  .fork-hint {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    letter-spacing: 0.02em;
  }

  /* Shared screen (/d/:id) */
  .shared-stage {
    max-width: 900px;
    margin: 0 auto;
    padding: 18px 0 48px;
  }

  .shared-stage .kicker {
    margin-bottom: 12px;
  }

  .shared-title {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: clamp(26px, 4.2vw, 42px);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.05;
  }

  .shared-question {
    max-width: 74ch;
    margin: 14px 0 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 14px;
    line-height: 1.55;
  }

  .shared-question span {
    margin-right: 8px;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9.5px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .shared-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 14px;
    align-items: center;
    margin: 20px 0 22px;
  }

  .shared-actions .ask-button {
    padding: 10px 16px;
    font-size: 13px;
  }

  .shared-hint {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10.5px;
    line-height: 1.55;
  }

  .shared-screen {
    min-width: 0;
  }

  .shared-empty {
    padding: 48px 0 24px;
  }

  .shared-empty .shared-hint {
    max-width: 60ch;
    margin: 14px 0 22px;
    font-family: inherit;
    font-size: 13px;
  }

  .shared-skeleton {
    height: 340px;
    margin-top: 22px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 16px;
    background: linear-gradient(
      90deg,
      var(--rtk-panel, #11161c) 25%,
      var(--rtk-panel-2, #161c24) 37%,
      var(--rtk-panel, #11161c) 63%
    );
    background-size: 400% 100%;
    animation: shimmer 1.4s infinite linear;
  }

  @keyframes shimmer {
    0% {
      background-position: 100% 0;
    }
    100% {
      background-position: -100% 0;
    }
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
