import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { matchesSearch } from "../state/search";
import { characterAvatarURL } from "../state/entity-images";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import type { Character, UniverseSummary } from "../api/types";
import "./virtual-list";
import "./ui-select";
import "./entity-avatar";
import type { SelectChangeDetail, SelectOption } from "./ui-select";

export class CharacterPicker extends LitElement {
  static properties = {
    _characters: { state: true },
    _query: { state: true },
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
        font-size: 12px;
        min-width: 0;
      }
      .picker {
        display: grid;
        gap: 8px;
        min-width: 0;
      }
      .section-title {
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--muted);
      }
      .list {
        height: 240px;
        min-height: 120px;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--border);
        border-radius: 4px;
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
        border-radius: 4px;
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
        gap: 4px;
        min-width: 0;
      }
      .row {
        display: flex;
        gap: 4px;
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
        gap: 4px;
      }
    `,
  ];

  declare _characters: Character[];
  declare _query: string;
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
    this._query = "";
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

  private filtered(): Character[] {
    const pool = this._characters.filter((c) => !c.persona);
    return pool.filter((c) =>
      matchesSearch(
        [c.name, c.note, c.description?.content, c.notes?.content, ...(c.tags ?? [])],
        this._query,
      ),
    );
  }

  private sourceLabel(source?: string): string {
    if (!source) return "user";
    return source.startsWith("universe:") ? "universe" : source;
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
      this._error = err instanceof Error ? err.message : String(err);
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
      this._error = err instanceof Error ? err.message : String(err);
    }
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
        tags: fields["tags"].value.split(",").map((s) => s.trim()).filter(Boolean),
      });
      form.reset();
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      await this.add(character.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    } finally {
      this._busy = false;
    }
  }

  private async importCard(): Promise<void> {
    if (!this._universe || !this._cardKey) return;
    try {
      const character = await api.characters.import(this._universe, this._cardKey);
      await store.refreshCharacters();
      sync.post({ type: "CHARACTERS_CHANGED" });
      await this.add(character.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private renderRow = (character: Character) => html`
    <div class="row" title=${character.note ?? ""}>
      <entity-avatar .src=${characterAvatarURL(character.id, character.images)} .name=${displayName(character.name)} .size=${24}></entity-avatar>
      <div class="row-main">
        <span class="row-name">${displayName(character.name)}</span>
        <span class="row-meta">${this.sourceLabel(character.source)}</span>
      </div>
      <button @click=${() => this.add(character.id)}>add</button>
    </div>
  `;

  render() {
    const characters = this.filtered();
    const npcs = this._characters.filter((c) => !c.persona).length;
    return html`
      <div class="picker">
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        <div class="section-title">profile NPCs</div>
        <input
          placeholder="search characters (name, tags, description)"
          .value=${this._query}
          @input=${(e: Event) => (this._query = (e.target as HTMLInputElement).value)}
        />
        <div class="list">
          <virtual-list
            .items=${characters}
            .rowHeight=${32}
            .renderItem=${this.renderRow}
            .resetKey=${this._query}
          ></virtual-list>
          ${characters.length === 0
            ? html`<span class="muted">${npcs ? "No matches." : "No NPC characters yet. Mark a character as NPC in the library (self personas are hidden here)."}</span>`
            : null}
        </div>
        <form class="create" @submit=${this.create}>
          <div class="section-title">create character</div>
          <div class="fields">
            <input name="name" placeholder="name (required)" />
            <input name="tags" placeholder="tags (comma)" />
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
