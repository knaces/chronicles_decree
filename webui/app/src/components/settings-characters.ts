import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import type { Character, LorebookSpec, UniverseCard, UniverseSummary } from "../api/types";
import { toast } from "../state/toast";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { confirmAction } from "./prompt-dialog";
import { downloadBlob, downloadJson } from "../state/download";
import "./virtual-list";
import "./ui-tabs";
import "./lorebook-entry-editor";
import "./universe-lorebook-tab";

type Sort = "name" | "updated";
type EditorTab = "general" | "content" | "entries" | "advanced";
type PersonaFilter = "all" | "persona" | "npc";

function blankDescription(): LorebookSpec {
  return {
    enabled: true,
    description: "",
    on_turn_count: 1,
    keyword: { list: [], fuzzy: false },
    scope: { chat: true, active_party: true },
  };
}

function blankNotes(name = ""): LorebookSpec {
  const display = displayName(name);
  return {
    enabled: true,
    description: "",
    transient: true,
    keyword: { list: display ? [display] : [], fuzzy: true },
    scope: { chat: true, active_party: false },
  };
}

function triggerOf(spec: LorebookSpec | null | undefined): LorebookSpec | undefined {
  if (!spec) return undefined;
  return { ...spec, description: "" };
}

// Character library: searchable/filterable list + one selected sheet.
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
    _tab: { state: true },
    _description: { state: true },
    _notes: { state: true },
    _entries: { state: true },
    _notesNameDefault: { state: true },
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
        max-width: 860px;
      }
      .editor-form label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      .editor-form label.check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .editor-form textarea {
        min-height: 3.4em;
      }
      .editor-form textarea.long {
        min-height: 7em;
      }
      .import {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px 8px;
        margin-bottom: 10px;
        max-width: 860px;
      }
      .import summary {
        cursor: pointer;
        font-size: 12px;
        color: var(--muted);
      }
      .import .row {
        height: auto;
        border: 0;
        padding: 6px 0;
        cursor: default;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      .tab-panel {
        display: grid;
        gap: 8px;
        min-width: 0;
      }
      .tab-panel[hidden] {
        display: none;
      }
      .content-block {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 6px;
        min-width: 0;
      }
      .content-block h4 {
        margin: 0;
        font-size: 13px;
      }
      .content-help {
        font-size: 11px;
        color: var(--muted);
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
  declare _tab: EditorTab;
  declare _description: LorebookSpec;
  declare _notes: LorebookSpec;
  declare _entries: Record<string, LorebookSpec>;
  declare _notesNameDefault: string;
  declare _error: string;
  declare _ok: string;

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
    this._tab = "general";
    this._description = blankDescription();
    this._notes = blankNotes();
    this._entries = {};
    this._notesNameDefault = "";
    this._error = "";
    this._ok = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [chars, universes] = await Promise.all([api.characters.list(), api.universes.list()]);
      this._characters = chars.characters;
      this._universes = universes.universes;
      if (this._selected !== null && !this._characters.some((c) => c.id === this._selected)) {
        this.selectCharacter(null, false);
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private field(form: HTMLFormElement, name: string): string {
    return (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  }

  private payload(form: HTMLFormElement): Partial<Character> & { name: string } {
    let config: Record<string, unknown> = {};
    const raw = this.field(form, "config");
    if (raw.trim()) config = JSON.parse(raw) as Record<string, unknown>;
    const name = this.field(form, "name").trim();
    const notes: LorebookSpec = { ...this._notes };
    const keywordList = notes.keyword?.list ?? [];
    const currentDefault = this._notesNameDefault.toLowerCase();
    const usesDefaultKeyword =
      keywordList.length === 0 ||
      (keywordList.length === 1 && keywordList[0].toLowerCase() === currentDefault);
    const display = displayName(name);
    if (usesDefaultKeyword && display) {
      notes.keyword = { ...notes.keyword, list: [display], fuzzy: notes.keyword?.fuzzy ?? true };
    }
    return {
      name,
      note: this.field(form, "note"),
      persona: (form.elements.namedItem("persona") as HTMLInputElement | null)?.checked ?? false,
      description: this._description.description,
      description_trigger: triggerOf(this._description),
      notes: notes.description,
      notes_trigger: triggerOf(notes),
      entries: this._entries,
      tags: this.field(form, "tags")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      config,
    };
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
    const q = this._query.trim().toLowerCase();
    const list = this._characters.filter((c) => {
      if (this._source === "user" && c.source) return false;
      if (this._source !== "all" && this._source !== "user" && c.source !== this._source) return false;
      if (this._tag !== "all" && !(c.tags ?? []).includes(this._tag)) return false;
      if (this._persona === "persona" && !c.persona) return false;
      if (this._persona === "npc" && c.persona) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
      displayName(c.name).toLowerCase().includes(q) ||
        (c.note ?? "").toLowerCase().includes(q) ||
        (c.description ?? "").toLowerCase().includes(q) ||
        (c.notes ?? "").toLowerCase().includes(q) ||
        (c.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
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

  private selectCharacter(id: number | null, resetTab = true): void {
    this._selected = id;
    const c = id === null ? undefined : this._characters.find((x) => x.id === id);
    const description = c?.description_trigger ?? blankDescription();
    const notes = c?.notes_trigger ?? blankNotes(c?.name ?? "");
    this._description = { ...description, description: c?.description ?? "" };
    this._notes = { ...notes, description: c?.notes ?? "" };
    this._entries = { ...(c?.entries ?? {}) };
    this._notesNameDefault = displayName(c?.name ?? "");
    if (resetTab) this._tab = "general";
  }

  private createNew(): void {
    this._error = "";
    this._ok = "";
    this.selectCharacter(null);
    requestAnimationFrame(() => {
      const input = this.renderRoot.querySelector('input[name="name"]') as HTMLInputElement | null;
      input?.focus();
    });
  }

  private async save(e: Event, existing?: Character): Promise<void> {
    e.preventDefault();
    this._error = "";
    this._ok = "";
    const form = e.target as HTMLFormElement;
    try {
      const payload = this.payload(form);
      const saved = existing
        ? await api.characters.update(existing.id, payload)
        : await api.characters.create(payload);
      toast(existing ? `saved ${displayName(saved.name)}` : `created ${displayName(saved.name)}`, "success");
      await this.load();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      this.selectCharacter(saved.id, false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async exportCharacter(character: Character): Promise<void> {
    try {
      const bundle = await api.exportBundle("character", character.name);
      downloadJson(`chronicles-character-${displayName(character.name)}.json`, bundle);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  /** Optional tar.zst archive: sheet + associated images. */
  private async exportCharacterBundle(character: Character): Promise<void> {
    try {
      const blob = await api.exportArchive("character", character.name);
      downloadBlob(`character_${displayName(character.name)}.tar.zst`, blob);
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
      if (this._selected === c.id) this.selectCharacter(null, false);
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
      <div class="row-main">
        <span class="row-name">${displayName(c.name)}</span>
        <span class="row-meta">${this.sourceLabel(c.source)}${c.persona ? " · persona" : ""}${(c.tags ?? []).length ? ` · ${(c.tags ?? []).join(", ")}` : ""}</span>
      </div>
      ${c.persona ? html`<span class="badge">persona</span>` : null}
      ${c.source ? html`<span class="badge">imported</span>` : null}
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

  private renderEditor() {
    const c = this._selected === null ? undefined : this._characters.find((x) => x.id === this._selected);
    const title = c ? `${displayName(c.name)} #${c.id}` : "New character";
    const key = c?.id ?? "new";
    const tabs = [
      { id: "general", label: "General" },
      { id: "content", label: "Content" },
      { id: "entries", label: "Entries" },
      { id: "advanced", label: "Advanced" },
    ];
    return html`
      <h3>${title}${c?.persona ? html` <span class="badge">persona</span>` : null}${c?.source ? html` <span class="badge">${this.sourceLabel(c.source)}</span>` : null}</h3>
      <ui-tabs
        .tabs=${tabs}
        .active=${this._tab}
        @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail as EditorTab)}
      ></ui-tabs>
      <form class="editor-form" @submit=${(e: Event) => this.save(e, c)}>
        <div class="tab-panel" ?hidden=${this._tab !== "general"}>
          <div class="form-grid">
            <label>name <input name="name" .value=${displayName(c?.name)} required /></label>
            <label>note <input name="note" .value=${c?.note ?? ""} /></label>
            <label>tags (comma) <input name="tags" .value=${(c?.tags ?? []).join(", ")} /></label>
            <label class="check">
              <input type="checkbox" name="persona" .checked=${c?.persona === true} />
              self persona (player character)
            </label>
          </div>
          <div class="hint">Personas are hidden from the party NPC picker and shown in the user-persona selector.</div>
        </div>

        <div class="tab-panel" ?hidden=${this._tab !== "content"}>
          <section class="content-block">
            <h4>Description <span class="hint">static · default every turn</span></h4>
            <div class="content-help">Baked into the cached reference block on rebuild. New triggers append once until then.</div>
            <lorebook-entry-editor
              .spec=${this._description}
              .name=${"description"}
              .entryKey=${`character:${key}:description`}
              .nameEditable=${false}
              .hideName=${true}
              .textLabel=${"description"}
              .showActions=${false}
              @spec-change=${(e: CustomEvent<LorebookSpec>) => (this._description = e.detail)}
            ></lorebook-entry-editor>
          </section>
          <section class="content-block">
            <h4>Notes <span class="hint">transient · fuzzy name</span></h4>
            <div class="content-help">Inserted in the transient reference block when the character name appears in the scanned window. match_turns keeps it sticky.</div>
            <lorebook-entry-editor
              .spec=${this._notes}
              .name=${"notes"}
              .entryKey=${`character:${key}:notes`}
              .nameEditable=${false}
              .hideName=${true}
              .textLabel=${"notes"}
              .showActions=${false}
              @spec-change=${(e: CustomEvent<LorebookSpec>) => (this._notes = e.detail)}
            ></lorebook-entry-editor>
          </section>
        </div>

        <div class="tab-panel" ?hidden=${this._tab !== "entries"}>
          <div class="hint">Optional extra lorebook entries for greater fidelity. These use the standard trigger fields.</div>
          <universe-lorebook-tab
            .entries=${this._entries}
            .universe=${`character:${key}`}
            @entries-change=${(e: CustomEvent<Record<string, LorebookSpec>>) => (this._entries = e.detail)}
          ></universe-lorebook-tab>
        </div>

        <div class="tab-panel" ?hidden=${this._tab !== "advanced"}>
          <label>config JSON <input name="config" .value=${JSON.stringify(c?.config ?? {})} /></label>
        </div>

        <div class="actions">
          <button type="submit">${c ? "save" : "create character"}</button>
          ${c ? html`
          <button type="button" @click=${() => this.exportCharacter(c)}>export JSON</button>
          <button type="button" title="Sheet + associated images (.tar.zst)" @click=${() => this.exportCharacterBundle(c)}>export bundle</button>
        ` : null}
          ${c ? html`<button type="button" @click=${() => this.deleteCharacter(c)}>delete</button>` : null}
        </div>
      </form>
    `;
  }

  render() {
    const characters = this.filtered();
    return html`
      <div class="sidebar">
        <div class="sidebar-head">
          <input
            placeholder="search name / note / description / tags…"
            .value=${this._query}
            @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
          />
          <button title="new character" @click=${this.createNew}>+</button>
        </div>
        <div class="filters">
          <select .value=${this._source} @change=${(e: Event) => (this._source = (e.target as HTMLSelectElement).value)}>
            <option value="all">all sources</option>
            <option value="user">user</option>
            ${this.sourceOptions().map((s) => html`<option value=${s}>${this.sourceLabel(s)}</option>`)}
          </select>
          <select .value=${this._tag} @change=${(e: Event) => (this._tag = (e.target as HTMLSelectElement).value)}>
            <option value="all">all tags</option>
            ${this.tagOptions().map((t) => html`<option value=${t}>${t}</option>`)}
          </select>
          <select .value=${this._persona} @change=${(e: Event) => (this._persona = (e.target as HTMLSelectElement).value as PersonaFilter)}>
            <option value="all">all characters</option>
            <option value="persona">personas</option>
            <option value="npc">NPCs</option>
          </select>
          <select .value=${this._sort} @change=${(e: Event) => (this._sort = (e.target as HTMLSelectElement).value as Sort)}>
            <option value="name">name A–Z</option>
            <option value="updated">recently updated</option>
          </select>
        </div>
        <div class="count">${characters.length} of ${this._characters.length} characters</div>
        <div class="list">
          ${characters.length
            ? html`<virtual-list
                .items=${characters}
                .rowHeight=${58}
                .selectedKey=${this._selected}
                .resetKey=${this.resetKey()}
                .renderItem=${this.renderRow}
              ></virtual-list>`
            : html`<div class="empty">No matching characters.</div>`}
        </div>
      </div>
      <div class="detail">
        <div class="detail-head"><h3>Characters</h3></div>
        <div class="detail-body">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this._ok ? html`<div class="status-ok">${this._ok}</div>` : null}
          ${this.renderImport()}
          ${this.renderEditor()}
        </div>
      </div>
    `;
  }
}

customElements.define("settings-characters", SettingsCharacters);
