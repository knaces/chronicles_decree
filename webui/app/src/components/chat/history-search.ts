import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import type { SearchHit, SearchQuery } from "../../api/types";

const PAGE = 20;

// Full-text history search. Chat scope when opened from a chat, profile scope
// from the explorer; clicking a hit hands the jump to the shell, which opens
// the history browser on that turn.
export class HistorySearch extends LitElement {
  static properties = {
    initialQuery: { type: String },
    chatId: { type: Number },
    _query: { state: true },
    _scope: { state: true },
    _role: { state: true },
    _origin: { state: true },
    _hits: { state: true },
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
        z-index: 62;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        padding: var(--space-2);
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      header h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      header .spacer {
        flex: 1;
      }
      form {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: end;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      label.q {
        flex: 1;
        min-width: 220px;
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 4px 6px;
      }
      .results {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 8px 10px 24px;
        display: grid;
        gap: 6px;
        align-content: start;
      }
      .hit {
        display: grid;
        gap: 2px;
        width: 100%;
        text-align: left;
        padding: 7px 9px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        color: inherit;
      }
      .hit:hover {
        border-color: var(--accent);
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
      }
      .hit mark {
        background: var(--accent-soft);
        color: var(--accent);
        border-radius: 2px;
        padding: 0 1px;
      }
      .empty,
      .status {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .empty {
        padding: 16px 4px;
      }
      .status {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
        padding: 6px 2px;
      }
      .error {
        color: var(--danger);
        padding: 6px 2px;
        font-size: var(--font-label);
      }
      .examples code {
        color: var(--accent);
      }
      @media (max-width: 640px) {
        .results {
          padding: 6px;
        }
        label.q {
          min-width: 100%;
        }
      }
    `,
  ];

  declare initialQuery: string;
  declare chatId: number;
  declare _query: string;
  declare _scope: "profile" | "chat";
  declare _role: string;
  declare _origin: string;
  declare _hits: SearchHit[];
  declare _loading: boolean;
  declare _error: string;
  declare _searched: boolean;
  declare _truncated: boolean;
  declare _chatsSearched: number;

  private seq = 0;

  constructor() {
    super();
    this.initialQuery = "";
    this.chatId = 0;
    this._query = "";
    this._scope = "profile";
    this._role = "all";
    this._origin = "all";
    this._hits = [];
    this._loading = false;
    this._error = "";
    this._searched = false;
    this._truncated = false;
    this._chatsSearched = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this._query = this.initialQuery ?? "";
    this._scope = this.chatId > 0 ? "chat" : "profile";
    if (this._query.trim()) void this.run(false);
  }

  private request(offset: number): SearchQuery {
    const query: SearchQuery = {
      q: this._query.trim(),
      scope: this._scope,
      role: this._role === "all" ? undefined : this._role,
      origin: this._origin === "all" ? undefined : this._origin,
      limit: PAGE,
      offset,
    };
    if (this._scope === "chat" && this.chatId > 0) query.chat = this.chatId;
    return query;
  }

  private async run(append: boolean): Promise<void> {
    const seq = ++this.seq;
    const offset = append ? this._hits.length : 0;
    this._loading = true;
    this._error = "";
    try {
      const result = await api.search(this.request(offset));
      if (seq !== this.seq) return;
      this._hits = append ? [...this._hits, ...result.hits] : result.hits;
      this._truncated = result.truncated;
      this._chatsSearched = result.chats_searched;
      this._searched = true;
      this._loading = false;
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = errorMessage(err);
    }
  }

  private submit(e: Event): void {
    e.preventDefault();
    void this.run(false);
  }

  private jump(hit: SearchHit): void {
    this.dispatchEvent(
      new CustomEvent("search-jump", {
        detail: { chatId: hit.chat_id, turnId: hit.turn_id },
        bubbles: true,
        composed: true,
      }),
    );
  }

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
    return new Date(seconds * 1000).toLocaleString();
  }

  private renderHit(hit: SearchHit) {
    return html`
      <button class="hit" type="button" @click=${() => this.jump(hit)}>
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
  }

  render() {
    return html`
      <header>
        <h3>Search history</h3>
        <span class="spacer"></span>
        <button type="button" @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <form @submit=${this.submit}>
        <label class="q">Query
          <input
            type="search"
            placeholder='text, "exact phrase", prefix*, AND/OR/NOT'
            .value=${this._query}
            @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
          />
        </label>
        <label>Scope
          <select
            .value=${this._scope}
            @change=${(e: Event) => {
              this._scope = (e.target as HTMLSelectElement).value === "chat" ? "chat" : "profile";
              void this.run(false);
            }}
          >
            <option value="profile">all chats</option>
            <option value="chat" ?disabled=${!this.chatId}>this chat</option>
          </select>
        </label>
        <label>Role
          <select
            .value=${this._role}
            @change=${(e: Event) => {
              this._role = (e.target as HTMLSelectElement).value;
              if (this._searched) void this.run(false);
            }}
          >
            <option value="all">all</option>
            <option value="user">user</option>
            <option value="assistant">assistant</option>
            <option value="system">system</option>
          </select>
        </label>
        <label>Origin
          <select
            .value=${this._origin}
            @change=${(e: Event) => {
              this._origin = (e.target as HTMLSelectElement).value;
              if (this._searched) void this.run(false);
            }}
          >
            <option value="all">all</option>
            <option value="normal">normal</option>
            <option value="party">party</option>
            <option value="universe">universe</option>
            <option value="greeting">greeting</option>
          </select>
        </label>
        <button type="submit" ?disabled=${this._loading}>${this._loading ? "searching…" : "search"}</button>
      </form>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      <div class="results">
        ${this._searched
          ? html`<div class="status">
              <span>${this._hits.length} hit${this._hits.length === 1 ? "" : "s"}</span>
              <span>${this._chatsSearched} chat${this._chatsSearched === 1 ? "" : "s"} searched</span>
              ${this._truncated ? html`<span>· more available</span>` : null}
            </div>`
          : html`<div class="empty">
              Search committed turns across your chats. Supported syntax:
              <span class="examples"><code>"exact phrase"</code>, <code>prefix*</code>,
              <code>AND</code>/<code>OR</code>/<code>NOT</code>.</span>
              Leaving the query empty lists recent turns.
            </div>`}
        ${this._searched && this._hits.length === 0 && !this._loading
          ? html`<div class="empty">No turns match this search.</div>`
          : this._hits.map((hit) => this.renderHit(hit))}
        ${this._truncated && this._hits.length > 0
          ? html`<div class="status">
              <button type="button" ?disabled=${this._loading} @click=${() => void this.run(true)}>
                load more
              </button>
            </div>`
          : null}
      </div>
    `;
  }
}

customElements.define("history-search", HistorySearch);
