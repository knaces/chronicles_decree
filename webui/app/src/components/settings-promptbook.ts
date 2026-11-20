import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import type { PromptbookEntry } from "../api/types";
import { loadProfile } from "../state/profile";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import "./ui-help";
import { downloadJson } from "../state/download";
import { formValue } from "../state/forms";
import { publishChange, subscribeChange } from "../state/changes";
import "./pick-panel";
import "./library-shell";
import type { PickFilterOption, PickItem, PickSortOption } from "./pick-panel";
import { PICK_SORTS } from "./pick-panel";

const PROMPT_SORTS: PickSortOption[] = [
  ...PICK_SORTS,
  {
    key: "updated",
    label: "Recently updated",
    compare: (a, b) =>
      (b.values?.updated ?? 0) - (a.values?.updated ?? 0) ||
      a.label.localeCompare(b.label),
  },
];

// Promptbook library: searchable/filterable list + one selected editor.
export class SettingsPromptbook extends LitElement {
  static properties = {
    _entries: { state: true },
    _refs: { state: true },
    _selected: { state: true },
    _visible: { state: true },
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
  declare _visible: number;
  declare _error: string;

  constructor() {
    super();
    this._entries = [];
    this._refs = [];
    this._selected = null;
    this._visible = 0;
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.detach = subscribeChange(
      "promptbook",
      (change) => {
        void this.load().then(() => {
          const name = change.detail?.name;
          if (typeof name === "string" && name === this._selected) {
            this.requestUpdate();
          }
        });
      },
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this.detach?.();
    this.detach = undefined;
    super.disconnectedCallback();
  }

  private detach?: () => void;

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

  private promptItems(): PickItem[] {
    return this._entries.map((entry) => ({
      key: entry.name,
      label: entry.name,
      meta: entry.note || entry.text.slice(0, 90),
      tags: [this.referenced(entry.name) ? "referenced" : "unreferenced"],
      badges: this.referenced(entry.name) ? ["referenced"] : [],
      values: { updated: entry.updated_at ?? 0 },
      keywords: [entry.note ?? "", entry.text],
    }));
  }

  private promptFilters(): PickFilterOption[] {
    const items = this.promptItems();
    const count = (key: string) =>
      items.filter((item) => item.tags?.includes(key)).length;
    return [
      { key: "referenced", label: "referenced", count: count("referenced"), group: "ref" },
      {
        key: "unreferenced",
        label: "unreferenced",
        count: count("unreferenced"),
        group: "ref",
      },
    ].filter((filter) => (filter.count ?? 0) > 0);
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
    publishChange("promptbook", { name: this._selected ?? "" });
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
          <label>name <ui-help label="promptbook name" text="Unique name other screens use to reference this entry when attaching it (changing it later leaves dangling refs skipped)."></ui-help> <input name="name" placeholder="unique entry name" required /></label>
          <label>note (meta only) <ui-help label="promptbook note" text="Shown in attach lists; never sent to the model."></ui-help> <input name="note" /></label>
          <label>text <ui-help label="promptbook text" text="Instruction text inserted after card instructions and before the scenario while attached and enabled."></ui-help> <textarea name="text" required></textarea></label>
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
        <label>name <ui-help label="promptbook name" text="Stable reference used by profiles and chats."></ui-help> <input name="name" .value=${entry.name} disabled /></label>
        <label>note (meta only) <ui-help label="promptbook note" text="Shown in attach lists; never sent to the model."></ui-help> <input name="note" .value=${entry.note ?? ""} /></label>
        <label>text <ui-help label="promptbook text" text="Instruction text inserted after card instructions and before the scenario while attached and enabled."></ui-help> <textarea name="text" .value=${entry.text} required></textarea></label>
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
    return html`
      <library-shell
        heading="Promptbook"
        list-title="Promptbook"
        own-search
        .count=${this._visible}
        .total=${this._entries.length}
        unit="entries"
        createTitle="new entry"
        emptyList="No matching entries."
        @library-create=${this.createNew}
      >
        <pick-panel
          slot="list"
          .items=${this.promptItems()}
          .selectedKey=${this._selected}
          .sorts=${PROMPT_SORTS}
          .filters=${this.promptFilters()}
          .resetKey=${"promptbook"}
          row-height="58"
          search-placeholder="search name / note / text…"
          empty-text="No entries."
          no-results-text="No matching entries."
          @select=${(e: CustomEvent<string>) => (this._selected = e.detail)}
          @visible-change=${(e: CustomEvent<{ count: number }>) =>
            (this._visible = e.detail.count)}
        ></pick-panel>
        <div slot="detail">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this.renderEditor()}
        </div>
      </library-shell>
    `;
  }
}

customElements.define("settings-promptbook", SettingsPromptbook);
