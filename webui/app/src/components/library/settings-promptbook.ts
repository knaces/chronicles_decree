import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import type { PromptbookEntry } from "../../api/types";
import { loadProfile } from "../../state/profile";
import { toast } from "../../state/toast";
import { confirmAction } from "../overlays/prompt-dialog";
import "../ui/ui-help";
import { downloadJson } from "../../state/download";
import { formValue } from "../../state/forms";
import { publishChange, subscribeChange } from "../../state/changes";
import "../ui/ui-pick-panel";
import "./library-shell";
import type { PickFilterOption, PickItem, PickSortOption } from "../ui/ui-pick-panel";
import { PICK_SORTS } from "../ui/ui-pick-panel";
import { errorMessage } from "../../api/errors";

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

const SCOPE_OPTIONS = [
  { key: "user", label: "user (main reply)" },
  { key: "party", label: "party generation" },
  { key: "universe", label: "universe reaction" },
] as const;

function scopeOf(entry?: PromptbookEntry): string[] {
  return entry?.scope?.length ? entry.scope : SCOPE_OPTIONS.map((option) => option.key);
}

function readScope(form: HTMLFormElement): string[] {
  return SCOPE_OPTIONS.map((option) => option.key).filter(
    (key) => (form.elements.namedItem(`scope_${key}`) as HTMLInputElement | null)?.checked,
  );
}

