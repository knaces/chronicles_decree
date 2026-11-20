import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import type { UniverseCard, UniverseSummary } from "../api/types";
import { toast } from "../state/toast";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { confirmAction } from "./prompt-dialog";
import { downloadBlob, downloadJson } from "../state/download";
import { validateCardNames } from "../state/universe-form";
import { universeImageURL } from "../state/entity-images";
import "./pick-panel";
import "./universe-editor";
import "./library-shell";
import type { PickFilterOption, PickItem, PickSortOption } from "./pick-panel";
import { PICK_SORTS } from "./pick-panel";

const UNIVERSE_SORTS: PickSortOption[] = [
  ...PICK_SORTS,
  {
    key: "instructions",
    label: "Most instructions",
    compare: (a, b) =>
      (b.values?.instructions ?? 0) - (a.values?.instructions ?? 0) ||
      a.label.localeCompare(b.label),
  },
  {
    key: "scenarios",
    label: "Most scenarios",
    compare: (a, b) =>
      (b.values?.scenarios ?? 0) - (a.values?.scenarios ?? 0) ||
      a.label.localeCompare(b.label),
  },
];

function blankUniverse(): UniverseCard {
  return { name: "", note: "", instructions: [], post_instructions: [], scenarios: [] };
}

// Universe library: searchable list, selection, copy/delete, and card
// preview. The editable card itself lives in <universe-editor>.
export class SettingsUniverses extends LitElement {
  static properties = {
    _universes: { state: true },
    _selected: { state: true },
    _card: { state: true },
    _editing: { state: true },
    _editorKey: { state: true },
    _warnings: { state: true },
    _error: { state: true },
    _visible: { state: true },
    _copyName: { state: true },
  };

  static styles = [
    sharedStyles,
    libraryStyles,
    css`
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
        max-width: 900px;
      }
      .actions input {
        width: 220px;
      }
      .preview {
        margin-top: 12px;
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px 8px;
        max-width: 900px;
      }
      .preview summary {
        cursor: pointer;
        font-size: 12px;
        color: var(--muted);
      }
      .preview section {
        margin-top: 8px;
        display: grid;
        gap: 4px;
        font-size: 12px;
      }
      .preview h4 {
        margin: 0;
        font-size: 12px;
        color: var(--muted);
      }
      .preview .row {
        height: auto;
        border: 0;
        padding: 2px 0;
        cursor: default;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
    `,
  ];

  declare _universes: UniverseSummary[];
  declare _selected: string;
  declare _card: UniverseCard | null;
  declare _editing: UniverseCard | null;
  declare _editorKey: string;
  declare _warnings: string[];
  declare _error: string;
  declare _visible: number;
  declare _copyName: string;
  private newCount = 0;
  private editorEpoch = 0;

