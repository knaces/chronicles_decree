import { LitElement, css, html } from "lit";
import { api } from "../../api/client";
import type { DefaultsCatalog } from "../../api/types";
import { errorMessage } from "../../api/errors";
import { publishChange } from "../../state/changes";
import { toast } from "../../state/toast";
import { sharedStyles } from "../ui/styles";

export type DefaultsPickerMode = "starter" | "reload";

/**
 * First-load / reload picker for shipped universes and characters. All entries
 * start selected; clear-all plus the Skipping action make an empty import
 * explicit. Importing marks the profile so the starter prompt does not
 * reappear.
 */
export class DefaultsPicker extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    mode: { type: String },
    _catalog: { state: true },
    _universes: { state: true },
    _characters: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _overwrite: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 300;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.6);
        padding: 12px;
      }
      :host([hidden]) {
        display: none;
      }
      .box {
        width: min(680px, 96vw);
        max-height: min(88vh, 760px);
        display: grid;
        grid-template-rows: auto minmax(0, 1fr) auto;
        gap: 10px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
        padding: 14px;
      }
      h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-label);
      }
      .scroll {
        overflow: auto;
        display: grid;
        gap: 12px;
        align-content: start;
        overscroll-behavior: contain;
      }
      section {
        display: grid;
        gap: 4px;
      }
      .section-head {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .section-head strong {
        font-size: var(--font-label);
      }
      .row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 3px 4px;
        border-radius: var(--radius-sm);
      }
      .row:hover {
        background: var(--bg);
      }
      .row .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .spacer {
        flex: 1;
      }
      .error {
        color: var(--danger);
      }
      .empty {
        color: var(--muted);
        padding: 6px 4px;
      }
    `,
  ];

  declare open: boolean;
  declare mode: DefaultsPickerMode;
  private declare _catalog: DefaultsCatalog | null;
  private declare _universes: Set<string>;
  private declare _characters: Set<string>;
  private declare _busy: boolean;
  private declare _error: string;
  private declare _overwrite: boolean;

  constructor() {
    super();
    this.open = false;
    this.mode = "starter";
    this._catalog = null;
    this._universes = new Set();
    this._characters = new Set();
    this._busy = false;
    this._error = "";
    this._overwrite = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.hidden = !this.open;
  }

  willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("open")) {
      this.hidden = !this.open;
      if (this.open) void this.load();
    }
  }

  /** Opens the picker; `mode` is starter for first load, reload for settings. */
  show(mode: DefaultsPickerMode = "starter"): void {
    this.mode = mode;
    this._overwrite = false;
    this.open = true;
    this.requestUpdate();
  }

  private async load(): Promise<void> {
    this._error = "";
    try {
      const catalog = await api.defaults.catalog();
      this._catalog = catalog;
      // Starter selects everything; reload preselects only what is missing.
      const missingOnly = this.mode === "reload";
      this._universes = new Set(
        catalog.universes.filter((item) => !missingOnly || !item.imported).map((item) => item.name),
      );
      this._characters = new Set(
        catalog.characters.filter((item) => !missingOnly || !item.imported).map((item) => item.key),
      );
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private toggle(kind: "universe" | "character", key: string): void {
    const set = kind === "universe" ? this._universes : this._characters;
    if (set.has(key)) set.delete(key);
    else set.add(key);
    // Reassign so Lit sees the change on the private state field.
    if (kind === "universe") this._universes = new Set(set);
    else this._characters = new Set(set);
  }

  private selectAll(): void {
    if (!this._catalog) return;
    this._universes = new Set(this._catalog.universes.map((item) => item.name));
    this._characters = new Set(this._catalog.characters.map((item) => item.key));
  }

  private clearAll(): void {
    this._universes = new Set();
    this._characters = new Set();
  }

  private async run(skip: boolean): Promise<void> {
    if (this._busy) return;
    this._busy = true;
    this._error = "";
    const starter = this.mode === "starter";
    try {
      const report = await api.defaults.import({
        universes: skip ? [] : [...this._universes],
        characters: skip ? [] : [...this._characters],
        mode: !starter && this._overwrite ? "overwrite" : "skip",
      });
      for (const warning of [...(report.warnings ?? []), ...(report.characters.warnings ?? [])]) {
        toast(warning, "error");
      }
      publishChange("universes");
      publishChange("characters");
      const imported =
        report.universes.added +
        report.universes.updated +
        report.universes.overwritten +
        report.characters.added +
        report.characters.updated;
      toast(
        skip ? "starter import skipped" : `imported ${imported} default entr${imported === 1 ? "y" : "ies"}`,
        "success",
      );
      this.open = false;
      this.dispatchEvent(
        new CustomEvent("defaults-imported", { detail: report, bubbles: true, composed: true }),
      );
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private close(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private renderRows(
    kind: "universe" | "character",
    rows: Array<{ key: string; name: string; imported: boolean }>,
    selected: Set<string>,
  ) {
    if (rows.length === 0) {
      return html`<div class="empty">No shipped ${kind === "universe" ? "universes" : "characters"} found.</div>`;
    }
    return rows.map(
      (row) => html`
        <label class="row">
          <input
            type="checkbox"
            .checked=${selected.has(row.key)}
            @change=${() => this.toggle(kind, row.key)}
          />
          <span class="name">${row.name}</span>
          ${row.imported ? html`<span class="badge">already imported</span>` : null}
        </label>
      `,
    );
  }

  render() {
    if (!this.open) return null;
    const starter = this.mode === "starter";
    return html`
      <div class="box" role="dialog" aria-modal="true" aria-labelledby="defaults-title">
        <div>
          <h3 id="defaults-title">${starter ? "Choose starter content" : "Reload defaults"}</h3>
          <div class="hint">
            ${starter
              ? "Pick the shipped universes and characters this profile should start with. Everything is selected by default; skip to start empty."
              : "Add any shipped universes or characters missing from this profile. Existing entries stay untouched."}
          </div>
        </div>
        <div class="scroll">
          ${this._error ? html`<div class="error">${this._error}</div>` : null}
          ${this._catalog
            ? html`
                <section>
                  <div class="section-head">
                    <strong>Universes</strong>
                    <span class="badge">${this._universes.size} selected</span>
                  </div>
                  ${this.renderRows("universe", this._catalog.universes.map((item) => ({
                    key: item.name,
                    name: item.display_name || item.name,
                    imported: item.imported,
                  })), this._universes)}
                </section>
                <section>
                  <div class="section-head">
                    <strong>Characters</strong>
                    <span class="badge">${this._characters.size} selected</span>
                  </div>
                  ${this.renderRows("character", this._catalog.characters.map((item) => ({
                    key: item.key,
                    name: item.name || item.key,
                    imported: item.imported,
                  })), this._characters)}
                </section>
              `
            : html`<div class="hint">Loading…</div>`}
        </div>
        <div class="actions">
          <button type="button" @click=${this.selectAll} ?disabled=${!this._catalog || this._busy}>all</button>
          <button type="button" @click=${this.clearAll} ?disabled=${!this._catalog || this._busy}>clear</button>
          ${starter
            ? null
            : html`<label class="hint">
                <input
                  type="checkbox"
                  .checked=${this._overwrite}
                  @change=${(e: Event) => (this._overwrite = (e.target as HTMLInputElement).checked)}
                />
                overwrite existing
              </label>`}
          <span class="spacer"></span>
          ${starter
            ? html`<button type="button" @click=${() => void this.run(true)} ?disabled=${this._busy}>
                skip for now
              </button>`
            : html`<button type="button" @click=${this.close} ?disabled=${this._busy}>close</button>`}
          <button
            type="button"
            class="primary"
            @click=${() => void this.run(false)}
            ?disabled=${this._busy || !this._catalog}
          >
            ${this._busy ? "importing…" : starter ? "import selected" : "add missing"}
          </button>
        </div>
      </div>
    `;
  }
}

customElements.define("defaults-picker", DefaultsPicker);

declare global {
  interface HTMLElementTagNameMap {
    "defaults-picker": DefaultsPicker;
  }
}
