import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { loadProfile, patchProfile } from "../state/profile";
import { connections, connectionsFor } from "../state/connections";
import { effectiveParty, profileGenerationPatch, profilePartyPatch, settingsDraft } from "../state/party";
import type { PartySettingsDraft } from "../state/party";
import { effectiveInstructGrouping } from "../state/grouping";
import type { Character, Connection, Defaults, InstructGrouping, PromptbookEntry } from "../api/types";
import "./settings-account";
import "./party-settings-form";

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
    _partyDraft: { state: true },
    _grouping: { state: true },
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
      .grouping-row {
        display: grid;
        gap: 2px;
        margin-top: 6px;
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
  declare _partyDraft: PartySettingsDraft | null;
  declare _grouping: InstructGrouping;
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
    this._partyDraft = null;
    this._grouping = {};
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
      const [profile, chars, books, conns, defaults] = await Promise.all([
        loadProfile(),
        api.characters.list(),
        api.promptbook.list(),
        connections.load().then((list) => connectionsFor(list, "chat")),
        api.defaults.get(),
      ]);
      this._base = defaults;
      this._name = profile.name || DEFAULT_NAME;
      this._note = profile.note || DEFAULT_NOTE;
      this._chars = chars.characters;
      this._books = books.entries;
      this._connections = conns;
      const config = profile.config;
      const selected = new Set((config.characters as string[]) ?? []);
      const booksSel = new Set((config.promptbook as string[]) ?? []);
      this._selectedChars = Object.fromEntries(this._chars.map((c) => [c.name, selected.has(c.name)]));
      this._selectedBooks = Object.fromEntries(this._books.map((b) => [b.name, booksSel.has(b.name)]));
      const party = { ...((config.party as Record<string, unknown>) ?? {}) };
      const generation = {
        party_generation: config.party_generation,
        universe_generation: config.universe_generation,
      };
      this._party = party;
      this._partyDraft = settingsDraft(party, effectiveParty(party, generation), generation);
      this._grouping = effectiveInstructGrouping(
        defaults.user.instruct_grouping,
        config.instruct_grouping,
      );
      this._connDefaults = { ...((config.connections as Record<string, unknown>) ?? {}) };
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      // Name/note ride with the config patch; the server merges config keys
      // so this screen cannot drop a domain saved by another screen.
      await patchProfile({
        name: this._name,
        note: this._note,
        config: {
          characters: Object.entries(this._selectedChars).filter(([, on]) => on).map(([name]) => name),
          promptbook: Object.entries(this._selectedBooks).filter(([, on]) => on).map(([name]) => name),
          party: this._partyDraft
            ? profilePartyPatch(this._partyDraft, this._party)
            : this._party,
          ...(this._partyDraft ? profileGenerationPatch(this._partyDraft) : {}),
          connections: this._connDefaults,
          instruct_grouping: this._grouping,
        },
      });
      this._saved = "saved";
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private pacingOptions(): string[] {
    return this._base?.user.universe_generation?.party?.pacing?.select ?? [];
  }

  private connDefault(key: string): string {
    const v = Number(this._connDefaults[key] ?? 0);
    return Number.isFinite(v) && v > 0 ? String(v) : "0";
  }

  private groupField(key: keyof InstructGrouping, label: string) {
    return html`
      <label>${label}
        <input
          .value=${this._grouping[key] ?? ""}
          placeholder="(no delimiter)"
          @change=${(e: Event) =>
            (this._grouping = {
              ...this._grouping,
              [key]: (e.target as HTMLInputElement).value,
            })}
        />
      </label>
    `;
  }

  private groupingRow(
    label: string,
    headerKey: keyof InstructGrouping,
    footerKey: keyof InstructGrouping,
  ) {
    return html`
      <div class="grouping-row">
        <span class="hint">${label}</span>
        <div class="grid">
          ${this.groupField(headerKey, "Header")}
          ${this.groupField(footerKey, "Footer")}
        </div>
      </div>
    `;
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
        <legend>Prompt grouping (paired delimiters)</legend>
        <div class="hint">
          Wraps the four core prompt groups. Each side is independent: empty removes that
          delimiter, so headers-only or fully ungrouped prompts are valid. Appended references and
          chat history are never wrapped.
        </div>
        ${this.groupingRow("System instructions", "instruct_system_header", "instruct_system_footer")}
        ${this.groupingRow("Scenario block", "instruct_scenario_header", "instruct_scenario_footer")}
        ${this.groupingRow("Core references (baked)", "instruct_static_header", "instruct_static_footer")}
        ${this.groupingRow("Dynamic references (transient)", "instruct_volatile_header", "instruct_volatile_footer")}
      </fieldset>

      <fieldset>
        <legend>Default party settings</legend>
        <div class="hint">Fallback generation settings; per-chat overrides live in the Party panel. Prompt fields below are appends to the base in <code>templates/defaults.json</code>.</div>
        ${this._base
          ? html`<details class="hint">
              <summary>Show base prompts</summary>
              <div>Party single: ${this._base.user.party_generation?.single ?? ""}</div>
              <div>Party group: ${this._base.user.party_generation?.group ?? ""}</div>
              <div>Universe user final: ${this._base.user.universe_generation?.user?.final_instruct || "(none)"}</div>
              <div>Universe party post: ${this._base.user.universe_generation?.party?.post_instruct ?? ""}</div>
              <div>Universe party final: ${this._base.user.universe_generation?.party?.final_instruct ?? ""}</div>
            </details>`
          : null}
        ${this._partyDraft
          ? html`<party-settings-form
              mode="profile"
              .draft=${this._partyDraft}
              .connections=${this._connections}
              .pacingOptions=${this.pacingOptions()}
              @draft-change=${(e: CustomEvent<PartySettingsDraft>) => (this._partyDraft = e.detail)}
            ></party-settings-form>`
          : null}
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
