import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store, mergeTurns } from "../state/store";
import { reasoningOf } from "../state/turn-meta";
import type { ChatTurn } from "../api/types";
import "./virtual-scroller";
import "./rich-text";
import type { VirtualScroller } from "./virtual-scroller";

// Read-only older/filtered history. Pulls independent windows from the
// server; the main chat keeps its own fixed newest window.
export class HistoryBrowser extends LitElement {
  static properties = {
    _turns: { state: true },
    _role: { state: true },
    _member: { state: true },
    _origin: { state: true },
    _query: { state: true },
    _hasMore: { state: true },
    _loading: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 58;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        gap: 6px;
        align-items: center;
        padding: 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      header .spacer {
        flex: 1;
      }
      .filters {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        font-size: 12px;
      }
      .filters label {
        display: grid;
        gap: 1px;
        font-size: 11px;
        color: var(--muted);
      }
      .filters input,
      .filters select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 2px 5px;
      }
      .filters .q {
        flex: 1;
        min-width: 160px;
      }
      virtual-scroller {
        flex: 1;
        min-height: 0;
      }
      .turn {
        padding: 6px 8px;
        margin: 4px 8px;
        border-left: 3px solid var(--border);
      }
      .turn.user {
        border-left-color: var(--accent);
      }
      .turn.assistant {
        border-left-color: #6fbf73;
      }
      .turn.system {
        border-left-color: var(--muted);
        color: var(--muted);
      }
      .turn.party {
        border-left-color: #c58b3e;
      }
      .turn.universe {
        border-left-color: #6f86bf;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        font-size: 11px;
        color: var(--muted);
      }
      .meta .spacer {
        flex: 1;
      }
      .turn-line {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        min-width: 0;
      }
      .turn-line .turn-text {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .turn-line .badge {
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 6px;
        font-size: 10px;
        color: var(--muted);
      }
      .turn-line button {
        flex: 0 0 auto;
        margin-left: auto;
        padding: 0 6px;
        line-height: 16px;
        font-size: 12px;
      }
      .text {
        white-space: pre-wrap;
        margin: 2px 0;
        max-height: 220px;
        overflow: auto;
      }
      .thinking {
        margin: 2px 0 4px;
        border: 1px dashed var(--border);
        border-radius: 6px;
        padding: 2px 6px;
        font-size: 11px;
        color: var(--muted);
      }
      .thinking summary {
        cursor: pointer;
      }
      .thinking-text {
        white-space: pre-wrap;
        margin-top: 4px;
        max-height: 160px;
        overflow: auto;
        font-style: italic;
      }
      .empty {
        padding: 18px;
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        padding: 6px 8px;
      }
    `,
  ];

  declare _turns: ChatTurn[];
  declare _role: string;
  declare _member: string;
  declare _origin: string;
  declare _query: string;
  declare _hasMore: boolean;
  declare _loading: boolean;
  declare _error: string;

  private seq = 0;
  private queryTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this._turns = [];
    this._role = "all";
    this._member = "all";
    this._origin = "all";
    this._query = "";
    this._hasMore = false;
    this._loading = false;
    this._error = "";
    this.applyDefaultFilter();
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.loadNewest();
  }

  disconnectedCallback(): void {
    if (this.queryTimer) clearTimeout(this.queryTimer);
    super.disconnectedCallback();
  }

  private applyDefaultFilter(): void {
    const filter = store.effectiveHistoryConfig().default_filter;
    if (filter === "user" || filter === "assistant") {
      this._role = filter;
    } else if (filter === "party" || filter === "universe") {
      this._origin = filter;
    }
  }

  private query(): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    if (this._role !== "all") out.role = this._role;
    if (this._member !== "all") out.member = this._member;
    if (this._origin !== "all") out.origin = this._origin;
    if (this._query.trim()) out.q = this._query.trim();
    return out;
  }

  private async loadNewest(): Promise<void> {
    const chatId = store.activeChatId;
    if (chatId === null) return;
    const seq = ++this.seq;
    this._loading = true;
    this._error = "";
    try {
      const res = await api.chats.turns(chatId, {
        ...this.query(),
        limit: store.effectiveHistoryConfig().older_turns,
      });
      if (seq !== this.seq || store.activeChatId !== chatId) return;
      this._turns = res.turns;
      this._hasMore = res.has_more;
      this._loading = false;
      await this.updateComplete;
      const scroller = this.scroller();
      await scroller?.updateComplete;
      scroller?.scrollToBottom();
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async loadOlder(): Promise<void> {
    const chatId = store.activeChatId;
    if (chatId === null || this._loading || !this._hasMore || this._turns.length === 0) return;
    const seq = this.seq;
    this._loading = true;
    try {
      const res = await api.chats.turns(chatId, {
        ...this.query(),
        before: this._turns[0].position,
        limit: store.effectiveHistoryConfig().older_turns,
      });
      if (seq !== this.seq || store.activeChatId !== chatId) return;
      this._turns = mergeTurns(this._turns, res.turns);
      this._hasMore = res.has_more;
      this._loading = false;
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private scroller(): VirtualScroller<ChatTurn> | null {
    return this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<ChatTurn> | null;
  }

  private onFilterChange(): void {
    if (this.queryTimer) clearTimeout(this.queryTimer);
    this.queryTimer = setTimeout(() => void this.loadNewest(), 200);
  }

  private jump(turn: ChatTurn): void {
    this.dispatchEvent(
      new CustomEvent("jump-to-turn", {
        detail: turn,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderTurn = (turn: ChatTurn) => {
    const owner = turn.member === null
      ? (turn.role === "assistant" ? "Universe" : turn.role === "user" ? "User" : "System")
      : store.memberName(turn.member);
    const reasoning = reasoningOf(turn.meta);
    return html`
      <div class="turn ${turn.role} ${turn.origin ?? ""}" title=${turn.summary ?? ""}>
        <div class="turn-line">
          <span class="turn-text">
            <span>#${turn.id}</span><span>: </span><span>${owner}</span><span> - </span><span>${new Date(turn.ts * 1000).toLocaleString()}</span>${turn.origin ? html`<span class="badge">${turn.origin}</span>` : null}${turn.compressed ? html`<span class="badge">compressed</span>` : null}
          </span>
          <button title="Jump to this turn in history" @click=${() => this.jump(turn)}>↗</button>
        </div>
        ${turn.summary ? html`<div class="meta">${turn.summary}</div>` : null}
        ${reasoning
          ? html`<details class="thinking">
              <summary>thinking · ${reasoning.length} chars</summary>
              <div class="thinking-text">${reasoning}</div>
            </details>`
          : null}
        <div class="text"><rich-text .text=${turn.text}></rich-text></div>
      </div>
    `;
  };

  render() {
    const members = store.partyRoster.map((m) => ({
      value: String(m.id),
      label: store.memberName(m.id),
    }));
    return html`
      <header>
        <strong>History browser</strong>
        <span class="meta">${this._turns.length} loaded${this._hasMore ? " · older available" : ""}</span>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <div class="filters">
        <label>Role
          <select .value=${this._role} @change=${(e: Event) => {
            this._role = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="user">user</option>
            <option value="assistant">assistant</option>
            <option value="system">system</option>
          </select>
        </label>
        <label>Member
          <select .value=${this._member} @change=${(e: Event) => {
            this._member = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="none">internal</option>
            ${members.map((m) => html`<option value=${m.value}>${m.label}</option>`)}
          </select>
        </label>
        <label>Origin
          <select .value=${this._origin} @change=${(e: Event) => {
            this._origin = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="normal">normal</option>
            <option value="party">party</option>
            <option value="universe">universe</option>
          </select>
        </label>
        <label class="q">Search
          <input
            type="search"
            placeholder="text contains…"
            .value=${this._query}
            @input=${(e: Event) => {
              this._query = (e.target as HTMLInputElement).value;
              this.onFilterChange();
            }}
          />
        </label>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._turns.length === 0 && !this._loading
        ? html`<div class="empty">No turns match these filters.</div>`
        : html`<virtual-scroller
            .items=${this._turns}
            .itemSize=${140}
            .numToleratedItems=${6}
            .loading=${this._loading}
            .lazy=${this._hasMore}
            .loaderPosition=${"start"}
            .renderItem=${this.renderTurn}
            @lazy-load=${() => void this.loadOlder()}
          ></virtual-scroller>`}
    `;
  }
}

customElements.define("history-browser", HistoryBrowser);
