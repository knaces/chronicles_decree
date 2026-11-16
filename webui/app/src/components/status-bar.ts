import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { meterText } from "../state/context";

// Shared status readout.
export class StatusBar extends LitElement {
  static properties = {
    _text: { state: true },
    _ctx: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        gap: 8px;
        align-items: center;
        font-size: 12px;
        color: var(--muted);
        padding: 4px 8px;
      }
      .ctx {
        background: none;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 1px 8px;
        font-size: 11px;
        color: var(--muted);
        white-space: nowrap;
      }
      .ctx:hover {
        border-color: var(--accent);
        color: var(--accent);
      }
    `,
  ];

  declare _text: string;
  declare _ctx: string;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.sync());
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._ctx = meterText(store.context);
    const parts: string[] = [];
    parts.push(store.activeChatId ? `chat ${store.activeChatId}` : "no chat");
    parts.push(store.generation.streaming ? "streaming" : "idle");
    const pending = store.queue.filter((q) => q.state === "pending").length;
    if (pending) parts.push(`${pending} queued`);
    const jobs = Object.values(store.partyJobs);
    const generating = jobs.filter((j) => j.state === "generating").length;
    const failed = jobs.filter((j) => j.state === "error").length;
    if (generating) parts.push(`party: generating ${generating}`);
    else if (jobs.length) parts.push("party: done");
    if (failed) parts.push(`party: ${failed} error`);
    const dirty = Object.values(store.drafts).filter((d) => d.dirty && d.total > 0).length;
    if (dirty) parts.push(`${dirty} swipe(s) unsaved`);
    parts.push(store.networkOnline ? "net: online" : "net: offline");
    if (!store.connectionChecks) parts.push("checks: off");
    else {
      if (store.serverHealth !== "unknown") parts.push(`server: ${store.serverHealth}`);
      if (store.apiHealthChecking) parts.push("api: checking");
      else if (!store.chatInfo?.connection_id) parts.push("api: not set");
      else if (!store.apiHealth) parts.push("api: unknown");
      else if (store.apiHealth.ok) parts.push(`api: ok ${store.apiHealth.latency_ms}ms`);
      else if (store.apiHealth.reachable) parts.push(`api: error ${store.apiHealth.status ?? ""}`.trim());
      else parts.push("api: unreachable");
    }
    parts.push(this.compressorText());
    this._text = parts.join(" · ");
  }

  /** Compression readout: off, loading model, ready (+backlog), working, error. */
  private compressorText(): string {
    switch (store.compressorStatus) {
      case "loading":
        return "compress: loading model";
      case "working":
        return store.compressorBacklog > 0
          ? `compress: working (${store.compressorBacklog} left)`
          : "compress: working";
      case "ready":
        return store.compressorBacklog > 0
          ? `compress: ready (${store.compressorBacklog} queued)`
          : "compress: ready";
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
      <span>${this._text}</span>
    `;
  }
}

customElements.define("status-bar", StatusBar);