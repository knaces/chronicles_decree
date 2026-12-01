import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { store, mergeTurns } from "../../state/store";
import { openWindowFor } from "../../router";
import type { ChatTurn, SearchHit } from "../../api/types";
import "../ui/ui-virtual-scroller";
import "../ui/ui-picker";
import type { PickerChangeDetail } from "../ui/ui-picker";
import "./chat-turn-row";
import type { VirtualScroller } from "../ui/ui-virtual-scroller";
import { errorMessage } from "../../api/errors";
import { formatDateTime } from "../../state/format";

type BrowserItem = ChatTurn | SearchHit;

const SEARCH_PAGE = 20;

// Read-only older/filtered history and ranked full-text search in one surface:
// an empty query browses history windows; a query switches the same scroller to
// search hits. The main chat keeps its own fixed newest window.
export class HistoryBrowser extends LitElement {
  static properties = {
    focusTurnId: { type: Number },
    initialSearch: { type: Boolean },
    initialScope: { type: String },
    _turns: { state: true },
    _hits: { state: true },
    _role: { state: true },
    _member: { state: true },
    _origin: { state: true },
    _query: { state: true },
    _scope: { state: true },
    _hasMore: { state: true },
    _loading: { state: true },
    _error: { state: true },
    _searched: { state: true },
    _truncated: { state: true },
    _chatsSearched: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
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
      .filters {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: end;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        font-size: var(--font-label);
      }
      .filters .field {
        min-width: 0;
      }
      .filters ui-picker {
        min-width: 130px;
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
        min-width: 200px;
      }
      .scope-toggle {
        flex: 0 0 auto;
        padding: 3px 9px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        font-size: var(--font-hint);
        color: var(--muted);
        white-space: nowrap;
      }
      .scope-toggle[aria-pressed="true"] {
        background: var(--accent-soft);
        border-color: var(--accent);
        color: var(--accent);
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
      .empty {
        padding: 18px;
        color: var(--muted);
        font-size: var(--font-label);
      }
      .error {
        padding: 6px 8px;
        font-size: var(--font-label);
      }
      .hit {
        display: grid;
        gap: 2px;
        width: 100%;
        height: 100%;
        text-align: left;
        padding: 6px 8px;
        background: transparent;
        border: 0;
        border-bottom: 1px solid var(--border);
        border-radius: 0;
        color: inherit;
        cursor: pointer;
        align-content: center;
      }
      .hit:hover {
        background: rgba(124, 156, 255, 0.05);
      }
      .hit .line {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        flex-wrap: wrap;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .hit .chat {
        font-weight: 600;
        color: var(--text);
      }
      .hit .snippet {
        font-size: var(--font-body);
        overflow-wrap: anywhere;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .hit mark {
        background: var(--accent-soft);
        color: var(--accent);
        border-radius: 2px;
        padding: 0 1px;
      }
      .more {
        display: flex;
        justify-content: center;
        padding: 6px;
        border-top: 1px solid var(--border);
        background: var(--panel);
      }
      @media (max-width: 640px) {
        .filters .q {
          min-width: 100%;
        }
      }
    `,
  ];

  declare _turns: ChatTurn[];
  declare _hits: SearchHit[];
  declare focusTurnId: number;
  declare initialSearch: boolean;
  declare initialScope: string;
  declare _role: string;
  declare _member: string;
  declare _origin: string;
  declare _query: string;
  declare _scope: "chat" | "profile";
  declare _hasMore: boolean;
  declare _loading: boolean;
  declare _error: string;
  declare _searched: boolean;
  declare _truncated: boolean;
  declare _chatsSearched: number;

  private seq = 0;
  private queryTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this._turns = [];
    this._hits = [];
    this.focusTurnId = 0;
    this.initialSearch = false;
    this.initialScope = "";
    this._role = "all";
    this._member = "all";
    this._origin = "all";
    this._query = "";
    this._scope = "chat";
    this._hasMore = false;
    this._loading = false;
    this._error = "";
    this._searched = false;
    this._truncated = false;
    this._chatsSearched = 0;
    this.applyDefaultFilter();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._scope =
      this.initialScope === "profile" || this.initialScope === "chat"
        ? this.initialScope
        : store.activeChatId !== null
          ? "chat"
          : "profile";
    if (this._scope === "chat" && store.activeChatId !== null) void this.loadNewest();
    if (this.initialSearch) {
      void this.updateComplete.then(() => this.searchInput()?.focus());
    }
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

  private searching(): boolean {
    return this._query.trim() !== "";
  }

  private historyQuery(): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    if (this._role !== "all") out.role = this._role;
    if (this._member !== "all") out.member = this._member;
    if (this._origin !== "all") out.origin = this._origin;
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
        ...this.historyQuery(),
        focus: this.focusTurnId > 0 ? this.focusTurnId : undefined,
        limit: store.effectiveHistoryConfig().older_turns,
      });
      if (seq !== this.seq || store.activeChatId !== chatId) return;
      this._turns = res.turns;
      this._hits = [];
      this._hasMore = res.has_more;
      this._loading = false;
      await this.updateComplete;
      const scroller = this.scroller();
      await scroller?.updateComplete;
      const focusIndex =
        this.focusTurnId > 0 ? this._turns.findIndex((turn) => turn.id === this.focusTurnId) : -1;
      if (focusIndex >= 0) scroller?.scrollToIndexCentered(focusIndex);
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
        ...this.historyQuery(),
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

  private async runSearch(append = false): Promise<void> {
    const text = this._query.trim();
    if (!text) {
      this._hits = [];
      this._searched = false;
      if (this._scope === "chat") void this.loadNewest();
      return;
    }
    const chatId = store.activeChatId;
    if (this._scope === "chat" && chatId === null) return;
    const seq = ++this.seq;
    this._loading = true;
    this._error = "";
    try {
      const res = await api.search({
        q: text,
        scope: this._scope,
        chat: this._scope === "chat" ? chatId ?? undefined : undefined,
        role: this._role === "all" ? undefined : this._role,
        member: this._scope === "chat" && this._member !== "all" ? this._member : undefined,
        origin: this._origin === "all" ? undefined : this._origin,
        limit: SEARCH_PAGE,
        offset: append ? this._hits.length : 0,
      });
      if (seq !== this.seq) return;
      this._hits = append ? [...this._hits, ...res.hits] : res.hits;
      this._searched = true;
      this._truncated = res.truncated;
      this._chatsSearched = res.chats_searched;
      this._loading = false;
      await this.updateComplete;
      if (!append) this.scroller()?.scrollToIndex(0);
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = errorMessage(err);
    }
  }

  private scroller(): VirtualScroller<BrowserItem> | null {
    return this.renderRoot.querySelector("virtual-scroller") as VirtualScroller<BrowserItem> | null;
  }

  private searchInput(): HTMLInputElement | null {
    return this.renderRoot.querySelector(".q input") as HTMLInputElement | null;
  }

  private onQueryChange(): void {
    if (this.queryTimer) clearTimeout(this.queryTimer);
    this.queryTimer = setTimeout(() => {
      if (this.searching()) void this.runSearch();
      else if (this._scope === "chat") void this.loadNewest();
      else {
        this._hits = [];
        this._searched = false;
      }
    }, 250);
  }

  private onFilterChange(): void {
    if (this.queryTimer) clearTimeout(this.queryTimer);
    this.queryTimer = setTimeout(() => {
      if (this.searching()) void this.runSearch();
      else void this.loadNewest();
    }, 200);
  }

  private setScope(scope: "chat" | "profile"): void {
    if (scope === this._scope) return;
    this._scope = scope;
    if (scope === "profile") this._member = "all";
    if (this.searching()) void this.runSearch();
    else if (scope === "chat") void this.loadNewest();
    else {
      this._hits = [];
      this._searched = false;
    }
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

  private openHit(hit: SearchHit): void {
    if (hit.chat_id === store.activeChatId) {
      this._query = "";
      this._hits = [];
      this._searched = false;
      this._scope = "chat";
      this.focusTurnId = hit.turn_id;
      void this.loadNewest();
      return;
    }
    this.dispatchEvent(
      new CustomEvent("search-jump", {
        detail: { chatId: hit.chat_id, turnId: hit.turn_id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openTurnDetail(turn: ChatTurn): void {
    if (!store.activeChatId) return;
    openWindowFor("turn-detail", store.activeChatId, null, { turn: String(turn.id) });
  }

  private isHit(item: BrowserItem): item is SearchHit {
    return (item as SearchHit).turn_id !== undefined;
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

  private renderHit = (hit: SearchHit) => html`
    <button class="hit" type="button" @click=${() => this.openHit(hit)}>
      <span class="line">
        ${this._scope === "profile" ? html`<span class="chat">${hit.chat_name}</span>` : null}
        <span>${hit.owner || "System"}</span>
        <span>${hit.role}</span>
        ${hit.origin ? html`<span class="badge">${hit.origin}</span>` : null}
        <span class="spacer"></span>
        <span>${this.formatTime(hit.created_at)}</span>
      </span>
      <span class="snippet">${this.renderSnippet(hit)}</span>
    </button>
  `;

  private renderItem = (item: BrowserItem) =>
    this.isHit(item) ? this.renderHit(item) : this.renderTurn(item);

  private renderSnippet(hit: SearchHit) {
    const chars = Array.from(hit.snippet ?? "");
    const spans = [...(hit.highlights ?? [])]
      .map((h) => ({
        start: Math.max(0, Math.min(chars.length, h.start)),
        end: Math.max(0, Math.min(chars.length, h.end)),
      }))
      .filter((h) => h.end > h.start)
      .sort((a, b) => a.start - b.start);
    if (spans.length === 0) return hit.snippet ?? "";
    const parts: Array<string | ReturnType<typeof html>> = [];
    let cursor = 0;
    for (const span of spans) {
      if (span.start > cursor) parts.push(chars.slice(cursor, span.start).join(""));
      parts.push(html`<mark>${chars.slice(span.start, span.end).join("")}</mark>`);
      cursor = span.end;
    }
    if (cursor < chars.length) parts.push(chars.slice(cursor).join(""));
    return parts;
  }

  private formatTime(seconds: number): string {
    if (!seconds) return "";
    return formatDateTime(seconds);
  }

  private items(): BrowserItem[] {
    return this.searching() ? this._hits : this._turns;
  }

  private showScroller(): boolean {
    if (this.searching()) return this._hits.length > 0 || this._loading;
    if (this._scope === "profile") return false;
    return this._turns.length > 0 || this._loading;
  }

  private emptyText(): string | null {
    if (this.searching()) {
      if (this._searched && this._hits.length === 0 && !this._loading) return "No turns match this search.";
      return null;
    }
    if (this._scope === "profile") {
      return 'Type a query to search across chats. Use "exact phrase", prefix*, and AND/OR/NOT.';
    }
    if (this._turns.length === 0 && !this._loading) return "No turns match these filters.";
    return null;
  }

  render() {
    const activeChat = store.activeChatId !== null;
    const members = store.partyRoster.map((m) => ({
      value: String(m.id),
      label: store.memberName(m.id),
    }));
    const memberOptions = [
      { key: "all", label: "all" },
      { key: "none", label: "internal" },
      ...members.map((m) => ({ key: m.value, label: m.label })),
    ];
    const searching = this.searching();
    return html`
      <header>
        <strong>History browser</strong>
        <span class="meta">
          ${searching
            ? html`${this._hits.length} hit${this._hits.length === 1 ? "" : "s"}
                · ${this._chatsSearched} chat${this._chatsSearched === 1 ? "" : "s"} searched`
            : html`${this._turns.length} loaded${this._hasMore ? " · older available" : ""}`}
          ${searching && this._truncated ? html` · more available` : null}
        </span>
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <div class="filters">
        <button
          type="button"
          class="scope-toggle"
          aria-pressed=${this._scope === "profile"}
          ?disabled=${!activeChat}
          title=${this._scope === "chat" ? "Search this chat; click for all chats" : "Search all chats; click for this chat"}
          @click=${() => this.setScope(this._scope === "chat" ? "profile" : "chat")}
        >${this._scope === "chat" ? "This chat" : "All chats"}</button>
        <div class="field"><span>Role <ui-help label="role filter" text="Filter by API role (user/assistant/system)."></ui-help></span>
          <select .value=${this._role} @change=${(e: Event) => {
            this._role = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="user">user</option>
            <option value="assistant">assistant</option>
            <option value="system">system</option>
          </select>
        </div>
        ${this._scope === "chat"
          ? html`<div class="field"><span>Member <ui-help label="member filter" text="Filter by party member id; 0 is the user row."></ui-help></span>
              <ui-picker
                .items=${memberOptions}
                .value=${this._member}
                searchable
                search-placeholder="search members…"
                empty-text="no members"
                @change=${(e: CustomEvent<PickerChangeDetail>) => {
                  this._member = String(e.detail.key);
                  this.onFilterChange();
                }}
              ></ui-picker>
            </div>`
          : null}
        <div class="field"><span>Origin <ui-help label="origin filter" text="Filter by turn origin: normal, party, universe, greeting, continue."></ui-help></span>
          <select .value=${this._origin} @change=${(e: Event) => {
            this._origin = (e.target as HTMLSelectElement).value;
            this.onFilterChange();
          }}>
            <option value="all">all</option>
            <option value="normal">normal</option>
            <option value="party">party</option>
            <option value="universe">universe</option>
            <option value="greeting">greeting</option>
            <option value="continue">continue</option>
          </select>
        </div>
        <div class="field q"><span>Search</span>
          <input
            type="search"
            placeholder='text, "exact phrase", prefix*, AND/OR/NOT'
            .value=${this._query}
            @input=${(e: Event) => {
              this._query = (e.target as HTMLInputElement).value;
              this.onQueryChange();
            }}
          />
        </div>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this.emptyText() ? html`<div class="empty">${this.emptyText()}</div>` : null}
      ${this.showScroller()
        ? html`<virtual-scroller
            .items=${this.items()}
            .itemSize=${searching ? 92 : 140}
            .numToleratedItems=${6}
            .loading=${this._loading}
            .lazy=${!searching && this._hasMore}
            .loaderPosition=${"start"}
            .renderItem=${this.renderItem}
            .itemKey=${(item: BrowserItem, index: number) =>
              this.isHit(item) ? `hit:${item.chat_id}:${item.turn_id}:${index}` : `turn:${item.id}`}
            @lazy-load=${() => void (searching ? this.runSearch(true) : this.loadOlder())}
          ></virtual-scroller>`
        : null}
      ${searching && this._truncated
        ? html`<div class="more">
            <button type="button" ?disabled=${this._loading} @click=${() => void this.runSearch(true)}>
              load more
            </button>
          </div>`
        : null}
    `;
  }
}

customElements.define("history-browser", HistoryBrowser);
