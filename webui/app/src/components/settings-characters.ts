import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import type { Character, ImageAsset, UniverseCard, UniverseSummary } from "../api/types";
import { toast } from "../state/toast";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { characterAvatarURL } from "../state/entity-images";
import { confirmAction } from "./prompt-dialog";
import { downloadBlob, downloadJson } from "../state/download";
import { matchesSearch } from "../state/search";
import "./virtual-list";
import "./library-shell";
import "./entity-avatar";
import "./character-editor";

type Sort = "name" | "updated";
type PersonaFilter = "all" | "persona" | "npc";

// Character library: searchable/filterable list, selection, import, and
// save/delete/export calls. The editable sheet itself lives in
// <character-editor> (mirroring the universe library/editor split).
export class SettingsCharacters extends LitElement {
  static properties = {
    _characters: { state: true },
    _universes: { state: true },
    _universe: { state: true },
    _card: { state: true },
    _selected: { state: true },
    _query: { state: true },
    _source: { state: true },
    _tag: { state: true },
    _sort: { state: true },
    _persona: { state: true },
    _editorKey: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    libraryStyles,
    css`
      .import {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 6px 8px;
        margin-bottom: 10px;
        max-width: 900px;
      }
      .import summary {
        cursor: pointer;
        font-size: var(--font-label);
        color: var(--muted);
      }
      .import .row {
        height: auto;
        border: 0;
        padding: 6px 0;
        cursor: default;
      }
      .editor-actions {
        max-width: 900px;
        margin-top: 10px;
        padding-top: 8px;
        border-top: 1px solid var(--border);
      }
    `,
  ];

  declare _characters: Character[];
  declare _universes: UniverseSummary[];
  declare _universe: string;
  declare _card: UniverseCard | null;
  declare _selected: number | null;
  declare _query: string;
  declare _source: string;
  declare _tag: string;
  declare _sort: Sort;
  declare _persona: PersonaFilter;
  declare _editorKey: string;
  declare _error: string;
  private newCount = 0;
  private editorEpoch = 0;

