import { LitElement, html, css } from "lit";
import { sharedStyles, libraryStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import type { GuidedCardResult, UniverseCard, UniverseSummary } from "../../api/types";
import { toast } from "../../state/toast";
import { publishChange, subscribeChange } from "../../state/changes";
import { confirmAction, promptText } from "../overlays/prompt-dialog";
import { downloadBlob, downloadJson } from "../../state/download";
import { validateCardNames } from "../../state/universe-form";
import { universeImageURL } from "../../state/entity-images";
import "../ui/pick-panel";
import "./universe-editor";
import "./library-shell";
import "./guided-card-form";
import type { PickFilterOption, PickItem, PickSortOption } from "../ui/pick-panel";
import { PICK_SORTS } from "../ui/pick-panel";
import { errorMessage } from "../../api/errors";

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

// Universe library: searchable list, selection, copy/delete, and the
// <universe-editor> card. Character cards live on the editor's Characters tab.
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
    _guidedOpen: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    libraryStyles,
    css`
      .actions {
        max-width: 900px;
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
  declare _guidedOpen: boolean;
  private guidedNew = false;
  private newCount = 0;
  private editorEpoch = 0;
  private selectSeq = 0;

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
    this._guidedOpen = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.detachChanges = subscribeChange(
      "universes",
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
      this._error = errorMessage(err);
    }
  }

  private resetEditor(): void {
    this.selectSeq++;
    this._selected = "";
    this._card = null;
    this._editing = null;
    this._editorKey = "";
  }

  private async select(name: string): Promise<void> {
    const seq = ++this.selectSeq;
    this._selected = name;
    this._card = null;
    this._editing = null;
    this._editorKey = `${name}#${++this.editorEpoch}`;
    if (!name) return;
    try {
      const card = await api.universes.get(name);
      // A newer selection owns the editor; a slow response for the previous
      // card must not populate (and later save) the wrong entry.
      if (seq !== this.selectSeq || this._selected !== name) return;
      this._card = card;
      this._editing = { ...card };
    } catch (err) {
      if (seq !== this.selectSeq) return;
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private newUniverse(): void {
    this.selectSeq++;
    this._selected = "";
    this._card = null;
    this._error = "";
    this.guidedNew = false;
    this._editing = blankUniverse();
    this._editorKey = `new:${++this.newCount}#${++this.editorEpoch}`;
    requestAnimationFrame(() => {
      const editor = this.renderRoot.querySelector("universe-editor") as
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

  /** Loads a validated universe-shell draft into the editor; saving stays manual. */
  private onGuided(e: CustomEvent<GuidedCardResult>): void {
    this._guidedOpen = false;
    const result = e.detail;
    if (result.kind !== "universe" || !result.universe) return;
    const name = result.name ?? result.universe.name;
    this._selected = "";
    this._card = null;
    this._error = "";
    this.guidedNew = true;
    this._editing = { ...blankUniverse(), ...result.universe, name };
    this._editorKey = `guided:${++this.newCount}#${++this.editorEpoch}`;
    toast(`drafted ${name} — review and save`, "success");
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
      publishChange("universes", { action: "reload" });
    } catch (err) {
      const message = errorMessage(err);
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
        meta: `${u.instruction_sets} instruction${u.instruction_sets === 1 ? "" : "s"} · ${u.scenarios} scenario${u.scenarios === 1 ? "" : "s"}${u.created ? ` · created ${u.created}` : ""}`,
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
    const card = { ...e.detail };
    // Character cards are authored through the Characters tab's own routes;
    // the card body never carries them (the server rejects it).
    delete card.characters;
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
      const exists = editing ? true : (!this.guidedNew && this._universes.some((u) => u.name === name));
      const saved = await api.universes.save(name, card, exists);
      toast(`saved ${displayName(saved.name)}`, "success");
      this.guidedNew = false;
      await this.load();
      await this.select(saved.name);
      publishChange("universes", { name: saved.name, action: "save" });
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async copyUniverse(): Promise<void> {
    if (!this._card) return;
    this._error = "";
    try {
      // Empty name: the server advances the date code and appends COPY / COPY 2.
      const copied = await api.universes.copy(this._card.name, "");
      toast(`copied to ${displayName(copied.name)}`, "success");
      await this.load();
      await this.select(copied.name);
      publishChange("universes", { name: copied.name, action: "copy" });
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async renameUniverse(): Promise<void> {
    if (!this._card) return;
    const next = await promptText(
      "Rename universe",
      "Chats, the profile override, and imported characters move with the rename.",
      displayName(this._card.name),
      "new display name",
    );
    const display = (next ?? "").trim();
    if (!display || display === displayName(this._card.name)) return;
    this._error = "";
    try {
      const res = await api.universes.rename(this._card.name, display);
      toast(`renamed to ${displayName(res.universe.name)}`, "success");
      await this.load();
      await this.select(res.universe.name);
      publishChange("universes", { name: res.universe.name, action: "rename" });
      publishChange("characters", { action: "rename" });
    } catch (err) {
      const message = errorMessage(err);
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
      toast(errorMessage(err), "error");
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
      toast(errorMessage(err), "error");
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
      publishChange("universes", { name, action: "delete" });
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private renderActions() {
    return html`
      <div class="actions">
        <button type="button" @click=${this.renameUniverse}>rename</button>
        <button type="button" @click=${this.copyUniverse}>copy</button>
        <button type="button" @click=${this.exportUniverse}>export JSON</button>
        <button type="button" title="Card + characters + assets (.tar.zst)" @click=${this.exportUniverseBundle}>export bundle</button>
        <button type="button" @click=${this.deleteUniverse}>delete</button>
      </div>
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
        .charactersEditable=${existing && this.summaryFor(card.name)?.source !== "template"}
        .tagOptions=${this.universeTagPool()}
        .editorKey=${this._editorKey}
        .created=${existing ? this.summaryFor(card.name)?.created ?? "" : ""}
        @edit=${this.onEdit}
        @save=${this.saveUniverse}
      ></universe-editor>
      ${existing ? this.renderActions() : null}
    `;
  }

  render() {
    return html`
      <library-shell
        heading=${this._card ? `Universe: ${this._card.name}` : this._editing ? "New universe" : "Universes"}
        list-title="Universes"
        own-search
        .count=${this._visible}
        .total=${this._universes.length}
        unit="universes"
        createTitle="new universe"
        emptyList="No matching universes."
        @library-create=${this.newUniverse}
      >
        <button slot="filters" title="draft a universe with a chat model" @click=${this.openGuided}>guided draft</button>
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
      ${this._guidedOpen
        ? html`<guided-card-form
            kind="universe"
            @guided-close=${this.closeGuided}
            @guided-generated=${this.onGuided}
          ></guided-card-form>`
        : null}
    `;
  }
}

customElements.define("settings-universes", SettingsUniverses);
