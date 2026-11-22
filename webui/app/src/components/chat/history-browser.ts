import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { store, mergeTurns } from "../../state/store";
import { openWindowFor } from "../../router";
import type { ChatTurn } from "../../api/types";
import "../ui/virtual-scroller";
import "./chat-turn-row";
import type { VirtualScroller } from "../ui/virtual-scroller";
import { errorMessage } from "../../api/errors";

// Read-only older/filtered history. Pulls independent windows from the
// server; the main chat keeps its own fixed newest window.
export class HistoryBrowser extends LitElement {
  static properties = {
    focusTurnId: { type: Number },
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
        padding: var(--space-2);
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
        font-size: var(--font-label);
      }
      .filters label {
        display: grid;
        gap: 1px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .filters input,
      .filters select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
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
      .meta {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
        align-items: center;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .meta .spacer {
        flex: 1;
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
  declare focusTurnId: number;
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
    this.focusTurnId = 0;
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
        focus: this.focusTurnId > 0 ? this.focusTurnId : undefined,
        limit: store.effectiveHistoryConfig().older_turns,
      });
      if (seq !== this.seq || store.activeChatId !== chatId) return;
      this._turns = res.turns;
      this._hasMore = res.has_more;
      this._loading = false;
      await this.updateComplete;
      const scroller = this.scroller();
      await scroller?.updateComplete;
      const focusIndex =
        this.focusTurnId > 0 ? this._turns.findIndex((turn) => turn.id === this.focusTurnId) : -1;
      if (focusIndex >= 0) scroller?.scrollToIndex(focusIndex);
      else scroller?.scrollToBottom();
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = errorMessage(err);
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
      this._error = errorMessage(err);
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

  private openSearch(): void {
    this.dispatchEvent(
      new CustomEvent("open-history-search", {
        detail: { chatId: store.activeChatId ?? 0, query: this._query.trim() },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openTurnDetail(turn: ChatTurn): void {
    if (!store.activeChatId) return;
    openWindowFor("turn-detail", store.activeChatId, null, { turn: String(turn.id) });
  }

  private renderTurn = (turn: ChatTurn) => html`
    <chat-turn-row
      browser
      .turn=${turn}
      .focused=${turn.id === this.focusTurnId}
      @jump-turn=${(e: CustomEvent<ChatTurn>) => this.jump(e.detail)}
      @open-turn-detail=${(e: CustomEvent<ChatTurn>) => this.openTurnDetail(e.detail)}
    ></chat-turn-row>
  `;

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
        <label>Role <ui-help label="role filter" text="Filter by API role (user/assistant/system)."></ui-help>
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
        <label>Member <ui-help label="member filter" text="Filter by party member id; 0 is the user row."></ui-help>
          <select .value=${this._member} @change=${(e: Event) => {
            this._member = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="none">internal</option>
            ${members.map((m) => html`<option value=${m.value}>${m.label}</option>`)}
          </select>
        </label>
        <label>Origin <ui-help label="origin filter" text="Filter by turn origin: normal, party, universe, greeting."></ui-help>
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
        <button type="button" title="ranked search across chats" @click=${this.openSearch}>
          full-text search
        </button>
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
