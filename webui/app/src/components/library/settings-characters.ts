import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles, libraryStyles } from "../ui/styles";
import { api } from "../../api/client";
import { characterSourceKey, characterSourceLabel, displayName } from "../../api/naming";
import type { Character, GuidedCardResult, ImageAsset, UniverseCard, UniverseSummary } from "../../api/types";
import { toast } from "../../state/toast";
import { store } from "../../state/store";
import { publishChange, subscribeChange } from "../../state/changes";
import { characterAvatarURL } from "../../state/entity-images";
import { confirmAction } from "../overlays/prompt-dialog";
import { downloadBlob, downloadJson } from "../../state/download";
import "../ui/ui-pick-panel";
import "./library-shell";
import "./character-editor";
import "./guided-card-form";
import "../ui/ui-picker";
import type { PickFilterOption, PickItem, PickSortOption } from "../ui/ui-pick-panel";
import { PICK_SORTS } from "../ui/ui-pick-panel";
import { errorMessage } from "../../api/errors";

const CHARACTER_SORTS: PickSortOption[] = [
  ...PICK_SORTS,
  {
    key: "updated",
    label: "Recently updated",
    compare: (a, b) =>
      (b.values?.updated ?? 0) - (a.values?.updated ?? 0) ||
      a.label.localeCompare(b.label),
  },
];

