import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import type { PromptbookEntry } from "../api/types";
import { loadProfile } from "../state/profile";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import { downloadJson } from "../state/download";
import { matchesSearch } from "../state/search";
import { formValue } from "../state/forms";
import "./virtual-list";
import "./library-shell";

type RefFilter = "all" | "referenced" | "unreferenced";
type Sort = "name" | "updated";

// Promptbook library: searchable/filterable list + one selected editor.
export class SettingsPromptbook extends LitElement {
  static properties = {
    _entries: { state: true },
    _refs: { state: true },
    _selected: { state: true },
    _query: { state: true },
    _ref: { state: true },
    _sort: { state: true },
    _error: { state: true },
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
  declare _ref: RefFilter;
  declare _sort: Sort;
  declare _error: string;

  constructor() {
    super();
    this._entries = [];
    this._refs = [];
    this._selected = null;
    this._query = "";
    this._ref = "all";
    this._sort = "name";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [books, profile] = await Promise.all([
        api.promptbook.list(),
        loadProfile(),
      ]);
      this._entries = books.entries;
      const config = profile.config;
      const refs = new Set<string>(
        Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [],
      );
      this._refs = [...refs].sort();
      if (this._selected && !this._entries.some((e) => e.name === this._selected)) {
        this._selected = null;
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private filtered(): PromptbookEntry[] {
    const refs = new Set(this._refs);
    const list = this._entries.filter((entry) => {
      const referenced = refs.has(entry.name);
      if (this._ref === "referenced" && !referenced) return false;
      if (this._ref === "unreferenced" && referenced) return false;
      return matchesSearch([entry.name, entry.note, entry.text], this._query);
    });
    return list.sort((a, b) =>
      this._sort === "updated" ? (b.updated_at ?? 0) - (a.updated_at ?? 0) : a.name.localeCompare(b.name),
    );
  }

  private resetKey(): string {
    return `${this._query}|${this._ref}|${this._sort}`;
  }

  private referenced(name: string): boolean {
    return this._refs.includes(name);
  }

  private createNew(): void {
    this._selected = null;
    this._error = "";
    requestAnimationFrame(() => {
      const input = this.renderRoot.querySelector('input[name="name"]') as HTMLInputElement | null;
      input?.focus();
    });
  }

  private notifyChanged(): void {
    window.dispatchEvent(new CustomEvent("chronicles:promptbook-changed"));
  }

  private async save(e: Event, existing?: PromptbookEntry): Promise<void> {
    e.preventDefault();
    this._error = "";
    const form = e.target as HTMLFormElement;
    const name = (existing?.name ?? formValue(form, "name")).trim();
    try {
      await api.promptbook.put(name, {
        text: formValue(form, "text"),
        note: formValue(form, "note"),
      });
      toast(existing ? `saved ${name}` : `created ${name}`, "success");
      await this.load();
      this._selected = name;
      this.notifyChanged();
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
      this.notifyChanged();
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
      ${this.referenced(entry.name) ? html`<span class="badge">referenced</span>` : null}
    </div>
  `;

  private async exportEntry(name: string): Promise<void> {
    try {
      const bundle = await api.exportBundle("promptbook", name);
      downloadJson(`chronicles-promptbook-${name}.json`, bundle);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private renderEditor() {
    if (this._selected === null) {
      return html`
        <h3>New entry</h3>
        <form class="editor-form" @submit=${(e: Event) => this.save(e)}>
          <label>name <input name="name" placeholder="unique entry name" required /></label>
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
        <label>note (meta only) <input name="note" .value=${entry.note ?? ""} /></label>
        <label>text <textarea name="text" .value=${entry.text} required></textarea></label>
        <div class="actions">
          <button type="submit">save</button>
          <button type="button" @click=${() => this.exportEntry(entry.name)}>export</button>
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
      <library-shell
        title="Promptbook"
        .count=${entries.length}
        .total=${this._entries.length}
        unit="entries"
        .query=${this._query}
        searchPlaceholder="search name / note / text…"
        createTitle="new entry"
        emptyList="No matching entries."
        @library-search=${(e: CustomEvent<string>) => (this._query = e.detail)}
        @library-create=${this.createNew}
      >
        <select
          slot="filters"
          .value=${this._ref}
          @change=${(e: Event) => (this._ref = (e.target as HTMLSelectElement).value as RefFilter)}
        >
          <option value="all">any reference</option>
          <option value="referenced">referenced</option>
          <option value="unreferenced">unreferenced</option>
        </select>
        <select
          slot="filters"
          .value=${this._sort}
          @change=${(e: Event) => (this._sort = (e.target as HTMLSelectElement).value as Sort)}
        >
          <option value="name">name A–Z</option>
          <option value="updated">recently updated</option>
        </select>
        ${entries.length
          ? html`<virtual-list
              slot="list"
              .items=${entries}
              .rowHeight=${58}
              .selectedKey=${this._selected}
              .resetKey=${this.resetKey()}
              .renderItem=${this.renderRow}
            ></virtual-list>`
          : null}
        <div slot="detail">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this.renderEditor()}
        </div>
      </library-shell>
    `;
  }
}

customElements.define("settings-promptbook", SettingsPromptbook);
