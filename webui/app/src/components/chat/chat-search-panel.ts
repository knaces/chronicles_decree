import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { store } from "../../state/store";
import type { SearchHit } from "../../api/types";

const QUICK_LIMIT = 6;

// Compact in-chat search strip between the budget row and history. Hidden by
// default; `/search [text]` opens it. It searches only this chat and shows a
// short, scrollable result window centered on the best hit.
export class ChatSearchPanel extends LitElement {
  static properties = {
    _open: { state: true },
    _query: { state: true },
    _hits: { state: true },
    _loading: { state: true },
    _error: { state: true },
    _searched: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: block;
        flex: 0 0 auto;
      }
      .panel {
        display: grid;
        gap: 4px;
        padding: 4px 8px 6px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .label {
        font-size: var(--font-hint);
        color: var(--muted);
        white-space: nowrap;
      }
      input {
        flex: 1;
        min-width: 160px;
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 6px;
      }
      .close {
        padding: 2px 7px;
        font-size: var(--font-hint);
      }
      .results {
        position: relative;
        max-height: 132px;
        overflow: auto;
        display: grid;
        gap: 2px;
      }
      .hit {
        display: grid;
        gap: 1px;
        width: 100%;
        text-align: left;
        padding: 4px 6px;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      .hit:hover,
      .hit:focus-visible {
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .meta {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .snippet {
        font-size: var(--font-label);
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow-wrap: anywhere;
      }
      .snippet mark {
        background: var(--accent-soft);
        color: var(--accent);
        border-radius: 2px;
        padding: 0 1px;
      }
      .hint,
      .error {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .error {
        color: var(--danger);
      }
    `,
  ];

  declare _open: boolean;
  declare _query: string;
  declare _hits: SearchHit[];
  declare _loading: boolean;
  declare _error: string;
  declare _searched: boolean;

  private seq = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    super();
    this._open = false;
    this._query = "";
    this._hits = [];
    this._loading = false;
    this._error = "";
    this._searched = false;
  }

  disconnectedCallback(): void {
    if (this.timer) clearTimeout(this.timer);
    super.disconnectedCallback();
  }

  /** Opens the panel; a non-empty query searches immediately. */
  show(query = ""): void {
    this._open = true;
    this._query = query;
    this._error = "";
    if (!query.trim()) {
      this._hits = [];
      this._searched = false;
      void this.updateComplete.then(() => this.input()?.focus());
      return;
    }
    void this.run();
  }

  hide(): void {
    this._open = false;
    this._hits = [];
    this._searched = false;
    this._error = "";
    this.dispatchEvent(new CustomEvent("close-search", { bubbles: true, composed: true }));
  }

  private input(): HTMLInputElement | null {
    return this.renderRoot.querySelector("input") as HTMLInputElement | null;
  }

  private onInput(): void {
    this._query = this.input()?.value ?? "";
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this._query.trim()) void this.run();
      else {
        this._hits = [];
        this._searched = false;
      }
    }, 250);
  }

  private async run(): Promise<void> {
    const chatId = store.activeChatId;
    const text = this._query.trim();
    if (!chatId || !text) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const seq = ++this.seq;
    this._loading = true;
    this._error = "";
    try {
      const res = await api.search({
        q: text,
        scope: "chat",
        chat: chatId,
        limit: QUICK_LIMIT,
      });
      if (seq !== this.seq || store.activeChatId !== chatId) return;
      this._hits = res.hits;
      this._searched = true;
      this._loading = false;
      await this.updateComplete;
      this.centerBest();
    } catch (err) {
      if (seq !== this.seq) return;
      this._loading = false;
      this._error = errorMessage(err);
    }
  }

  private centerBest(): void {
    const box = this.renderRoot.querySelector(".results") as HTMLElement | null;
    const first = box?.querySelector(".hit") as HTMLElement | null;
    if (!box || !first) return;
    box.scrollTop = Math.max(0, first.offsetTop - (box.clientHeight - first.offsetHeight) / 2);
  }

  private openHit(hit: SearchHit): void {
    this.dispatchEvent(
      new CustomEvent("jump-to-turn", {
        detail: { id: hit.turn_id },
        bubbles: true,
        composed: true,
      }),
    );
    this.hide();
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

  render() {
    if (!this._open) return null;
    return html`
      <div class="panel">
        <div class="row">
          <span class="label">Search this chat</span>
          <input
            type="search"
            placeholder='text, "exact phrase", prefix*, AND/OR/NOT'
            .value=${this._query}
            @input=${this.onInput}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void this.run();
              } else if (e.key === "Escape") {
                e.preventDefault();
                this.hide();
              }
            }}
          />
          <button type="button" @click=${() => void this.run()} ?disabled=${this._loading}>search</button>
          <button type="button" class="close" @click=${() => this.hide()}>hide</button>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${!this._query.trim()
          ? html`<div class="hint">Type to search this chat; Enter runs it. Use /search text to open and search at once.</div>`
          : null}
        ${this._hits.length > 0
          ? html`<div class="results">
              ${this._hits.map(
                (hit) => html`
                  <button class="hit" type="button" @click=${() => this.openHit(hit)}>
                    <span class="meta">
                      <span>${hit.owner || "System"}</span>
                      <span>${hit.role}</span>
                      ${hit.origin ? html`<span class="badge">${hit.origin}</span>` : null}
                      <span class="spacer"></span>
                      <span>${this.formatTime(hit.created_at)}</span>
                    </span>
                    <span class="snippet">${this.renderSnippet(hit)}</span>
                  </button>
                `,
              )}
            </div>`
          : null}
        ${this._searched && this._hits.length === 0 && !this._loading
          ? html`<div class="hint">No turns in this chat match.</div>`
          : null}
      </div>
    `;
  }
}

customElements.define("chat-search-panel", ChatSearchPanel);
