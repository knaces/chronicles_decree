import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { characterSourceKey, characterSourceLabel, displayName } from "../../api/naming";
import { characterAvatarURL } from "../../state/entity-images";
import { formList } from "../../state/forms";
import { publishChange } from "../../state/changes";
import { toast } from "../../state/toast";
import type { Character, UniverseSummary } from "../../api/types";
import "../ui/pick-panel";
import "../ui/ui-select";
import "../ui/ui-multiselect";
import type { PickFilterOption, PickItem } from "../ui/pick-panel";
import type { SelectChangeDetail, SelectOption } from "../ui/ui-select";
import { errorMessage } from "../../api/errors";

export class CharacterPicker extends LitElement {
  static properties = {
    _characters: { state: true },
    _universes: { state: true },
    _universe: { state: true },
    _cards: { state: true },
    _cardKey: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        font-size: var(--font-label);
        min-width: 0;
      }
      .picker {
        display: grid;
        gap: var(--space-2);
        min-width: 0;
      }
      .section-title {
        font-size: calc(var(--font-hint) - 1px);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .list {
        min-height: 120px;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        overflow: hidden;
      }
      .muted {
        color: var(--muted);
      }
      .error {
        color: var(--danger);
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 2px 4px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
      }
      textarea {
        resize: vertical;
      }
      .fields {
        display: grid;
        gap: var(--space-1);
        min-width: 0;
      }
      .row {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        flex-wrap: wrap;
        min-width: 0;
      }
      .row > * {
        flex: 1 1 120px;
        min-width: 0;
      }
      .row > button {
        flex: 0 0 auto;
      }
      .create {
        border-top: 1px solid var(--border);
        padding-top: 6px;
        display: grid;
        gap: var(--space-1);
      }
    `,
  ];

  declare _characters: Character[];
  declare _universes: UniverseSummary[];
  declare _universe: string;
  declare _cards: { key: string; name: string }[];
  declare _cardKey: string;
  declare _error: string;
  declare _busy: boolean;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._characters = store.characters;
    this._universes = [];
    this._universe = "";
    this._cards = [];
    this._cardKey = "";
    this._error = "";
    this._busy = false;
    this.unsubscribe = store.subscribe(() => {
      this._characters = store.characters;
    });
    window.addEventListener("focus", this.onFocus);
    void this.refresh();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    window.removeEventListener("focus", this.onFocus);
    super.disconnectedCallback();
  }

  private onFocus = (): void => {
    void store.refreshCharacters();
  };

  private async loadUniverses(): Promise<void> {
    try {
      this._universes = (await api.universes.list()).universes;
    } catch {
      this._universes = [];
    }
  }

  private async refresh(): Promise<void> {
    await store.refreshCharacters();
    this._characters = store.characters;
    if (this._universes.length === 0) void this.loadUniverses();
  }

  private characterItems(): PickItem[] {
    return this._characters
      .filter((c) => !c.persona)
      .map((c) => ({
        key: String(c.id),
        label: displayName(c.name),
        meta: `${this.sourceLabel(c.source)}${c.created ? ` · created ${c.created}` : ""}`,
        note: c.note,
        icon: characterAvatarURL(c.id, c.images),
        avatar: true,
        tags: [
          characterSourceKey(c.source),
          ...(c.tags ?? []).map((tag) => `tag:${tag}`),
        ],
        keywords: [c.name, c.description?.content ?? "", c.notes?.content ?? ""],
      }));
  }

  private characterFilters(): PickFilterOption[] {
    const items = this.characterItems();
    const count = (key: string) =>
      items.filter((item) => item.tags?.includes(key)).length;
    const filters: PickFilterOption[] = [];
    const sources = new Set<string>();
    for (const c of this._characters) if (!c.persona) sources.add(c.source || "user");
    for (const source of [...sources].sort()) {
      filters.push({
        key: characterSourceKey(source === "user" ? "" : source),
        label: this.sourceLabel(source === "user" ? "" : source),
        count: count(characterSourceKey(source === "user" ? "" : source)),
        group: "source",
      });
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

  private addAction = (item: PickItem) => html`
    <button
      title="add to party"
      @click=${(e: Event) => {
        e.stopPropagation();
        void this.add(Number(item.key));
      }}
    >add</button>
  `;

  // Double-clicking a row adds it, matching the row's add button.
  private activateRow = (item: PickItem): void => {
    void this.add(Number(item.key));
  };

  private sourceLabel(source?: string): string {
    return characterSourceLabel(source);
  }

  private async loadCards(name: string): Promise<void> {
    this._universe = name;
    this._cards = [];
    this._cardKey = "";
    if (!name) return;
    try {
      const card = await api.universes.get(name);
      this._cards = card.characters ?? [];
      this._cardKey = this._cards[0]?.key ?? "";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private universeOptions(): SelectOption[] {
    return this._universes.map((universe) => ({
      key: universe.name,
      label: displayName(universe.name),
      meta: universe.note || undefined,
      keywords: universe.tags ?? [],
    }));
  }

  private cardOptions(): SelectOption[] {
    return this._cards.map((card) => ({ key: card.key, label: card.name }));
  }

  private async add(persona: number): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      await api.chats.addParty(chatId, persona, {
        triggers: { turn: { every: 1, basis: "round" } },
      });
      await store.refreshParty();
      this._error = "";
      toast("party member added", "success");
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private tagPool(): string[] {
    const tags = new Set<string>();
    for (const c of this._characters) for (const tag of c.tags ?? []) tags.add(tag);
    return [...tags].sort();
  }

  private async create(e: Event): Promise<void> {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const fields = form.elements as unknown as Record<string, HTMLInputElement>;
    const name = fields["name"].value.trim();
    if (!name) return;
    this._busy = true;
    try {
      const character = await api.characters.create({
        name,
        note: fields["note"].value.trim(),
        description: { content: fields["description"].value },
        tags: formList(form, "tags"),
      });
      form.reset();
      (form.querySelector('ui-multiselect[name="tags"]') as
        | (HTMLElement & { clear?: () => void })
        | null)?.clear?.();
      await store.refreshCharacters();
      publishChange("characters");
      await this.add(character.id);
    } catch (err) {
      this._error = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private async importCard(): Promise<void> {
    if (!this._universe || !this._cardKey) return;
    try {
      const character = await api.characters.import(this._universe, this._cardKey);
      await store.refreshCharacters();
      publishChange("characters");
      await this.add(character.id);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  render() {
    const npcs = this._characters.filter((c) => !c.persona).length;
    return html`
      <div class="picker">
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        <div class="section-title">profile NPCs</div>
        <div class="list">
          <pick-panel
            .items=${this.characterItems()}
            .filters=${this.characterFilters()}
            .rowActions=${this.addAction}
            .activate=${this.activateRow}
            .resetKey=${"party-characters"}
            resizable
            default-height="240"
            min-height="140"
            max-height="520"
            storage-key="chronicles.partyPickerHeight"
            row-height="40"
            search-placeholder="search characters (name, tags, description)"
            empty-text=${npcs
              ? "No NPC characters yet."
              : "No NPC characters yet. Mark a character as NPC in the library (self personas are hidden here)."}
            no-results-text="No matches."
          ></pick-panel>
        </div>
        <form class="create" @submit=${this.create}>
          <div class="section-title">create character</div>
          <div class="fields">
            <input name="name" placeholder="name (required)" />
            <ui-multiselect
              name="tags"
              .options=${this.tagPool()}
              placeholder="tags…"
            ></ui-multiselect>
            <textarea name="note" rows="2" placeholder="note (meta only)"></textarea>
            <textarea name="description" rows="3" placeholder="description (prompt text)"></textarea>
          </div>
          <button type="submit" ?disabled=${this._busy}>create + add</button>
        </form>
        <div class="section-title">import from a universe</div>
        <div class="row">
          <ui-select
            .items=${this.universeOptions()}
            .value=${this._universe}
            placeholder="import from universe…"
            searchable
            virtual
            row-height="30"
            menu-height="260"
            empty-text="No universes"
            @change=${(e: CustomEvent<SelectChangeDetail>) => void this.loadCards(String(e.detail.key))}
          ></ui-select>
          <ui-select
            .items=${this.cardOptions()}
            .value=${this._cardKey}
            placeholder="character card…"
            searchable
            virtual
            row-height="30"
            menu-height="260"
            empty-text="No characters in this universe"
            action-label="import"
            action-title="Import the selected character card into the party"
            @change=${(e: CustomEvent<SelectChangeDetail>) => (this._cardKey = String(e.detail.key))}
            @select-action=${() => void this.importCard()}
          ></ui-select>
        </div>
      </div>
    `;
  }
}

customElements.define("character-picker", CharacterPicker);