  constructor() {
    super();
    this._characters = [];
    this._universes = [];
    this._universe = "";
    this._card = null;
    this._selected = null;
    this._query = "";
    this._source = "all";
    this._tag = "all";
    this._sort = "name";
    this._persona = "all";
    this._editorKey = "";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async reloadTemplates(): Promise<void> {
    this._error = "";
    try {
      const report = await api.characters.reload();
      await this.load();
      if (this._selected !== null) this.selectCharacter(this._selected);
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      const summary = `+${report.added} added, ${report.updated} updated, ${report.duplicates} unchanged, ${report.skipped} kept`;
      toast(`character templates: ${summary}`, "success");
      if (report.warnings?.length) {
        this._error = report.warnings.join("\n");
        toast(`${report.warnings.length} template warning(s) — see the detail pane`, "error");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async load(): Promise<void> {
    try {
      const [chars, universes] = await Promise.all([api.characters.list(), api.universes.list()]);
      this._characters = chars.characters;
      this._universes = universes.universes;
      if (this._selected !== null && !this._characters.some((c) => c.id === this._selected)) {
        this.selectCharacter(null);
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private sourceLabel(source?: string): string {
    if (!source) return "user";
    return source.startsWith("universe:")
      ? displayName(source.slice("universe:".length))
      : source;
  }

  private sourceOptions(): string[] {
    const sources = new Set<string>();
    for (const c of this._characters) if (c.source) sources.add(c.source);
    return [...sources].sort();
  }

  private tagOptions(): string[] {
    const tags = new Set<string>();
    for (const c of this._characters) for (const tag of c.tags ?? []) tags.add(tag);
    return [...tags].sort();
  }

  private filtered(): Character[] {
    const list = this._characters.filter((c) => {
      if (this._source === "user" && c.source) return false;
      if (this._source !== "all" && this._source !== "user" && c.source !== this._source) return false;
      if (this._tag !== "all" && !(c.tags ?? []).includes(this._tag)) return false;
      if (this._persona === "persona" && !c.persona) return false;
      if (this._persona === "npc" && c.persona) return false;
      return matchesSearch(
        [c.name, displayName(c.name), c.note, c.description?.content, c.notes?.content, ...(c.tags ?? [])],
        this._query,
      );
    });
    return list.sort((a, b) =>
      this._sort === "updated"
        ? (b.updated_at ?? 0) - (a.updated_at ?? 0)
        : displayName(a.name).localeCompare(displayName(b.name)),
    );
  }

  private resetKey(): string {
    return `${this._query}|${this._source}|${this._tag}|${this._sort}|${this._persona}`;
  }

  private selectedCharacter(): Character | undefined {
    return this._selected === null
      ? undefined
      : this._characters.find((c) => c.id === this._selected);
  }

  private selectCharacter(id: number | null): void {
    this._selected = id;
    this._editorKey = `${id ?? "new"}#${++this.editorEpoch}`;
  }

  private createNew(): void {
    this._error = "";
    this.selectCharacter(null);
    requestAnimationFrame(() => {
      const editor = this.renderRoot.querySelector("character-editor") as
        | (HTMLElement & { focusName?: () => void })
        | null;
      editor?.focusName?.();
    });
  }

  private async saveCharacter(
    e: CustomEvent<Partial<Character> & { name: string }>,
  ): Promise<void> {
    this._error = "";
    const existing = this.selectedCharacter();
    const payload = e.detail;
    if (!payload.name.trim()) {
      toast("character name is required", "error");
      return;
    }
    try {
      const saved = existing
        ? await api.characters.update(existing.id, payload)
        : await api.characters.create(payload);
      toast(existing ? `saved ${displayName(saved.name)}` : `created ${displayName(saved.name)}`, "success");
      await this.load();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      this.selectCharacter(saved.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Keep the list avatar in step with gallery edits before the next save. */
  private onEditorImages(e: CustomEvent<ImageAsset[]>): void {
    const id = this._selected;
    if (id === null) return;
    this._characters = this._characters.map((c) =>
      c.id === id ? { ...c, images: e.detail } : c,
    );
    void store.refreshCharacters();
    sync.post({ type: "CHARACTERS_CHANGED" });
  }

  private async exportCharacter(c: Character): Promise<void> {
    try {
      const bundle = await api.exportBundle("character", c.name);
      downloadJson(`chronicles-character-${displayName(c.name)}.json`, bundle);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Optional tar.zst archive: sheet + associated images. */
  private async exportCharacterBundle(c: Character): Promise<void> {
    try {
      const blob = await api.exportArchive("character", c.name);
      downloadBlob(`character_${displayName(c.name)}.tar.zst`, blob);
      toast("character bundle downloaded", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private async deleteCharacter(c: Character): Promise<void> {
    if (!(await confirmAction(
      "Delete character",
      `Delete character "${displayName(c.name)}"? Party/card references will dangle.`,
      true,
      "Delete",
    ))) return;
    try {
      await api.characters.remove(c.id);
      toast(`deleted ${displayName(c.name)}`, "success");
      if (this._selected === c.id) this.selectCharacter(null);
      await this.load();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async chooseUniverse(name: string): Promise<void> {
    this._universe = name;
    this._card = null;
    if (!name) return;
    try {
      this._card = await api.universes.get(name);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async importCard(): Promise<void> {
    const key = (this.renderRoot.querySelector("#charKey") as HTMLSelectElement | null)?.value ?? "";
    if (!this._universe || !key) return;
    try {
      const imported = await api.characters.import(this._universe, key);
      toast(`imported ${displayName(imported.name)}`, "success");
      await this.load();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      this.selectCharacter(imported.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private renderRow = (c: Character, selectedKey: string | number | null) => html`
    <div class="row ${selectedKey === c.id ? "selected" : ""}" @click=${() => this.selectCharacter(c.id)}>
      <entity-avatar .src=${characterAvatarURL(c.id, c.images)} .name=${displayName(c.name)} .size=${40}></entity-avatar>
      <div class="row-main">
        <span class="row-name">${displayName(c.name)}</span>
        <span class="row-meta">${this.sourceLabel(c.source)}${c.persona ? " · persona" : ""}${c.version ? ` · v${c.version}` : ""}${(c.tags ?? []).length ? ` · ${(c.tags ?? []).join(", ")}` : ""}</span>
      </div>
      ${c.persona ? html`<span class="badge">persona</span>` : null}
      ${c.source ? html`<span class="badge">${c.source === "template" ? "template" : "imported"}</span>` : null}
    </div>
  `;

  private renderImport() {
    return html`
      <details class="import">
        <summary>Import from universe</summary>
        <div class="row">
          <select @change=${(e: Event) => this.chooseUniverse((e.target as HTMLSelectElement).value)}>
            <option value="">select universe…</option>
            ${this._universes.map((u) => html`<option value=${u.name}>${displayName(u.name)}</option>`)}
          </select>
          <select id="charKey" ?disabled=${!(this._card?.characters?.length)}>
            ${(this._card?.characters ?? []).map((c) => html`<option value=${c.key}>${c.name}</option>`)}
          </select>
          <button ?disabled=${!(this._card?.characters?.length)} @click=${this.importCard}>import</button>
        </div>
      </details>
    `;
  }

  private renderActions(c: Character) {
    return html`
      <div class="actions-bar editor-actions">
        <button type="button" @click=${() => this.exportCharacter(c)}>export JSON</button>
        <button type="button" title="Sheet + associated images (.tar.zst)" @click=${() => this.exportCharacterBundle(c)}>export bundle</button>
        <span class="spacer"></span>
        <button type="button" class="danger" @click=${() => this.deleteCharacter(c)}>delete</button>
      </div>
    `;
  }

  private renderEditor() {
    const c = this.selectedCharacter();
    return html`
      <character-editor
        .character=${c ?? null}
        .existing=${!!c}
        .imagesEditable=${!!c}
        .sourceLabel=${c ? this.sourceLabel(c.source) : ""}
        .editorKey=${this._editorKey}
        @save=${this.saveCharacter}
        @images-change=${this.onEditorImages}
      ></character-editor>
      ${c ? this.renderActions(c) : null}
    `;
  }

  render() {
    const characters = this.filtered();
    return html`
      <library-shell
        title="Characters"
        .count=${characters.length}
        .total=${this._characters.length}
        unit="characters"
        .query=${this._query}
        searchPlaceholder="search name / note / description / tags…"
        createTitle="new character"
        emptyList="No matching characters."
        @library-search=${(e: CustomEvent<string>) => (this._query = e.detail)}
        @library-create=${this.createNew}
      >
        <select
          slot="filters"
          .value=${this._source}
          @change=${(e: Event) => (this._source = (e.target as HTMLSelectElement).value)}
        >
          <option value="all">all sources</option>
          <option value="user">user</option>
          ${this.sourceOptions().map((s) => html`<option value=${s}>${this.sourceLabel(s)}</option>`)}
        </select>
        <select
          slot="filters"
          .value=${this._tag}
          @change=${(e: Event) => (this._tag = (e.target as HTMLSelectElement).value)}
        >
          <option value="all">all tags</option>
          ${this.tagOptions().map((t) => html`<option value=${t}>${t}</option>`)}
        </select>
        <select
          slot="filters"
          .value=${this._persona}
          @change=${(e: Event) => (this._persona = (e.target as HTMLSelectElement).value as PersonaFilter)}
        >
          <option value="all">all characters</option>
          <option value="persona">personas</option>
          <option value="npc">NPCs</option>
        </select>
        <select
          slot="filters"
          .value=${this._sort}
          @change=${(e: Event) => (this._sort = (e.target as HTMLSelectElement).value as Sort)}
        >
          <option value="name">name A–Z</option>
          <option value="updated">recently updated</option>
        </select>
        <button
          slot="filters"
          title="reload templates/character/*/*.json and apply them to template-sourced sheets"
          @click=${this.reloadTemplates}
        >reload templates</button>
        ${characters.length
          ? html`<virtual-list
              slot="list"
              .items=${characters}
              .rowHeight=${58}
              .selectedKey=${this._selected}
              .resetKey=${this.resetKey()}
              .renderItem=${this.renderRow}
            ></virtual-list>`
          : null}
        <div slot="detail">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this.renderImport()}
          ${this.renderEditor()}
        </div>
      </library-shell>
    `;
  }
}

customElements.define("settings-characters", SettingsCharacters);