// Character library: searchable/filterable list, selection, import, and
// save/delete/export calls. The editable sheet itself lives in
// <character-editor> (mirroring the universe library/editor split).
export class SettingsCharacters extends LitElement {
  static properties = {
    _characters: { state: true },
    _universes: { state: true },
    _universe: { state: true },
    _importCardKey: { state: true },
    _card: { state: true },
    _selected: { state: true },
    _visible: { state: true },
    _editorKey: { state: true },
    _error: { state: true },
    _draft: { state: true },
    _guidedOpen: { state: true },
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
      .import ui-picker {
        flex: 1 1 180px;
        min-width: 0;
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
  declare _importCardKey: string;
  declare _card: UniverseCard | null;
  declare _selected: number | null;
  declare _visible: number;
  declare _editorKey: string;
  declare _error: string;
  declare _draft: Character | null;
  declare _guidedOpen: boolean;
  private editorEpoch = 0;

  constructor() {
    super();
    this._characters = [];
    this._universes = [];
    this._universe = "";
    this._importCardKey = "";
    this._card = null;
    this._selected = null;
    this._visible = 0;
    this._editorKey = "";
    this._error = "";
    this._draft = null;
    this._guidedOpen = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.detachChanges = subscribeChange(
      "characters",
      () => void this.load(),
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this.detachChanges?.();
    this.detachChanges = undefined;
    super.disconnectedCallback();
  }

  private detachChanges?: () => void;

  private async reloadTemplates(): Promise<void> {
    this._error = "";
    try {
      const report = await api.characters.reload();
      await this.load();
      if (this._selected !== null) this.selectCharacter(this._selected);
      await store.refreshCharacters();
      publishChange("characters");
      const summary = `+${report.added} added, ${report.updated} updated, ${report.duplicates} unchanged, ${report.skipped} kept`;
      toast(`character templates: ${summary}`, "success");
      if (report.warnings?.length) {
        this._error = report.warnings.join("\n");
        toast(`${report.warnings.length} template warning(s) — see the detail pane`, "error");
      }
    } catch (err) {
      const message = errorMessage(err);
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
      this._error = errorMessage(err);
    }
  }

  private sourceLabel(source?: string): string {
    return characterSourceLabel(source);
  }

  private sourceKey(source?: string): string {
    return characterSourceKey(source);
  }

  private characterItems(): PickItem[] {
    return this._characters.map((c) => ({
      key: String(c.id),
      label: displayName(c.name),
      meta: `${this.sourceLabel(c.source)}${c.persona ? " · persona" : ""}${c.version ? ` · v${c.version}` : ""}${c.created ? ` · created ${c.created}` : ""}`,
      note: c.note,
      icon: characterAvatarURL(c.id, c.images),
      avatar: true,
      tags: [
        this.sourceKey(c.source),
        `persona:${c.persona ? "persona" : "npc"}`,
        ...(c.tags ?? []).map((tag) => `tag:${tag}`),
      ],
      badges: [
        ...(c.persona ? ["persona"] : []),
        ...(c.source ? [c.source === "template" ? "template" : "imported"] : []),
      ],
      values: { updated: c.updated_at ?? 0 },
      keywords: [c.name, c.description?.content ?? "", c.notes?.content ?? ""],
    }));
  }

  /** Persona, source, and tag chips; every group must match. */
  private characterFilters(): PickFilterOption[] {
    const items = this.characterItems();
    const count = (key: string) =>
      items.filter((item) => item.tags?.includes(key)).length;
    const filters: PickFilterOption[] = [
      {
        key: "persona:persona",
        label: "personas",
        count: count("persona:persona"),
        group: "persona",
      },
      {
        key: "persona:npc",
        label: "NPCs",
        count: count("persona:npc"),
        group: "persona",
      },
    ];
    const sources = new Set<string>();
    for (const c of this._characters) sources.add(this.sourceKey(c.source));
    for (const key of [...sources].sort()) {
      const raw = key.slice("source:".length);
      const label =
        raw === "user"
          ? "user"
          : raw.startsWith("universe:")
            ? `universe: ${displayName(raw.slice("universe:".length))}`
            : raw;
      filters.push({ key, label, count: count(key), group: "source" });
    }
    const tags = new Set<string>();
    for (const c of this._characters) for (const tag of c.tags ?? []) tags.add(tag);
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

  private selectedCharacter(): Character | undefined {
    return this._selected === null
      ? undefined
      : this._characters.find((c) => c.id === this._selected);
  }

  private selectCharacter(id: number | null): void {
    this._selected = id;
    this._draft = null;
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

  private openGuided(): void {
    this._guidedOpen = true;
  }

  private closeGuided(): void {
    this._guidedOpen = false;
  }

  /** Loads a validated draft into the new-character editor; saving stays manual. */
  private onGuided(e: CustomEvent<GuidedCardResult>): void {
    this._guidedOpen = false;
    const result = e.detail;
    if (result.kind !== "character" || !result.character) return;
    this._error = "";
    this._selected = null;
    const name = result.name ?? result.character.name;
    this._draft = { ...result.character, name };
    this._editorKey = `guided:${++this.editorEpoch}`;
    toast(`drafted ${name} — review and save`, "success");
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
      this._draft = null;
      await this.load();
      await store.refreshCharacters();
      publishChange("characters");
      this.selectCharacter(saved.id);
    } catch (err) {
      const message = errorMessage(err);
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
    publishChange("characters");
  }

  private async exportCharacter(c: Character): Promise<void> {
    try {
      const bundle = await api.exportBundle("character", c.name);
      downloadJson(`chronicles-character-${displayName(c.name)}.json`, bundle);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  /** Optional tar.zst archive: sheet + associated images. */
  private async exportCharacterBundle(c: Character): Promise<void> {
    try {
      const blob = await api.exportArchive("character", c.name);
      downloadBlob(`character_${displayName(c.name)}.tar.zst`, blob);
      toast("character bundle downloaded", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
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
      publishChange("characters");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async chooseUniverse(name: string): Promise<void> {
    this._universe = name;
    this._card = null;
    this._importCardKey = "";
    if (!name) return;
    try {
      this._card = await api.universes.get(name);
      this._importCardKey = this._card.characters?.[0]?.key ?? "";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private async importCard(): Promise<void> {
    const key = this._importCardKey;
    if (!this._universe || !key) return;
    try {
      const imported = await api.characters.import(this._universe, key);
      toast(`imported ${displayName(imported.name)}`, "success");
      await this.load();
      await store.refreshCharacters();
      publishChange("characters");
      this.selectCharacter(imported.id);
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private renderImport() {
    return html`
      <details class="import">
        <summary>Import from universe</summary>
        <div class="row">
          <ui-picker
            .items=${this._universes.map((u) => ({
              key: u.name,
              label: displayName(u.name),
            }))}
            .value=${this._universe}
            searchable
            placeholder="select universe…"
            @change=${(event: CustomEvent<{ key: string | number }>) =>
              void this.chooseUniverse(String(event.detail.key))}
          ></ui-picker>
          <ui-picker
            .items=${(this._card?.characters ?? []).map((c) => ({
              key: c.key,
              label: c.name,
            }))}
            .value=${this._importCardKey}
            searchable
            placeholder="select character…"
            ?disabled=${!(this._card?.characters?.length)}
            @change=${(event: CustomEvent<{ key: string | number }>) =>
              (this._importCardKey = String(event.detail.key))}
          ></ui-picker>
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

  private characterTagPool(): string[] {
    const tags = new Set<string>();
    for (const c of this._characters) for (const tag of c.tags ?? []) tags.add(tag);
    return [...tags].sort();
  }

  private renderEditor() {
    const c = this.selectedCharacter();
    const shown = c ?? this._draft;
    return html`
      <character-editor
        .character=${shown ?? null}
        .existing=${!!c}
        .imagesEditable=${!!c}
        .sourceLabel=${c ? this.sourceLabel(c.source) : ""}
        .tagOptions=${this.characterTagPool()}
        .editorKey=${this._editorKey}
        @save=${this.saveCharacter}
        @images-change=${this.onEditorImages}
      ></character-editor>
      ${c ? this.renderActions(c) : null}
    `;
  }

  render() {
    return html`
      <library-shell
        heading="Characters"
        list-title="Characters"
        own-search
        .count=${this._visible}
        .total=${this._characters.length}
        unit="characters"
        createTitle="new character"
        emptyList="No matching characters."
        @library-create=${this.createNew}
      >
        <button
          slot="filters"
          title="draft a character with a chat model"
          @click=${this.openGuided}
        >guided draft</button>
        <button
          slot="filters"
          title="reload defaults/character/*/*.json and apply them to template-sourced sheets"
          @click=${this.reloadTemplates}
        >reload templates</button>
        <pick-panel
          slot="list"
          .items=${this.characterItems()}
          .selectedKey=${this._selected}
          .sorts=${CHARACTER_SORTS}
          .filters=${this.characterFilters()}
          .resetKey=${"characters"}
          row-height="58"
          search-placeholder="search name / note / description / tags…"
          empty-text="No characters."
          no-results-text="No matching characters."
          @select=${(e: CustomEvent<string>) => this.selectCharacter(Number(e.detail))}
          @visible-change=${(e: CustomEvent<{ count: number }>) =>
            (this._visible = e.detail.count)}
        ></pick-panel>
        <div slot="detail">
          ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
          ${this.renderImport()}
          ${this.renderEditor()}
        </div>
      </library-shell>
      ${this._guidedOpen
        ? html`<guided-card-form
            @guided-close=${this.closeGuided}
            @guided-generated=${this.onGuided}
          ></guided-card-form>`
        : null}
    `;
  }
}

customElements.define("settings-characters", SettingsCharacters);