function placementLabel(entry: PromptbookEntry): string {
  return entry.placement === "post" ? "post" : "static";
}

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
    uiStyles,
    libraryStyles,
    css`
      .editor-form {
        display: grid;
        gap: var(--space-2);
        max-width: 760px;
      }
      .editor-form label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      .editor-form textarea {
        min-height: 12em;
      }
      .scope-checks {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        font-size: var(--font-label);
      }
      .scope-checks > span {
        flex: 1 0 100%;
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
      this._error = errorMessage(err);
    }
  }

  private promptItems(): PickItem[] {
    return this._entries.map((entry) => ({
      key: entry.name,
      label: displayName(entry.name),
      meta: [entry.note || entry.text.slice(0, 90), entry.created ? `created ${entry.created}` : ""]
        .filter(Boolean)
        .join(" · "),
      tags: [
        this.referenced(entry.name) ? "referenced" : "unreferenced",
        placementLabel(entry),
      ],
      badges: [
        this.referenced(entry.name) ? "referenced" : "",
        placementLabel(entry),
        scopeOf(entry).join("/"),
      ].filter(Boolean),
      values: { updated: entry.updated_at ?? 0 },
      keywords: [entry.note ?? "", entry.text, entry.name],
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
      const saved = await api.promptbook.put(name, {
        text: formValue(form, "text"),
        note: formValue(form, "note"),
        placement: (formValue(form, "placement") || "instruction") as "instruction" | "post",
        scope: readScope(form),
        created_by: formValue(form, "created_by"),
        version: formValue(form, "version"),
      });
      toast(existing ? `saved ${displayName(saved.name)}` : `created ${displayName(saved.name)}`, "success");
      await this.load();
      this._selected = saved.name;
      this.notifyChanged();
    } catch (err) {
      const message = errorMessage(err);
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
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async exportEntry(name: string): Promise<void> {
    try {
      const bundle = await api.exportBundle("promptbook", name);
      downloadJson(`chronicles-promptbook-${displayName(name)}.json`, bundle);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  private async importFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this._error = "";
    try {
      const bundle = JSON.parse(await file.text()) as unknown;
      const report = await api.importBundle(bundle, "skip");
      toast(
        `promptbook import: ${report.imported} imported, ${report.duplicates ?? 0} duplicate, ${report.skipped} skipped`,
        "success",
      );
      await this.load();
      publishChange("promptbook", { action: "import" });
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private openImport(): void {
    const input = this.renderRoot.querySelector('input[type="file"]') as HTMLInputElement | null;
    input?.click();
  }

  private renderEditor() {
    if (this._selected === null) {
      return html`
        <h3>New entry</h3>
        <form class="editor-form" @submit=${(e: Event) => this.save(e)}>
          <label>name <ui-help label="promptbook name" text="Display label; the entry also gets a permanent date-code identity for references and sharing."></ui-help> <input name="name" placeholder="unique entry name" required /></label>
          <label>note (meta only) <ui-help label="promptbook note" text="Shown in attach lists; never sent to the model."></ui-help> <input name="note" /></label>
          <div class="grid-2">
            <label>placement <ui-help label="promptbook placement" text="Instruction is the current static block; post is a volatile tail entry inserted near the final instruction."></ui-help>
              <select name="placement">
                <option value="instruction" selected>instruction (static)</option>
                <option value="post">post (tail)</option>
              </select>
            </label>
            <div class="scope-checks">
              <span>scope <ui-help label="promptbook scope" text="Which generation surfaces see a post entry. All three is the default; instruction entries ignore scope."></ui-help></span>
              ${SCOPE_OPTIONS.map(
                (option) => html`<label class="check">
                  <input type="checkbox" name="scope_${option.key}" checked />
                  ${option.label}
                </label>`,
              )}
            </div>
          </div>
          <div class="grid-2">
            <label>created_by <ui-help label="created_by" text="Creator label for sharing: a same-creator, higher-version import updates this entry instead of duplicating it."></ui-help> <input name="created_by" placeholder="creator label" /></label>
            <label>version <ui-help label="version" text="Free-form version compared on import (dotted numbers work best)."></ui-help> <input name="version" placeholder="1.0" /></label>
          </div>
          <label>text <ui-help label="promptbook text" text="Instruction text inserted after card instructions and before the scenario while attached and enabled."></ui-help> <textarea name="text" required></textarea></label>
          <div class="actions">
            <button type="submit">create entry</button>
            <span class="hint">References use this entry's identity from profiles and chats.</span>
          </div>
        </form>
      `;
    }
    const entry = this._entries.find((e) => e.name === this._selected);
    if (!entry) return html`<div class="empty">Entry not found.</div>`;
    return html`
      <h3>${displayName(entry.name)}</h3>
      ${entry.created ? html`<div class="hint">created ${entry.created}</div>` : null}
      <form class="editor-form" @submit=${(e: Event) => this.save(e, entry)}>
        <label>name <ui-help label="promptbook name" text="Stable reference used by profiles and chats; the date-code identity is hidden here."></ui-help> <input name="name" .value=${displayName(entry.name)} disabled /></label>
        <label>note (meta only) <ui-help label="promptbook note" text="Shown in attach lists; never sent to the model."></ui-help> <input name="note" .value=${entry.note ?? ""} /></label>
        <div class="grid-2">
          <label>placement <ui-help label="promptbook placement" text="Instruction is the current static block; post is a volatile tail entry inserted near the final instruction."></ui-help>
            <select name="placement">
              <option value="instruction" ?selected=${entry.placement !== "post"}>instruction (static)</option>
              <option value="post" ?selected=${entry.placement === "post"}>post (tail)</option>
            </select>
          </label>
          <div class="scope-checks">
            <span>scope <ui-help label="promptbook scope" text="Which generation surfaces see a post entry. All three is the default; instruction entries ignore scope."></ui-help></span>
            ${SCOPE_OPTIONS.map(
              (option) => html`<label class="check">
                <input
                  type="checkbox"
                  name="scope_${option.key}"
                  ?checked=${scopeOf(entry).includes(option.key)}
                />
                ${option.label}
              </label>`,
            )}
          </div>
        </div>
        <div class="hint">
          ${placementLabel(entry)} · ${scopeOf(entry).join("/")} · post entries are inserted at the volatile
          tail; instruction entries stay in the static block.
        </div>
        <div class="grid-2">
          <label>created_by <ui-help label="created_by" text="Creator label for sharing: a same-creator, higher-version import updates this entry instead of duplicating it."></ui-help> <input name="created_by" .value=${entry.created_by ?? ""} placeholder="creator label" /></label>
          <label>version <ui-help label="version" text="Free-form version compared on import (dotted numbers work best)."></ui-help> <input name="version" .value=${entry.version ?? ""} placeholder="1.0" /></label>
        </div>
        <label>text <ui-help label="promptbook text" text="Instruction text inserted after card instructions and before the scenario while attached and enabled."></ui-help> <textarea name="text" .value=${entry.text} required></textarea></label>
        <div class="actions">
          <button type="submit">save</button>
          <button type="button" @click=${() => this.exportEntry(entry.name)}>export</button>
          <button type="button" @click=${() => this.deleteEntry(entry)}>delete</button>
          <span class="hint">
            ${this.referenced(entry.name) ? "Referenced by the profile or a chat." : "Not referenced yet."}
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
        <label slot="filters" class="import-file">
          <input type="file" accept=".json,application/json" @change=${this.importFile} hidden />
          <button type="button" @click=${this.openImport}>import</button>
        </label>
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
