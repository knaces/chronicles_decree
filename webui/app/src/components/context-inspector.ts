import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import {
  contextMetrics,
  formatTokens,
  groupContext,
  CONTEXT_SECTIONS,
  type ContextSectionGroup,
} from "../state/context";
import type { ContextBlock } from "../api/types";

// Read-only view of the stitched context window: what is baked, what is
// compressed, what is volatile, and how close the next rebuild is.
export class ContextInspector extends LitElement {
  static properties = {
    _open: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        gap: 8px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 10px 12px;
        max-height: 92vh;
        overflow: auto;
        font-size: 12px;
      }
      :host(.plain) {
        max-height: none;
        border: none;
        border-radius: 0;
      }
      header {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: 15px;
      }
      .spacer {
        flex: 1;
      }
      .meter {
        display: grid;
        gap: 4px;
      }
      .bar {
        height: 8px;
        border-radius: 999px;
        background: var(--bg);
        border: 1px solid var(--border);
        overflow: hidden;
      }
      .bar > span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      .facts {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        color: var(--muted);
        font-size: 11px;
      }
      .section {
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
      }
      .section-head {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 4px 8px;
        background: var(--bg);
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      .row {
        display: grid;
        grid-template-columns: auto 1fr auto;
        gap: 8px;
        align-items: start;
        padding: 5px 8px;
        border-top: 1px solid var(--border);
        cursor: pointer;
      }
      .row:hover {
        background: rgba(124, 156, 255, 0.05);
      }
      .chip {
        font-size: 10px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
        color: var(--muted);
        white-space: nowrap;
      }
      .chip.compressed {
        border-color: var(--accent);
        color: var(--accent);
      }
      .main {
        min-width: 0;
      }
      .title {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .text {
        color: var(--muted);
        white-space: pre-wrap;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .text.open {
        -webkit-line-clamp: unset;
        max-height: 240px;
        overflow: auto;
      }
      .tokens {
        color: var(--muted);
        font-size: 11px;
        white-space: nowrap;
      }
      .empty {
        color: var(--muted);
        padding: 10px 2px;
      }
    `,
  ];

  declare _open: Record<number, boolean>;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this._open = {};
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = store.subscribe(() => this.requestUpdate());
    if (!store.context) void this.refresh();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private async refresh(): Promise<void> {
    this._busy = true;
    try {
      await store.refreshContext();
    } finally {
      this._busy = false;
    }
  }

  private toggle(index: number): void {
    this._open = { ...this._open, [index]: !this._open[index] };
  }

  private popOut(): void {
    this.dispatchEvent(new CustomEvent("open-context-window", { bubbles: true, composed: true }));
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  render() {
    const payload = store.context;
    const metrics = contextMetrics(payload);
    const groups = groupContext(payload);
    return html`
      <header>
        <h3>Context</h3>
        <span class="muted">${store.chatInfo ? `${store.chatInfo.universe}${store.chatInfo.scenario ? " / " + store.chatInfo.scenario : ""}` : "no chat"}</span>
        <span class="spacer"></span>
        <button ?disabled=${this._busy || store.activeChatId === null} @click=${this.refresh}>refresh</button>
        <button title="Open in a child window" @click=${this.popOut}>pop out</button>
        <button @click=${this.close}>close</button>
      </header>
      ${payload
        ? html`
            <div class="meter">
              <div class="bar"><span style=${`width:${metrics.percent}%`}></span></div>
              <div class="facts">
                <span>${formatTokens(metrics.used)} / ${formatTokens(metrics.max)} tokens (${metrics.percent}%)</span>
                <span>rebuild in ${metrics.rebuildIn} turn(s) of ${payload.rebuild_turns}</span>
                <span>compressed turns: ${metrics.compressedTurns}</span>
                <span>summary head: ${formatTokens(metrics.summaryTokens)} tokens</span>
              </div>
            </div>
            ${groups.length
              ? groups.map((group) => this.renderSection(group))
              : html`<div class="empty">The context window is empty.</div>`}
            <div class="facts">
              <span>Pulling the context can rebuild the window, exactly like the next reply would.</span>
            </div>
          `
        : html`<div class="empty">No context yet${store.activeChatId === null ? "." : " — refresh to pull it."}</div>`}
    `;
  }

  private renderSection(group: ContextSectionGroup) {
    return html`
      <div class="section">
        <div class="section-head">
          <span>${group.section}</span>
          <span class="spacer"></span>
          <span>${group.blocks.length} block(s) · ${formatTokens(group.tokens)} tok</span>
        </div>
        ${group.blocks.map((block) => this.renderBlock(block, group))}
      </div>
    `;
  }

  private renderBlock(block: ContextBlock, group: ContextSectionGroup) {
    const index = CONTEXT_SECTIONS.indexOf(group.section) * 1000 + group.blocks.indexOf(block);
    const open = !!this._open[index];
    const meta: string[] = [];
    if (block.name) meta.push(block.name);
    if (block.role) meta.push(block.role);
    if (block.member !== null && block.member !== undefined) meta.push(`member ${block.member}`);
    if (block.turn_id) meta.push(`turn ${block.turn_id}`);
    return html`
      <div class="row" @click=${() => this.toggle(index)}>
        <span class="chip ${block.compressed ? "compressed" : ""}">${block.compressed ? `${block.source} · compressed` : block.source}</span>
        <div class="main">
          <div class="title">${meta.join(" · ")}</div>
          <div class="text ${open ? "open" : ""}">${block.text}</div>
        </div>
        <span class="tokens">${block.tokens} tok</span>
      </div>
    `;
  }
}

customElements.define("context-inspector", ContextInspector);
