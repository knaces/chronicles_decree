import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { mergeConfig } from "../state/config";
import type { Character, Connection, Defaults, PromptbookEntry } from "../api/types";
import "./settings-account";

const DEFAULT_NAME = "User";
const DEFAULT_NOTE = "# {{user}}: POV | User's presence and Agency";

// Profile tab: identity, default characters/promptbook, party defaults.
export class SettingsProfile extends LitElement {
  static properties = {
    _name: { state: true },
    _note: { state: true },
    _chars: { state: true },
    _selectedChars: { state: true },
    _books: { state: true },
    _selectedBooks: { state: true },
    _party: { state: true },
    _base: { state: true },
    _connections: { state: true },
    _connDefaults: { state: true },
    _error: { state: true },
    _saved: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 760px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      .grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .checks {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 2px 10px;
      }
      .check {
        display: flex;
        gap: 4px;
        align-items: center;
        font-size: 12px;
      }
      .error {
        color: var(--danger);
      }
      .ok {
        color: #6fbf73;
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
      }
      legend {
        font-size: 12px;
        color: var(--muted);
      }
    `,
  ];

  declare _name: string;
  declare _note: string;
  declare _chars: Character[];
  declare _selectedChars: Record<string, boolean>;
  declare _books: PromptbookEntry[];
  declare _selectedBooks: Record<string, boolean>;
  declare _party: Record<string, unknown>;
  declare _base: Defaults | null;
  declare _connections: Connection[];
  declare _connDefaults: Record<string, unknown>;
  declare _error: string;
  declare _saved: string;

  constructor() {
    super();
    this._name = "";
    this._note = "";
    this._chars = [];
    this._selectedChars = {};
    this._books = [];
    this._selectedBooks = {};
    this._party = {};
    this._base = null;
    this._connections = [];
    this._connDefaults = {};
    this._error = "";
    this._saved = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [user, chars, books, conns, defaults] = await Promise.all([
        api.user.get(),
        api.characters.list(),
        api.promptbook.list(),
        api.connections.list("chat"),
        api.defaults.get(),
      ]);
      this._base = defaults;
      this._name = user.name || DEFAULT_NAME;
      this._note = user.note || DEFAULT_NOTE;
      this._chars = chars.characters;
      this._books = books.entries;
      this._connections = conns.connections;
      const config = (user.config ?? {}) as Record<string, unknown>;
      const selected = new Set((config.characters as string[]) ?? []);
      const booksSel = new Set((config.promptbook as string[]) ?? []);
      this._selectedChars = Object.fromEntries(this._chars.map((c) => [c.name, selected.has(c.name)]));
      this._selectedBooks = Object.fromEntries(this._books.map((b) => [b.name, booksSel.has(b.name)]));
      const party = { ...((config.party as Record<string, unknown>) ?? {}) };
      this._party = party;
      this._connDefaults = { ...((config.connections as Record<string, unknown>) ?? {}) };
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      const user = await api.user.get();
      const config = mergeConfig(user.config as Record<string, unknown> | undefined, {
        characters: Object.entries(this._selectedChars).filter(([, on]) => on).map(([name]) => name),
        promptbook: Object.entries(this._selectedBooks).filter(([, on]) => on).map(([name]) => name),
        party: this._party,
        connections: this._connDefaults,
      });
      await api.user.put({ name: this._name, note: this._note, config });
      this._saved = "saved";
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private partyField(key: string, fallback: string | number): string {
    const v = this._party[key];
    return v === undefined || v === null ? String(fallback) : String(v);
  }

  private universeMethod(key: string, fallback: string | number | boolean): string | number | boolean {
    const method = this._party.universe_party_response_method as Record<string, unknown> | undefined;
    const value = method?.[key];
    return value === undefined || value === null ? fallback : (value as string | number | boolean);
  }

  private updateUniverseMethod(patch: Record<string, unknown>): void {
    const current = (this._party.universe_party_response_method as Record<string, unknown>) ?? {};
    this._party = { ...this._party, universe_party_response_method: { ...current, ...patch } };
  }

  private pacingOptions(): string[] {
    return this._base?.user.universe_response_party_pacing?.select ?? [];
  }

  private pacingIndex(): number {
    const pacing = this._party.universe_response_party_pacing as Record<string, unknown> | undefined;
    const raw = pacing?.index ?? this._base?.user.universe_response_party_pacing?.index ?? 0;
    return Number(raw) || 0;
  }

  private updatePacing(index: number): void {
    const pacing = (this._party.universe_response_party_pacing as Record<string, unknown>) ?? {};
    this._party = {
      ...this._party,
      universe_response_party_pacing: { ...pacing, index },
    };
  }

  private universeField(label: string, prefix: string) {
    const preKey = `universe_${prefix}_response_pre`;
    const postKey = `universe_${prefix}_response_post`;
    return html`
      <div class="hint">${label}</div>
      <label>pre (append)
        <textarea placeholder="appended to the defaults.json base" .value=${this.partyField(preKey, "")}
          @change=${(e: Event) => (this._party = { ...this._party, [preKey]: (e.target as HTMLTextAreaElement).value })}></textarea>
      </label>
      <label>post (append)
        <textarea placeholder="appended to the defaults.json base" .value=${this.partyField(postKey, "")}
          @change=${(e: Event) => (this._party = { ...this._party, [postKey]: (e.target as HTMLTextAreaElement).value })}></textarea>
      </label>
    `;
  }

  private connDefault(key: string): string {
    const v = Number(this._connDefaults[key] ?? 0);
    return Number.isFinite(v) && v > 0 ? String(v) : "0";
  }

  render() {
    return html`
      <settings-account></settings-account>

      <label>Name <input .value=${this._name} @change=${(e: Event) => (this._name = (e.target as HTMLInputElement).value)} />
        <span class="hint">Your display identity; becomes the chat-defines "The user is …" block and {{user}}.</span>
      </label>
      <label>Note <textarea .value=${this._note} @change=${(e: Event) => (this._note = (e.target as HTMLTextAreaElement).value)}></textarea>
        <span class="hint">Meta only — shown in the UI, never sent to the model.</span>
      </label>

      <fieldset>
        <legend>Default characters (seeded into new chats)</legend>
        <div class="hint">Party members automatically added when a new chat is created.</div>
        <div class="checks">
          ${this._chars.map(
            (c) => html`<label class="check">
              <input
                type="checkbox"
                .checked=${this._selectedChars[c.name] ?? false}
                @change=${(e: Event) =>
                  (this._selectedChars = {
                    ...this._selectedChars,
                    [c.name]: (e.target as HTMLInputElement).checked,
                  })}
              />
              ${displayName(c.name)}
            </label>`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>Default promptbook attachments</legend>
        <div class="hint">Instruction supplements attached to every chat unless overridden per chat.</div>
        <div class="checks">
          ${this._books.map(
            (b) => html`<label class="check">
              <input
                type="checkbox"
                .checked=${this._selectedBooks[b.name] ?? false}
                @change=${(e: Event) =>
                  (this._selectedBooks = {
                    ...this._selectedBooks,
                    [b.name]: (e.target as HTMLInputElement).checked,
                  })}
              />
              ${b.name}
            </label>`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>Default party settings</legend>
        <div class="hint">Fallback generation settings; per-chat overrides live in the Party panel. Prompt fields below are appends to the base in <code>templates/defaults.json</code>.</div>
        ${this._base
          ? html`<details class="hint">
              <summary>Show base prompts</summary>
              <div>Single: ${this._base.user.party_single_response_pre ?? ""}</div>
              <div>Group: ${this._base.user.party_group_response_pre ?? ""}</div>
              <div>Universe user: ${this._base.user.universe_user_response_pre || "(none)"}</div>
              <div>Universe single party: ${this._base.user.universe_singleparty_response_pre ?? ""}</div>
              <div>Universe group party: ${this._base.user.universe_groupparty_response_pre ?? ""}</div>
            </details>`
          : null}
        <div class="grid">
          <label class="check">
            <input
              type="checkbox"
              .checked=${this._party.enabled !== false}
              @change=${(e: Event) => (this._party = { ...this._party, enabled: (e.target as HTMLInputElement).checked })}
            />
            enabled
          </label>
          <label>Party response
            <select @change=${(e: Event) => (this._party = { ...this._party, party_response: (e.target as HTMLSelectElement).value })}>
              <option value="grouped" ?selected=${this.partyField("party_response", "grouped") === "grouped"}>grouped</option>
              <option value="individual" ?selected=${this.partyField("party_response", "grouped") === "individual"}>individual</option>
            </select>
          </label>
          <label>Universe response
            <select @change=${(e: Event) => (this._party = { ...this._party, universe_response: (e.target as HTMLSelectElement).value })}>
              <option value="user" ?selected=${this.partyField("universe_response", "user") === "user"}>user</option>
              <option value="grouped" ?selected=${this.partyField("universe_response", "user") === "grouped"}>grouped</option>
              <option value="individual" ?selected=${this.partyField("universe_response", "user") === "individual"}>individual</option>
            </select>
          </label>
          <label>Sort
            <select @change=${(e: Event) => (this._party = { ...this._party, sort: (e.target as HTMLSelectElement).value })}>
              <option value="position" ?selected=${this.partyField("sort", "position") === "position"}>position</option>
              <option value="random" ?selected=${this.partyField("sort", "position") === "random"}>random</option>
            </select>
          </label>
          <label>Group connection
            <select @change=${(e: Event) => (this._party = { ...this._party, group_connection: (e.target as HTMLSelectElement).value })}>
              <option value="party" ?selected=${this.partyField("group_connection", "party") === "party"}>party</option>
              <option value="chat" ?selected=${this.partyField("group_connection", "party") === "chat"}>chat</option>
            </select>
          </label>
          <label>Chain limit
            <input type="number" min="1" max="32" .value=${this.partyField("chain_limit", 4)} @change=${(e: Event) => (this._party = { ...this._party, chain_limit: Number((e.target as HTMLInputElement).value) })} />
          </label>
        </div>
        <label>Single response pre (append)
          <textarea placeholder="appended to the defaults.json base" .value=${this.partyField("party_single_response_pre", "")} @change=${(e: Event) => (this._party = { ...this._party, party_single_response_pre: (e.target as HTMLTextAreaElement).value })}></textarea>
          <span class="hint">Appended after the base individual prompt. {{user}} and {{party}} expand at request time.</span>
        </label>
        <label>Single response post (append)
          <textarea placeholder="appended to the defaults.json base" .value=${this.partyField("party_single_response_post", "")} @change=${(e: Event) => (this._party = { ...this._party, party_single_response_post: (e.target as HTMLTextAreaElement).value })}></textarea>
          <span class="hint">Appended before the final user message for a single member reaction.</span>
        </label>
        <label>Group response pre (append)
          <textarea placeholder="appended to the defaults.json base" .value=${this.partyField("party_group_response_pre", "")} @change=${(e: Event) => (this._party = { ...this._party, party_group_response_pre: (e.target as HTMLTextAreaElement).value })}></textarea>
          <span class="hint">Appended after the base group prompt. {{party}} expands to the member list.</span>
        </label>
        <label>Group response post (append)
          <textarea placeholder="appended to the defaults.json base" .value=${this.partyField("party_group_response_post", "")} @change=${(e: Event) => (this._party = { ...this._party, party_group_response_post: (e.target as HTMLTextAreaElement).value })}></textarea>
          <span class="hint">Appended before the final user message for the consolidated call.</span>
        </label>

        <div class="hint">Universe response to party generation. Pacing is a permission, not a command; the party rarely drives the scene.</div>
        <div class="grid">
          <label class="check">
            <input
              type="checkbox"
              .checked=${this.universeMethod("specialized", false) === true}
              @change=${(e: Event) => this.updateUniverseMethod({ specialized: (e.target as HTMLInputElement).checked })}
            />
            specialized party payload (breaks cache)
          </label>
          <label>Max history context
            <input
              type="number"
              min="512"
              step="512"
              .value=${String(this.universeMethod("max_history_context", 16000))}
              @change=${(e: Event) => this.updateUniverseMethod({ max_history_context: Number((e.target as HTMLInputElement).value) || 16000 })}
            />
          </label>
          <label>Party pacing
            <select @change=${(e: Event) => this.updatePacing(Number((e.target as HTMLSelectElement).value) || 0)}>
              ${this.pacingOptions().map(
                (option, index) => html`<option value=${String(index)} ?selected=${index === this.pacingIndex()}>${option}</option>`,
              )}
            </select>
          </label>
        </div>
        ${this.universeField("Universe response to the user (main scene reply)", "user")}
        ${this.universeField("Universe response to one party member", "singleparty")}
        ${this.universeField("Universe response to a consolidated party group", "groupparty")}
      </fieldset>

      <fieldset>
        <legend>Default party connections</legend>
        <div class="hint">Used at generation time when a chat has no override. Member cards may still define their own connection.</div>
        <div class="grid">
          <label>Single response connection
            <select
              @change=${(e: Event) =>
                (this._connDefaults = {
                  ...this._connDefaults,
                  party_response_connection: Number((e.target as HTMLSelectElement).value) || 0,
                })}
            >
              <option value="0" ?selected=${this.connDefault("party_response_connection") === "0"}>chat connection</option>
              ${this._connections.map(
                (c) => html`<option
                  value=${String(c.id)}
                  ?selected=${this.connDefault("party_response_connection") === String(c.id)}
                >${c.name}</option>`,
              )}
            </select>
          </label>
          <label>Group generation connection
            <select
              @change=${(e: Event) =>
                (this._connDefaults = {
                  ...this._connDefaults,
                  party_generation_connection: Number((e.target as HTMLSelectElement).value) || 0,
                })}
            >
              <option value="0" ?selected=${this.connDefault("party_generation_connection") === "0"}>chat connection</option>
              ${this._connections.map(
                (c) => html`<option
                  value=${String(c.id)}
                  ?selected=${this.connDefault("party_generation_connection") === String(c.id)}
                >${c.name}</option>`,
              )}
            </select>
          </label>
        </div>
      </fieldset>

      ${this._error ? html`<div class="error">${this._error}</div>` : null}
      ${this._saved ? html`<div class="ok">${this._saved}</div>` : null}
      <div><button @click=${this.save}>save profile</button></div>
    `;
  }
}

customElements.define("settings-profile", SettingsProfile);