  constructor() {
    super();
    this._universes = [];
    this._selected = "";
    this._card = null;
    this._editing = null;
    this._editorKey = "";
    this._warnings = [];
    this._error = "";
    this._visible = 0;
    this._copyName = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const res = await api.universes.list();
      this._universes = res.universes;
      if (this._selected && !this._universes.some((u) => u.name === this._selected)) {
        this.resetEditor();
      }
      if (!this._selected && !this._editing && this._universes.length > 0) {
        await this.select(this._universes[0].name);
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private resetEditor(): void {
    this._selected = "";
    this._card = null;
    this._editing = null;
    this._editorKey = "";
    this._copyName = "";
  }

  private async select(name: string): Promise<void> {
    this._selected = name;
    this._card = null;
    this._editing = null;
    this._editorKey = `${name}#${++this.editorEpoch}`;
    this._copyName = "";
    if (!name) return;
    try {
      const card = await api.universes.get(name);
      this._card = card;
      this._editing = { ...card };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private newUniverse(): void {
    this._selected = "";
    this._card = null;
    this._copyName = "";
    this._error = "";
    this._editing = blankUniverse();
    this._editorKey = `new:${++this.newCount}#${++this.editorEpoch}`;
    requestAnimationFrame(() => {
      const editor = this.renderRoot.querySelector("universe-editor") as
        | (HTMLElement & { focusName?: () => void })
        | null;
      editor?.focusName?.();
    });
  }

  private async reload(): Promise<void> {
    this._warnings = [];
    this._error = "";
    try {
      const res = await api.universes.reload();
      this._warnings = res.warnings;
      toast(`reloaded ${res.count} universe(s)`, "success");
      await this.load();
      if (this._selected) await this.select(this._selected);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private universeItems(): PickItem[] {
    return this._universes.map((u) => {
      const source = u.source === "template" ? "template" : "user";
      return {
        key: u.name,
        label: displayName(u.name),
        meta: `${u.instruction_sets} instruction${u.instruction_sets === 1 ? "" : "s"} · ${u.scenarios} scenario${u.scenarios === 1 ? "" : "s"}`,
        note: u.note,
        icon: u.image ? universeImageURL(u.name, u.image) : "",
        avatar: true,
        tags: [`source:${source}`, ...(u.tags ?? []).map((tag) => `tag:${tag}`)],
        values: { instructions: u.instruction_sets, scenarios: u.scenarios },
        keywords: [u.name],
      };
    });
  }

  /** Source and tag chips; every group must match, tags OR within the group. */
  private universeFilters(): PickFilterOption[] {
    const items = this.universeItems();
    const count = (key: string) =>
      items.filter((item) => item.tags?.includes(key)).length;
    const filters: PickFilterOption[] = [
      { key: "source:user", label: "user", count: count("source:user"), group: "source" },
      {
        key: "source:template",
        label: "template",
        count: count("source:template"),
        group: "source",
      },
    ];
    const tags = new Set<string>();
    for (const u of this._universes) for (const tag of u.tags ?? []) tags.add(tag);
    for (const tag of [...tags].sort()) {
      filters.push({
        key: `tag:${tag}`,
        label: `#${tag}`,
        count: count(`tag:${tag}`),
        group: "tag",
      });
    }
    return filters.filter((filter) => (filter.count ?? 0) > 0);
  }

  private universeTagPool(): string[] {
    const tags = new Set<string>();
    for (const u of this._universes) for (const tag of u.tags ?? []) tags.add(tag);
    return [...tags].sort();
  }

  private onEdit = (e: CustomEvent<UniverseCard>): void => {
    this._editing = e.detail;
    // Keep the list avatar in step with gallery edits before the next save.
    if (this._card) {
      const name = this._card.name;
      const image = e.detail.images?.[0]?.file ?? "";
      this._universes = this._universes.map((u) => (u.name === name ? { ...u, image } : u));
    }
  };

  private summaryFor(name: string): UniverseSummary | undefined {
    return this._universes.find((u) => u.name === name);
  }

  private async saveUniverse(e: CustomEvent<UniverseCard>): Promise<void> {
    const card = e.detail;
    // The prefix is immutable; saving an existing card targets its
    // canonical name even though the form shows the display name.
    const editing = this._card;
    if (editing) card.name = editing.name;
    const name = card.name.trim();
    if (!name) {
      toast("universe name is required", "error");
      return;
    }
    const invalid = validateCardNames(
      card.instructions ?? [],
      card.post_instructions ?? [],
      card.scenarios ?? [],
    );
    if (invalid) {
      toast(invalid, "error");
      return;
    }
    this._error = "";
    try {
      const exists = editing ? true : this._universes.some((u) => u.name === name);
      const saved = await api.universes.save(name, card, exists);
      toast(`saved ${displayName(saved.name)}`, "success");
      await this.load();
      await this.select(saved.name);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async copyUniverse(): Promise<void> {
    if (!this._card) return;
    const name = this._copyName.trim();
    if (!name) return;
    this._error = "";
    try {
      const copied = await api.universes.copy(this._card.name, name);
      toast(`copied to ${displayName(copied.name)}`, "success");
      this._copyName = "";
      await this.load();
      await this.select(copied.name);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async exportUniverse(): Promise<void> {
    if (!this._card) return;
    try {
      const bundle = await api.exportBundle("universe", this._card.name);
      downloadJson(`chronicles-universe-${displayName(this._card.name)}.json`, bundle);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Optional tar.zst archive: card + characters + assets. */
  private async exportUniverseBundle(): Promise<void> {
    if (!this._card) return;
    try {
      const blob = await api.exportArchive("universe", this._card.name);
      downloadBlob(`universe_${displayName(this._card.name)}.tar.zst`, blob);
      toast("universe bundle downloaded", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async deleteUniverse(): Promise<void> {
    if (!this._card) return;
    const name = this._card.name;
    if (
      !(await confirmAction(
        "Delete universe",
        `Delete universe "${displayName(name)}"? This removes its folder (universe.json, characters, assets). Chats using it keep running without the card.`,
        true,
        "Delete",
      ))
    ) {
      return;
    }
    this._error = "";
    try {
      await api.universes.remove(name);
      toast(`deleted ${displayName(name)}`, "success");
      this.resetEditor();
      await this.load();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async importCard(key: string): Promise<void> {
    if (!this._selected) return;
    try {
      const c = await api.characters.import(this._selected, key);
      toast(`imported ${displayName(c.name)}`, "success");
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private renderActions() {
    return html`
      <div class="actions">
        ${this._copyName
          ? html`
              <input
                .value=${this._copyName}
                placeholder="new universe name"
                @input=${(e: Event) => (this._copyName = (e.target as HTMLInputElement).value)}
              />
              <button type="button" @click=${this.copyUniverse}>copy</button>
              <button type="button" @click=${() => (this._copyName = "")}>cancel</button>
            `
          : html`<button type="button" @click=${() => (this._copyName = `${this._card?.name ?? ""} Copy`)}>copy to new name</button>`}
        <button type="button" @click=${this.exportUniverse}>export JSON</button>
          <button type="button" title="Card + characters + assets (.tar.zst)" @click=${this.exportUniverseBundle}>export bundle</button>
        <button type="button" @click=${this.deleteUniverse}>delete</button>
      </div>
    `;
  }

  private renderPreview() {
    const card = this._card;
    if (!card) return null;
    return html`
      <details class="preview">
        <summary>Card contents (character cards)</summary>
        <section>
          <h4>Character cards</h4>
          ${(card.characters ?? []).length
            ? (card.characters ?? []).map(
                (c) => html`<div class="row">
                  <span>${c.name}</span>
                  <span class="muted">${c.key}</span>
                  <button @click=${() => this.importCard(c.key)}>import</button>
                </div>`,
              )
            : html`<div class="muted">none</div>`}
        </section>
      </details>
    `;
  }

  private renderEditor() {
    const card = this._editing;
    if (!card) return html`<div class="empty">Select a universe or create one.</div>`;
    const existing = this._card !== null && this._card.name === card.name;
    return html`
      <universe-editor
        .card=${card}
        .existing=${existing}
        .imagesEditable=${existing && this.summaryFor(card.name)?.source !== "template"}
        .tagOptions=${this.universeTagPool()}
        .editorKey=${this._editorKey}
        @edit=${this.onEdit}
        @save=${this.saveUniverse}
      ></universe-editor>
      ${existing ? this.renderActions() : null}
      ${this.renderPreview()}
    `;
  }

  render() {
    return html`
      <library-shell
        title=${this._card ? `Universe: ${this._card.name}` : this._editing ? "New universe" : "Universes"}
        list-title="Universes"
        own-search
        .count=${this._visible}
        .total=${this._universes.length}
        unit="universes"
        createTitle="new universe"
        emptyList="No matching universes."
        @library-create=${this.newUniverse}
      >
        <button slot="filters" title="reload template folders" @click=${this.reload}>reload</button>
        <pick-panel
          slot="list"
          .items=${this.universeItems()}
          .selectedKey=${this._selected}
          .sorts=${UNIVERSE_SORTS}
          .filters=${this.universeFilters()}
          .resetKey=${"universes"}
          row-height="58"
          search-placeholder="search name / note / tags…"
          empty-text="No universes."
          no-results-text="No matching universes."
          @select=${(e: CustomEvent<string>) => void this.select(e.detail)}
          @visible-change=${(e: CustomEvent<{ count: number }>) =>
            (this._visible = e.detail.count)}
        ></pick-panel>
        ${this._warnings.length
          ? html`<span slot="detail-actions" class="badge">${this._warnings.length} warning(s)</span>`
          : null}
        <div slot="detail">
          ${this._warnings.map((w) => html`<div class="status-error">${w}</div>`)}
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this.renderEditor()}
        </div>
      </library-shell>
    `;
  }
}

customElements.define("settings-universes", SettingsUniverses);
