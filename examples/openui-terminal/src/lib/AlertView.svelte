<script lang="ts">
  import { onMount } from "svelte";
  import {
    describeCondition,
    describeRule,
    type AlertRule,
  } from "./alert-rule";

  interface AlertRecord {
    id: string;
    title: string;
    text: string;
    rule: AlertRule;
    status: "active" | "paused";
    createdAt: number;
    lastTriggeredAt: number | null;
    triggerCount: number;
  }

  interface AlertTriggerRecord {
    id: number;
    alertId: string;
    alertTitle: string;
    ts: number;
    summary: string;
    delivered: string;
  }

  interface AlertsPayload {
    alerts: AlertRecord[];
    triggers: AlertTriggerRecord[];
    stats: { total: number; active: number; paused: number; triggers: number };
  }

  const EXAMPLES = [
    "Alert me when BTC funding on OKX goes above 0.05% per 8h",
    "When BTC drops more than 1.5% in an hour",
    "When ETH 4h open interest rises more than 5%",
    "When total liquidations in the last hour exceed $20M",
    "When BTC enters a short squeeze on the 1h regime map",
  ];

  let alerts = $state<AlertRecord[]>([]);
  let triggers = $state<AlertTriggerRecord[]>([]);
  let stats = $state({ total: 0, active: 0, paused: 0, triggers: 0 });
  let loading = $state(true);
  let loadError = $state<string | null>(null);

  let text = $state("");
  let parsing = $state(false);
  let parseError = $state<string | null>(null);
  let parsed = $state<{ rule: AlertRule; description: string } | null>(null);
  let arming = $state(false);
  let armError = $state<string | null>(null);
  let armedNotice = $state<string | null>(null);

  let evaluating = $state(false);
  let lastCheckedAt = $state<number | null>(null);
  let actionError = $state<string | null>(null);
  let textareaEl: HTMLTextAreaElement | undefined = $state();

  // Pilot admin gate: when ADMIN_TOKEN is set on the server, alert management
  // endpoints return 401 until the token is supplied (kept per tab).
  let adminToken = $state("");
  let tokenInput = $state("");
  let authRequired = $state(false);
  let tokenError = $state<string | null>(null);
  let unlocking = $state(false);

  onMount(() => {
    try {
      adminToken = window.sessionStorage.getItem("rtk-admin-token") ?? "";
    } catch {
      // ignore unavailable storage
    }
    void refreshAlerts(false);
    const timer = window.setInterval(() => {
      if (!authRequired) void refreshAlerts(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  });

  function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { ...extra, ...(adminToken ? { "x-admin-token": adminToken } : {}) };
  }

  function isUnauthorized(response: Response): boolean {
    if (response.status !== 401) return false;
    authRequired = true;
    return true;
  }

  async function unlockAlerts() {
    if (unlocking) return;
    const token = tokenInput.trim();
    if (!token) return;
    unlocking = true;
    tokenError = null;
    adminToken = token;
    try {
      window.sessionStorage.setItem("rtk-admin-token", token);
    } catch {
      // ignore unavailable storage
    }
    await refreshAlerts(false);
    if (authRequired) {
      tokenError = "That token was not accepted.";
      adminToken = "";
      try {
        window.sessionStorage.removeItem("rtk-admin-token");
      } catch {
        // ignore
      }
    } else {
      tokenInput = "";
    }
    unlocking = false;
  }

  function handleUnlock(event: SubmitEvent) {
    event.preventDefault();
    void unlockAlerts();
  }

  function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function formatCooldown(seconds: number): string {
    if (seconds % 3600 === 0) return `${seconds / 3600} h`;
    if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`;
    return `${seconds} s`;
  }

  function formatUtc(ts: number): string {
    return `${new Date(ts).toISOString().slice(0, 19).replace("T", " ")} UTC`;
  }

  async function refreshAlerts(silent: boolean) {
    try {
      const response = await fetch("/api/alerts", {
        headers: adminToken ? { "x-admin-token": adminToken } : undefined,
      });
      if (isUnauthorized(response)) return;
      if (!response.ok) throw new Error(`Failed to load alerts (${response.status})`);
      const data = (await response.json()) as AlertsPayload;
      alerts = data.alerts ?? [];
      triggers = data.triggers ?? [];
      stats = data.stats ?? { total: 0, active: 0, paused: 0, triggers: 0 };
      authRequired = false;
      loadError = null;
    } catch (error) {
      if (!silent) loadError = errorText(error);
    } finally {
      loading = false;
    }
  }

  function useExample(example: string) {
    if (parsing || arming) return;
    text = example;
    void parseText();
  }

  async function parseText() {
    const value = text.trim();
    if (value.length < 3 || parsing || arming) return;
    parsing = true;
    parseError = null;
    parsed = null;
    armError = null;
    armedNotice = null;
    try {
      const response = await fetch("/api/alerts/parse", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ text: value }),
      });
      if (isUnauthorized(response)) return;
      const data = (await response.json().catch(() => null)) as
        | { rule?: AlertRule; description?: string; error?: string; details?: string[] }
        | null;
      if (!response.ok || !data?.rule) {
        const details = data?.details?.length ? ` (${data.details.slice(0, 2).join("; ")})` : "";
        throw new Error(`${data?.error ?? `Parse failed (${response.status})`}${details}`);
      }
      parsed = {
        rule: data.rule,
        description: data.description ?? describeRule(data.rule),
      };
    } catch (error) {
      parseError = errorText(error);
    } finally {
      parsing = false;
    }
  }

  function handleComposeKey(event: KeyboardEvent) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void parseText();
    }
  }

  async function armAlert() {
    if (!parsed || arming) return;
    arming = true;
    armError = null;
    try {
      const response = await fetch("/api/alerts", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ rule: parsed.rule, text: text.trim() }),
      });
      if (isUnauthorized(response)) return;
      const data = (await response.json().catch(() => null)) as
        | { alert?: AlertRecord; error?: string; details?: string[] }
        | null;
      if (!response.ok || !data?.alert) {
        const details = data?.details?.length ? ` (${data.details.slice(0, 2).join("; ")})` : "";
        throw new Error(`${data?.error ?? `Could not create the alert (${response.status})`}${details}`);
      }
      armedNotice = `Alert armed: “${data.alert.title}”. It is checked every 15 s — press “Check now” to evaluate immediately.`;
      parsed = null;
      text = "";
      await refreshAlerts(true);
    } catch (error) {
      armError = errorText(error);
    } finally {
      arming = false;
    }
  }

  async function evaluateNow() {
    if (evaluating) return;
    evaluating = true;
    actionError = null;
    try {
      const response = await fetch("/api/alerts/evaluate", {
        method: "POST",
        headers: authHeaders(),
      });
      if (isUnauthorized(response)) return;
      const data = (await response.json().catch(() => null)) as
        | { checkedAt?: number; error?: string }
        | null;
      if (!response.ok) throw new Error(data?.error ?? `Evaluation failed (${response.status})`);
      lastCheckedAt = data?.checkedAt ?? Date.now();
      await refreshAlerts(true);
    } catch (error) {
      actionError = errorText(error);
    } finally {
      evaluating = false;
    }
  }

  async function toggleAlert(alert: AlertRecord) {
    actionError = null;
    const next = alert.status === "active" ? "paused" : "active";
    try {
      const response = await fetch(`/api/alerts/${encodeURIComponent(alert.id)}`, {
        method: "PATCH",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ status: next }),
      });
      if (isUnauthorized(response)) return;
      if (!response.ok) throw new Error(`Could not update the alert (${response.status})`);
      await refreshAlerts(true);
    } catch (error) {
      actionError = errorText(error);
    }
  }

  async function removeAlert(alert: AlertRecord) {
    actionError = null;
    try {
      const response = await fetch(`/api/alerts/${encodeURIComponent(alert.id)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (isUnauthorized(response)) return;
      if (!response.ok) throw new Error(`Could not delete the alert (${response.status})`);
      await refreshAlerts(true);
    } catch (error) {
      actionError = errorText(error);
    }
  }
</script>

{#if authRequired}
  <section class="alerts-stage">
    <p class="kicker">Alerts · protected desk</p>
    <h1 class="alerts-title">This alerts desk is protected.</h1>
    <p class="alerts-lede">
      Enter the pilot admin token to manage alerts. Shared screens and the morning briefing stay
      open to everyone.
    </p>
    <form class="auth-card" onsubmit={handleUnlock}>
      <label class="alerts-label" for="admin-token">Admin token</label>
      <div class="auth-row">
        <input
          id="admin-token"
          class="auth-input"
          type="password"
          bind:value={tokenInput}
          placeholder="ADMIN_TOKEN"
          autocomplete="current-password"
          disabled={unlocking}
        />
        <button type="submit" class="ask-button" disabled={unlocking || !tokenInput.trim()}>
          {unlocking ? "Checking…" : "Unlock alerts"}
        </button>
      </div>
      {#if tokenError}
        <p class="alerts-error">{tokenError}</p>
      {/if}
    </form>
  </section>
{:else}
<section class="alerts-stage">
  <p class="kicker">Alerts · word → rule → signal</p>
  <h1 class="alerts-title">Say the condition. Confirm the rule. Get pinged.</h1>
  <p class="alerts-lede">
    Describe a market condition in words. The model converts it into a deterministic rule — no
    model runs after you confirm. The server checks armed alerts against live Realtime Kit data
    every 15 seconds and records a trigger (or sends it to Telegram when configured).
  </p>

  <div class="alerts-compose">
    <label class="alerts-label" for="alert-text">Condition</label>
    <textarea
      id="alert-text"
      class="alert-textarea"
      bind:this={textareaEl}
      bind:value={text}
      rows="2"
      maxlength="400"
      placeholder="e.g. Alert me when BTC funding on OKX goes above 0.05% per 8h"
      disabled={parsing || arming}
      onkeydown={handleComposeKey}
    ></textarea>
    <div class="alerts-compose-row">
      <button
        type="button"
        class="ask-button"
        onclick={parseText}
        disabled={parsing || arming || text.trim().length < 3}
      >
        {parsing ? "Parsing…" : "Parse into a rule"}
      </button>
      {#if parseError}
        <span class="alerts-error">{parseError}</span>
      {/if}
      <span class="compose-hint">⌘/Ctrl + Enter</span>
    </div>
    <div class="alerts-examples">
      {#each EXAMPLES as example}
        <button
          type="button"
          class="example-chip"
          onclick={() => useExample(example)}
          disabled={parsing || arming}
        >
          {example}
        </button>
      {/each}
    </div>
  </div>

  {#if parsed}
    <div class="confirm-card" role="group" aria-label="Confirm the alert rule">
      <div class="confirm-head">
        <span class="kicker">Confirm the rule</span>
        <h3>{parsed.rule.title}</h3>
      </div>
      <ul class="confirm-conditions">
        {#each parsed.rule.conditions as condition, index (index)}
          <li><code>{describeCondition(condition)}</code></li>
        {/each}
      </ul>
      <div class="confirm-meta">
        <span>
          Match: <strong>{parsed.rule.logic === "AND" ? "all conditions" : "any condition"}</strong>
        </span>
        <span>Cooldown: <strong>{formatCooldown(parsed.rule.cooldownSec)}</strong></span>
        {#if text.trim()}
          <span class="confirm-source">“{text.trim()}”</span>
        {/if}
      </div>
      <div class="confirm-actions">
        <button type="button" class="ask-button" onclick={armAlert} disabled={arming}>
          {arming ? "Arming…" : "Confirm & arm alert"}
        </button>
        <button
          type="button"
          class="ghost"
          onclick={() => {
            parsed = null;
            armError = null;
            textareaEl?.focus();
          }}
          disabled={arming}
        >
          Edit wording
        </button>
        <button
          type="button"
          class="ghost"
          onclick={() => {
            parsed = null;
            armError = null;
          }}
          disabled={arming}
        >
          Cancel
        </button>
        {#if armError}
          <span class="alerts-error">{armError}</span>
        {/if}
      </div>
    </div>
  {/if}

  {#if armedNotice}
    <p class="alerts-notice" role="status">{armedNotice}</p>
  {/if}

  <section class="alerts-board">
    <div class="alerts-section-head">
      <div>
        <h2>Armed alerts <span class="count">{stats.active}</span></h2>
        <span class="section-note">{stats.paused} paused · {stats.total} total</span>
      </div>
      <button
        type="button"
        class="ghost"
        onclick={evaluateNow}
        disabled={evaluating || stats.active === 0}
      >
        {evaluating ? "Checking…" : "Check now"}
      </button>
    </div>

    {#if loading}
      <p class="alerts-empty">Loading alerts…</p>
    {:else if loadError}
      <p class="alerts-error">{loadError}</p>
    {:else if alerts.length === 0}
      <p class="alerts-empty">No alerts yet. Describe a condition above or pick an example.</p>
    {:else}
      <div class="alert-list">
        {#each alerts as alert (alert.id)}
          <article class="alert-card" class:is-paused={alert.status === "paused"}>
            <div class="alert-card-head">
              <h3>{alert.title}</h3>
              <span class="status-pill" data-status={alert.status}>
                {alert.status === "active" ? "Armed" : "Paused"}
              </span>
            </div>
            <p class="alert-rule">{describeRule(alert.rule)}</p>
            <p class="alert-meta">
              Cooldown {formatCooldown(alert.rule.cooldownSec)} · fired {alert.triggerCount}× ·
              {#if alert.lastTriggeredAt}
                last {formatUtc(alert.lastTriggeredAt)}
              {:else}
                not fired yet
              {/if}
            </p>
            <div class="alert-actions">
              <button type="button" class="ghost" onclick={() => toggleAlert(alert)}>
                {alert.status === "active" ? "Pause" : "Resume"}
              </button>
              <button type="button" class="ghost danger" onclick={() => removeAlert(alert)}>
                Delete
              </button>
            </div>
          </article>
        {/each}
      </div>
    {/if}
    {#if lastCheckedAt}
      <p class="section-foot">Last manual check: {formatUtc(lastCheckedAt)}</p>
    {/if}
    {#if actionError}
      <p class="alerts-error">{actionError}</p>
    {/if}
  </section>

  <section class="alerts-board">
    <div class="alerts-section-head">
      <div>
        <h2>Triggered inbox <span class="count">{stats.triggers}</span></h2>
        <span class="section-note">
          Latest first · local inbox unless Telegram is configured
        </span>
      </div>
    </div>
    {#if triggers.length === 0}
      <p class="alerts-empty">
        No triggers yet. New alerts are evaluated every 15 s — or press “Check now”.
      </p>
    {:else}
      <ol class="trigger-list">
        {#each triggers as trigger (trigger.id)}
          <li class="trigger-card">
            <div class="trigger-head">
              <strong>{trigger.alertTitle}</strong>
              <span class="trigger-time">{formatUtc(trigger.ts)}</span>
              <span class="trigger-channel">
                {trigger.delivered === "telegram" ? "Telegram" : "Inbox"}
              </span>
            </div>
            <p class="trigger-summary">{trigger.summary}</p>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
</section>
{/if}

<style>
  .alerts-stage {
    max-width: 900px;
    margin: 0 auto;
    padding: 18px 0 48px;
  }

  .kicker {
    margin: 0 0 12px;
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10.5px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }

  .alerts-title {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: clamp(28px, 4.4vw, 44px);
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.04;
  }

  .alerts-lede {
    max-width: 68ch;
    margin: 14px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 14px;
    line-height: 1.6;
  }

  .alerts-compose {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 22px;
    padding: 14px 16px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 14px;
    background: var(--rtk-panel, #11161c);
  }

  .alerts-label {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9.5px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .alert-textarea {
    width: 100%;
    min-height: 58px;
    padding: 10px 12px;
    resize: vertical;
    border: 1px solid var(--rtk-border-strong, #313c4a);
    border-radius: 10px;
    outline: none;
    background: var(--rtk-bg, #0b0e11);
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-font, ui-sans-serif, system-ui, sans-serif);
    font-size: 13.5px;
    line-height: 1.5;
  }

  .alert-textarea:focus {
    border-color: rgba(212, 175, 55, 0.55);
  }

  .alert-textarea::placeholder {
    color: var(--rtk-faint, #7f8a99);
  }

  .alert-textarea:disabled {
    opacity: 0.6;
  }

  .alerts-compose-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 12px;
    align-items: center;
  }

  .compose-hint {
    margin-left: auto;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
  }

  .alerts-examples {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }

  .example-chip {
    padding: 5px 10px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    background: transparent;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
  }

  .example-chip:hover:not(:disabled) {
    border-color: rgba(212, 175, 55, 0.45);
    color: var(--rtk-text, #e6e9ee);
  }

  .example-chip:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .ask-button {
    flex: none;
    padding: 10px 16px;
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

  .ghost {
    padding: 6px 11px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    background: transparent;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
    cursor: pointer;
  }

  .ghost:hover:not(:disabled) {
    border-color: var(--rtk-border-strong, #313c4a);
    color: var(--rtk-text, #e6e9ee);
  }

  .ghost.danger:hover:not(:disabled) {
    border-color: rgba(248, 81, 73, 0.5);
    color: var(--rtk-down, #f85149);
  }

  .ghost:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .alerts-error {
    margin: 0;
    color: var(--rtk-down, #f85149);
    font-size: 12px;
    line-height: 1.5;
  }

  .alerts-notice {
    margin: 12px 0 0;
    padding: 10px 12px;
    border: 1px solid rgba(63, 185, 80, 0.4);
    border-radius: 10px;
    background: rgba(63, 185, 80, 0.08);
    color: var(--rtk-text, #e6e9ee);
    font-size: 12.5px;
    line-height: 1.5;
  }

  .confirm-card {
    margin-top: 14px;
    padding: 14px 16px;
    border: 1px solid rgba(212, 175, 55, 0.45);
    border-radius: 14px;
    background: rgba(212, 175, 55, 0.06);
  }

  .confirm-head .kicker {
    display: block;
    margin-bottom: 5px;
    font-size: 9.5px;
  }

  .confirm-head h3 {
    margin: 0 0 10px;
    color: var(--rtk-text, #e6e9ee);
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }

  .confirm-conditions {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 0 0 10px;
    padding-left: 18px;
    color: var(--rtk-text, #e6e9ee);
    font-size: 12px;
  }

  .confirm-conditions code {
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 11.5px;
    overflow-wrap: anywhere;
  }

  .confirm-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    align-items: baseline;
    color: var(--rtk-muted, #8b95a3);
    font-size: 11.5px;
  }

  .confirm-meta strong {
    color: var(--rtk-text, #e6e9ee);
    font-weight: 600;
  }

  .confirm-source {
    flex-basis: 100%;
    color: var(--rtk-faint, #7f8a99);
    font-style: italic;
    overflow-wrap: anywhere;
  }

  .confirm-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 10px;
    align-items: center;
    margin-top: 12px;
  }

  .confirm-actions .ask-button {
    padding: 8px 14px;
    font-size: 12px;
  }

  .alerts-board {
    margin-top: 28px;
  }

  .alerts-section-head {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 12px;
    align-items: flex-end;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .alerts-section-head h2 {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.01em;
  }

  .count {
    margin-left: 4px;
    padding: 1px 7px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    color: var(--rtk-accent, #d4af37);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    font-weight: 500;
  }

  .section-note {
    display: block;
    margin-top: 3px;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
  }

  .section-foot {
    margin: 8px 0 0;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
  }

  .alerts-empty {
    margin: 0;
    padding: 14px 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 12.5px;
    line-height: 1.5;
  }

  .alert-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .alert-card {
    padding: 12px 14px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 12px;
    background: var(--rtk-panel, #11161c);
  }

  .alert-card.is-paused {
    opacity: 0.62;
  }

  .alert-card-head {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: center;
    justify-content: space-between;
  }

  .alert-card-head h3 {
    margin: 0;
    color: var(--rtk-text, #e6e9ee);
    font-size: 13.5px;
    font-weight: 600;
  }

  .status-pill {
    padding: 2px 9px;
    border-radius: 999px;
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9.5px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .status-pill[data-status="active"] {
    background: rgba(63, 185, 80, 0.14);
    color: var(--rtk-up, #3fb950);
  }

  .status-pill[data-status="paused"] {
    background: var(--rtk-panel-3, #1c242e);
    color: var(--rtk-muted, #8b95a3);
  }

  .alert-rule {
    margin: 8px 0 4px;
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 11.5px;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }

  .alert-meta {
    margin: 0;
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
    line-height: 1.5;
  }

  .alert-actions {
    display: flex;
    gap: 6px;
    margin-top: 10px;
  }

  .alert-actions .ghost {
    padding: 4px 10px;
    font-size: 10.5px;
  }

  .trigger-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .trigger-card {
    padding: 10px 12px;
    border-left: 2px solid var(--rtk-accent, #d4af37);
    border-radius: 0 10px 10px 0;
    background: var(--rtk-panel, #11161c);
  }

  .trigger-head {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    align-items: baseline;
  }

  .trigger-head strong {
    color: var(--rtk-text, #e6e9ee);
    font-size: 12.5px;
  }

  .trigger-time {
    color: var(--rtk-faint, #7f8a99);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 10px;
  }

  .trigger-channel {
    padding: 1px 7px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 999px;
    color: var(--rtk-muted, #8b95a3);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 9px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .trigger-summary {
    margin: 5px 0 0;
    color: var(--rtk-muted, #8b95a3);
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .auth-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 520px;
    margin-top: 24px;
    padding: 14px 16px;
    border: 1px solid var(--rtk-border, #232b35);
    border-radius: 14px;
    background: var(--rtk-panel, #11161c);
  }

  .auth-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .auth-input {
    flex: 1 1 200px;
    min-width: 0;
    padding: 9px 12px;
    border: 1px solid var(--rtk-border-strong, #313c4a);
    border-radius: 10px;
    outline: none;
    background: var(--rtk-bg, #0b0e11);
    color: var(--rtk-text, #e6e9ee);
    font-family: var(--rtk-mono, ui-monospace, SFMono-Regular, monospace);
    font-size: 12px;
  }

  .auth-input:focus {
    border-color: rgba(212, 175, 55, 0.55);
  }

  @media (max-width: 680px) {
    .alerts-stage {
      padding-top: 14px;
    }

    .alerts-compose {
      padding: 12px;
    }

    .compose-hint {
      display: none;
    }

    .confirm-card {
      padding: 12px;
    }
  }
</style>
