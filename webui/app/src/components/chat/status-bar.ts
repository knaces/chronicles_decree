import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { meterText } from "../../state/context";
import { shortCompressorModel } from "../../state/compressor";

// Shared status readout: one metric per line, sized for the activity rail.
export class StatusBar extends LitElement {
  static properties = {
    _text: { state: true },
    _lines: { state: true },
    _ctx: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 11.5px;
        color: var(--muted);
        padding: 6px 8px;
        min-width: 0;
      }
      .ctx {
        align-self: flex-start;
        background: none;
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
        padding: 1px 8px;
        font-size: var(--font-hint);
        color: var(--muted);
        white-space: nowrap;
        margin-bottom: 2px;
      }
      .ctx:hover {
        border-color: var(--accent);
        color: var(--accent);
      }
      .line {
        overflow-wrap: anywhere;
        line-height: 1.35;
      }
    `,
  ];

  declare _text: string;
  declare _lines: string[];
  declare _ctx: string;
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
    // Low-frequency refresh for values whose source has no store event.
    this.timer = setInterval(() => this.sync(), 5000);
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    super.disconnectedCallback();
  }

  private sync(): void {
    this._ctx = meterText(store.context);
    const lines: string[] = [];
    lines.push(store.activeChatId ? `chat ${store.activeChatId}` : "no chat");
    lines.push(store.generation.streaming ? "streaming" : "idle");
    const pending = store.queue.filter((q) => q.state === "pending").length;
    if (pending) lines.push(`${pending} queued`);
    const jobs = Object.values(store.partyJobs);
    const generating = jobs.filter((j) => j.state === "generating").length;
    const failed = jobs.filter((j) => j.state === "error").length;
    if (generating) lines.push(`party: generating ${generating}`);
    else if (jobs.length) lines.push("party: done");
    if (failed) lines.push(`party: ${failed} error`);
    const dirty = Object.values(store.drafts).filter((d) => d.dirty && d.total > 0).length;
    if (dirty) lines.push(`${dirty} swipe(s) unsaved`);
    lines.push(store.networkOnline ? "net: online" : "net: offline");
    if (!store.connectionChecks) lines.push("checks: off");
    else {
      if (store.serverHealth !== "unknown") lines.push(`server: ${store.serverHealth}`);
      if (store.apiHealthChecking) lines.push("api: checking");
      else if (!store.chatInfo?.connection_id) lines.push("api: not set");
      else if (!store.apiHealth) lines.push("api: unknown");
      else if (store.apiHealth.ok) lines.push(`api: ok ${store.apiHealth.latency_ms}ms`);
      else if (store.apiHealth.reachable) lines.push(`api: error ${store.apiHealth.status ?? ""}`.trim());
      else lines.push("api: unreachable");
    }
    lines.push(this.compressorText());
    this._lines = lines;
    this._text = lines.join(" · ");
  }

  /**
   * Compression readout: off, loading model, ready (+backlog), working, error,
   * plus the session model fallback when one is active (D-057).
   */
  private compressorText(): string {
    const fallback = store.compressorFallback
      ? ` (fallback ${shortCompressorModel(store.compressorFallback.model)})`
      : "";
    switch (store.compressorStatus) {
      case "loading":
        return store.compressorProgress > 0
          ? `compress: loading ${Math.round(store.compressorProgress * 100)}%${fallback}`
          : `compress: loading model${fallback}`;
      case "working":
        return store.compressorBacklog > 0
          ? `compress: working (${store.compressorBacklog} left)${fallback}`
          : `compress: working${fallback}`;
      case "ready":
        return store.compressorBacklog > 0
          ? `compress: ready (${store.compressorBacklog} queued)${fallback}`
          : `compress: ready${fallback}`;
      case "unavailable":
        return "compress: unavailable";
      case "error":
        return "compress: error";
      default:
        return "compress: off";
    }
  }

  render() {
    return html`
      ${this._ctx
        ? html`<button
            class="ctx"
            title="Context window (opens the inspector)"
            @click=${() => this.dispatchEvent(new CustomEvent("open-context", { bubbles: true, composed: true }))}
          >${this._ctx}</button>`
        : null}
      ${(this._lines ?? []).map((line) => html`<div class="line">${line}</div>`)}
    `;
  }
}

customElements.define("status-bar", StatusBar);
