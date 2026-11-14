import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import type { PromptbookEntry } from "../api/types";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import "./virtual-list";

type OwnerFilter = "all" | "public" | "local";
type RefFilter = "all" | "referenced" | "unreferenced";
type Sort = "name" | "updated";

// Promptbook library: searchable/filterable list + one selected editor.
export class SettingsPromptbook extends LitElement {
  static properties = {
    _entries: { state: true },
    _refs: { state: true },
    _selected: { state: true },
    _query: { state: true },
    _owner: { state: true },
    _ref: { state: true },
    _sort: { state: true },
    _error: { state: true },
    _ok: { state: true },
  };

  static styles = [
    sharedStyles,
    libraryStyles,
    css`
      .editor-form {
        display: grid;
        gap: 8px;
        max-width: 760px;
      }
      .editor-form label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      .editor-form textarea {
        min-height: 12em;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
    `,
  ];

  declare _entries: PromptbookEntry[];
  declare _refs: string[];
  declare _selected: string | null;
  declare _query: string;
  declare _owner: OwnerFilter;
  declare _ref: RefFilter;
  declare _sort: Sort;
  declare _error: string;
  declare _ok: string;

  constructor() {
    super();
    this._entries = [];
    this._refs = [];
    this._selected = null;
    this._query = "";
    this._owner = "all";
    this._ref = "all";
    this._sort = "name";
    this._error = "";
    this._ok = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [books, user, universes] = await Promise.all([
        api.promptbook.list(),
        api.user.get(),
        api.universes.list(),
      ]);
      this._entries = books.entries;
      const config = (user.config ?? {}) as Record<string, unknown>;
      const refs = new Set<string>(
        Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [],
      );
      for (const summary of universes.universes) {
        for (const name of summary.promptbook ?? []) refs.add(name);
      }
      this._refs = [...refs].sort();
      if (this._selected && !this._entries.some((e) => e.name === this._selected)) {
        this._selected = null;
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private field(form: HTMLFormElement, name: string): string {
    return (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  }

  private filtered(): PromptbookEntry[] {
    const q = this._query.trim().toLowerCase();
    const refs = new Set(this._refs);
    const list = this._entries.filter((entry) => {
      if (this._owner === "public" && entry.owner === "local") return false;
      if (this._owner === "local" && entry.owner !== "local") return false;
      const referenced = refs.has(entry.name);
      if (this._ref === "referenced" && !referenced) return false;
      if (this._ref === "unreferenced" && referenced) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        (entry.note ?? "").toLowerCase().includes(q) ||
        entry.text.toLowerCase().includes(q)
      );
    });
    return list.sort((a, b) =>
      this._sort === "updated" ? (b.updated_at ?? 0) - (a.updated_at ?? 0) : a.name.localeCompare(b.name),
    );
  }

  private resetKey(): string {
    return `${this._query}|${this._owner}|${this._ref}|${this._sort}`;
  }

  private referenced(name: string): boolean {
    return this._refs.includes(name);
  }

  private createNew(): void {
    this._selected = null;
    this._error = "";
    this._ok = "";
    requestAnimationFrame(() => {
      const input = this.renderRoot.querySelector('input[name="name"]') as HTMLInputElement | null;
      input?.focus();
    });
  }

  private async save(e: Event, existing?: PromptbookEntry): Promise<void> {
    e.preventDefault();
    this._error = "";
    this._ok = "";
    const form = e.target as HTMLFormElement;
    const name = (existing?.name ?? this.field(form, "name")).trim();
    const owner = this.field(form, "owner") === "local" ? "local" : "";
    try {
      await api.promptbook.put(name, {
        text: this.field(form, "text"),
        note: this.field(form, "note"),
        owner,
      });
      toast(existing ? `saved ${name}` : `created ${name}`, "success");
      await this.load();
      this._selected = name;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async deleteEntry(entry: PromptbookEntry): Promise<void> {
    if (!(await confirmAction(
      "Delete promptbook entry",
      `Delete promptbook entry "${entry.name}"? References will dangle.`,
      true,
      "Delete",
    ))) return;
    try {
      await api.promptbook.remove(entry.name);
      toast(`deleted ${entry.name}`, "success");
      if (this._selected === entry.name) this._selected = null;
      await this.load();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private renderRow = (entry: PromptbookEntry, selectedKey: string | number | null) => html`
    <div
      class="row ${selectedKey === entry.name ? "selected" : ""}"
      @click=${() => (this._selected = entry.name)}
    >
      <div class="row-main">
        <span class="row-name">${entry.name}</span>
        <span class="row-meta">${entry.note || entry.text.slice(0, 90)}</span>
      </div>
      ${entry.owner === "local" ? html`<span class="badge">local</span>` : null}
      ${this.referenced(entry.name) ? html`<span class="badge">referenced</span>` : null}
    </div>
  `;

  private renderEditor() {
    if (this._selected === null) {
      return html`
        <h3>New entry</h3>
        <form class="editor-form" @submit=${(e: Event) => this.save(e)}>
          <label>name <input name="name" placeholder="unique entry name" required /></label>
          <label>owner
            <select name="owner">
              <option value="local" selected>local</option>
              <option value="public">public</option>
            </select>
          </label>
          <label>note (meta only) <input name="note" /></label>
          <label>text <textarea name="text" required></textarea></label>
          <div class="actions">
            <button type="submit">create entry</button>
            <span class="hint">References use this name from universes and the profile.</span>
          </div>
        </form>
      `;
    }
    const entry = this._entries.find((e) => e.name === this._selected);
    if (!entry) return html`<div class="empty">Entry not found.</div>`;
    return html`
      <h3>${entry.name}</h3>
      <form class="editor-form" @submit=${(e: Event) => this.save(e, entry)}>
        <label>name <input name="name" .value=${entry.name} disabled /></label>
        <label>owner
          <select name="owner">
            <option value="local" ?selected=${entry.owner === "local"}>local</option>
            <option value="public" ?selected=${entry.owner !== "local"}>public</option>
          </select>
        </label>
        <label>note (meta only) <input name="note" .value=${entry.note ?? ""} /></label>
        <label>text <textarea name="text" .value=${entry.text} required></textarea></label>
        <div class="actions">
          <button type="submit">save</button>
          <button type="button" @click=${() => this.deleteEntry(entry)}>delete</button>
          <span class="hint">
            ${this.referenced(entry.name) ? "Referenced by the profile or a universe." : "Not referenced yet."}
          </span>
        </div>
      </form>
    `;
  }

  render() {
    const entries = this.filtered();
    return html`
      <div class="sidebar">
        <div class="sidebar-head">
          <input
            placeholder="search name / note / text…"
            .value=${this._query}
            @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
          />
          <button title="new entry" @click=${this.createNew}>+</button>
        </div>
        <div class="filters">
          <select .value=${this._owner} @change=${(e: Event) => (this._owner = (e.target as HTMLSelectElement).value as OwnerFilter)}>
            <option value="all">all owners</option>
            <option value="public">public</option>
            <option value="local">local</option>
          </select>
          <select .value=${this._ref} @change=${(e: Event) => (this._ref = (e.target as HTMLSelectElement).value as RefFilter)}>
            <option value="all">any reference</option>
            <option value="referenced">referenced</option>
            <option value="unreferenced">unreferenced</option>
          </select>
          <select .value=${this._sort} @change=${(e: Event) => (this._sort = (e.target as HTMLSelectElement).value as Sort)}>
            <option value="name">name A–Z</option>
            <option value="updated">recently updated</option>
          </select>
        </div>
        <div class="count">${entries.length} of ${this._entries.length} entries</div>
        <div class="list">
          ${entries.length
            ? html`<virtual-list
                .items=${entries}
                .rowHeight=${58}
                .selectedKey=${this._selected}
                .resetKey=${this.resetKey()}
                .renderItem=${this.renderRow}
              ></virtual-list>`
            : html`<div class="empty">No matching entries.</div>`}
        </div>
      </div>
      <div class="detail">
        <div class="detail-head"><h3>Promptbook</h3></div>
        <div class="detail-body">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this._ok ? html`<div class="status-ok">${this._ok}</div>` : null}
          ${this.renderEditor()}
        </div>
      </div>
    `;
  }
}

customElements.define("settings-promptbook", SettingsPromptbook);
