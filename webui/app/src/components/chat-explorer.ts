import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { displayName } from "../api/naming";
import { store } from "../state/store";
import { connections, connectionsFor } from "../state/connections";
import { loadProfile } from "../state/profile";
import { matchesSearch } from "../state/search";
import { universeImageURL } from "../state/entity-images";
import type {
  ChatSummary,
  Connection,
  PromptbookEntry,
  UniverseCard,
  UniverseSummary,
} from "../api/types";
import { confirmAction } from "./prompt-dialog";
import "./ui-select";
import "./entity-avatar";
import type { SelectChangeDetail, SelectOption } from "./ui-select";

// Chat explorer / landing page: resume the last chat, filter history, or
// create a new chat from the universe list. Single active chat model.
export class ChatExplorer extends LitElement {
  static properties = {
    overlay: { type: Boolean },
    _chats: { state: true },
    _filter: { state: true },
    _universes: { state: true },
    _universeFilter: { state: true },
    _selected: { state: true },
    _card: { state: true },
    _scenario: { state: true },
    _name: { state: true },
    _connection: { state: true },
    _connections: { state: true },
    _promptbook: { state: true },
    _profileRefs: { state: true },
    _promptFilter: { state: true },
    _selectedPrompts: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        padding: 10px;
      }
      :host([overlay]) {
        position: fixed;
        inset: 0;
        z-index: 50;
        background: var(--bg);
      }
      h2 {
        margin: 0 0 8px;
        font-size: 16px;
      }
      h3 {
        margin: 0 0 6px;
        font-size: 13px;
      }
      .cols {
        display: grid;
        grid-template-columns: minmax(280px, 1fr) minmax(320px, 1.2fr);
        gap: 12px;
        height: 100%;
        min-height: 0;
      }
      .col {
        display: flex;
        flex-direction: column;
        min-height: 0;
        gap: 6px;
      }
      .scroll {
        overflow: auto;
        min-height: 0;
        display: grid;
        gap: 4px;
      }
      .universes {
        max-height: 180px;
      }
      .newchat {
        overflow: auto;
        min-height: 0;
        display: grid;
        gap: 6px;
      }
      .promptbook {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 6px;
        display: grid;
        gap: 4px;
      }
      .promptbook h4 {
        margin: 0;
        font-size: 12px;
        color: var(--muted);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .chip {
        font-size: 10px;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 1px 6px;
        color: var(--muted);
      }
      .prompt-list {
        max-height: 150px;
        overflow: auto;
        display: grid;
        gap: 2px;
        border-top: 1px solid var(--border);
        padding-top: 4px;
      }
      .prompt-row {
        display: flex;
        gap: 5px;
        align-items: center;
        font-size: 12px;
      }
      .prompt-row .meta {
        margin-left: auto;
      }
      .card {
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--panel);
        padding: 6px 8px;
      }
      .universe-card {
        display: flex;
        gap: 8px;
        align-items: center;
        min-width: 0;
      }
      .universe-text {
        min-width: 0;
      }
      .universe-text strong {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .last {
        border-color: var(--accent);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .meta {
        font-size: 11px;
        color: var(--muted);
      }
      .link {
        background: none;
        border: none;
        padding: 0;
        font: inherit;
        font-size: 11px;
        color: var(--accent);
        cursor: pointer;
        text-decoration: underline;
      }
      .spacer {
        flex: 1;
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
      .error {
        color: var(--danger);
      }
      .muted {
        color: var(--muted);
      }
      .close {
        position: absolute;
        top: 8px;
        right: 8px;
      }
    `,
  ];

  declare overlay: boolean;
  declare _chats: ChatSummary[];
  declare _filter: string;
  declare _universes: UniverseSummary[];
  declare _universeFilter: string;
  declare _selected: string;
  declare _card: UniverseCard | null;
  declare _scenario: string;
  declare _name: string;
  declare _connection: string;
  declare _connections: Connection[];

  private unsubscribeConnections?: () => void;
  declare _promptbook: PromptbookEntry[];
  declare _profileRefs: string[];
  declare _promptFilter: string;
  declare _selectedPrompts: string[];
  declare _error: string;
  declare _busy: boolean;

  constructor() {
    super();
    this.overlay = false;
    this._chats = [];
    this._filter = "";
    this._universes = [];
    this._universeFilter = "";
    this._selected = "";
    this._card = null;
    this._scenario = "";
    this._name = "";
    this._connection = "";
    this._connections = [];
    this._promptbook = [];
    this._profileRefs = [];
    this._promptFilter = "";
    this._selectedPrompts = [];
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribeConnections = connections.subscribe((list) => {
      const previous = new Set(this._connections.map((c) => String(c.id)));
      const chat = connectionsFor(list, "chat");
      this._connections = chat;
      const added = previous.size > 0 ? chat.find((c) => !previous.has(String(c.id))) : undefined;
      this.syncConnectionSelection(added);
    });
    void this.load();
  }

  disconnectedCallback(): void {
    this.unsubscribeConnections?.();
    super.disconnectedCallback();
  }

  /** Keeps a real connection selected; prefers new, then the last used. */
  private syncConnectionSelection(preferred?: Connection): void {
    const ids = new Set(this._connections.map((c) => String(c.id)));
    if (this._connection && ids.has(this._connection)) return;
    let remembered = "";
    try {
      remembered = localStorage.getItem("chronicles.lastChatConnection") ?? "";
    } catch {
      remembered = "";
    }
    const pick = preferred && ids.has(String(preferred.id))
      ? preferred
      : remembered
        ? this._connections.find((c) => String(c.id) === remembered) ?? this._connections[0]
        : this._connections[0];
    this._connection = pick ? String(pick.id) : "";
  }

  private async load(): Promise<void> {
    try {
      const [chats, universes, chatConns, prompts, profile] = await Promise.all([
        api.chats.list(),
        api.universes.list(),
        connections.load().then((list) => connectionsFor(list, "chat")),
        api.promptbook.list(),
        loadProfile(),
      ]);
      this._chats = chats.chats;
      this._universes = universes.universes;
      this._connections = chatConns;
      this.syncConnectionSelection();
      this._promptbook = prompts.entries;
      const config = profile.config;
      this._profileRefs = Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [];
      if (!this._selected && this._universes.length > 0) {
        await this.selectUniverse(this._universes[0].name);
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  /** Entries already included by the user profile. */
  private defaultPromptRefs(): string[] {
    return Array.from(new Set(this._profileRefs));
  }

  /** Promptbook entries available as chat-scoped extras. */
  private extraPromptEntries(): PromptbookEntry[] {
    const defaults = new Set(this.defaultPromptRefs());
    return this._promptbook.filter(
      (entry) =>
        !defaults.has(entry.name) &&
        matchesSearch([entry.name, entry.note, entry.text], this._promptFilter),
    );
  }

  private togglePrompt(name: string): void {
    this._selectedPrompts = this._selectedPrompts.includes(name)
      ? this._selectedPrompts.filter((n) => n !== name)
      : [...this._selectedPrompts, name];
  }

  private filteredChats(): ChatSummary[] {
    return this._chats.filter((c) =>
      matchesSearch([c.id, c.name, c.universe, c.scenario], this._filter),
    );
  }

  private filteredUniverses(): UniverseSummary[] {
    return this._universes.filter((u) =>
      matchesSearch([u.name, displayName(u.name), u.note], this._universeFilter),
    );
  }

  private open(id: number): void {
    this.dispatchEvent(new CustomEvent<number>("select-chat", { detail: id, bubbles: true, composed: true }));
    if (this.overlay) this.dispatchEvent(new CustomEvent("close"));
  }

  private async deleteChat(id: number, e: Event): Promise<void> {
    e.stopPropagation();
    if (!(await confirmAction("Delete chat", `Permanently delete chat #${id}?`, true, "Delete"))) return;
    try {
      await api.chats.delete(id);
      if (store.activeChatId === id) {
        this.dispatchEvent(new CustomEvent<number>("chat-deleted", { detail: id, bubbles: true, composed: true }));
      }
      await this.load();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private async restart(): Promise<void> {
    await this.load();
    if (store.activeChatId) this.open(store.activeChatId);
  }

  private async selectUniverse(name: string): Promise<void> {
    this._selected = name;
    this._scenario = "";
    this._name = "";
    this._card = null;
    if (!name) return;
    try {
      this._card = await api.universes.get(name);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private chooseScenario(name: string): void {
    this._scenario = name;
  }

  private guideConnection(): void {
    this.dispatchEvent(
      new CustomEvent("open-connection-guide", {
        detail: { need: "chat", reason: "missing" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openConnections(): void {
    this.dispatchEvent(
      new CustomEvent("open-settings", {
        detail: { tab: "connections" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private connectionOptions(): SelectOption[] {
    return this._connections.map((connection) => ({
      key: String(connection.id),
      label: connection.name,
      meta: [connection.type, connection.provider, connection.config?.model]
        .filter(Boolean)
        .join(" · "),
    }));
  }

  private async create(): Promise<void> {
    if (!this._selected || this._busy) return;
    this._busy = true;
    try {
      const scenario = this._card?.scenarios?.find((s) => s.name === this._scenario);
      const firstGreeting = scenario?.first_messages?.length ? 0 : undefined;
      const info = await api.chats.create({
        universe: this._selected,
        name: this._name.trim() || undefined,
        scenario: this._scenario || undefined,
        greeting_index: this._scenario ? firstGreeting : undefined,
        connection_id: Number(this._connection) || 0,
        promptbook: this._selectedPrompts.length ? this._selectedPrompts : undefined,
      });
      this._selectedPrompts = [];
      this._promptFilter = "";
      this._name = "";
      try {
        if (Number(this._connection) > 0) {
          localStorage.setItem("chronicles.lastChatConnection", this._connection);
        }
      } catch {
        // storage unavailable
      }
      await this.load();
      this.open(info.id);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    } finally {
      this._busy = false;
    }
  }

  private fmtTime(ts: number): string {
    if (!ts) return "";
    return new Date(ts * 1000).toLocaleString();
  }

  render() {
    const last = this._chats[0];
    const list = this.filteredChats();
    const universes = this.filteredUniverses();
    const scenario = this._card?.scenarios?.find((s) => s.name === this._scenario);
    const defaultPrompts = this.defaultPromptRefs();
    const extraPrompts = this.extraPromptEntries();
    return html`
      ${this.overlay
        ? html`<button class="close" @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>`
        : null}
      <h2>Chats</h2>
      <div class="cols">
        <div class="col">
          ${last
            ? html`<div class="card last">
                <div class="row">
                  <strong>Last chat</strong>
                  <span class="meta">#${last.id} · ${last.universe}${last.scenario ? " / " + last.scenario : ""}</span>
                  <span class="spacer"></span>
                  <button @click=${() => this.open(last.id)}>Resume</button>
                </div>
                <div class="meta">${this.fmtTime(last.last_activity)} · ${last.turns} turns</div>
              </div>`
            : html`<div class="muted">No chats yet. Create one from the right.</div>`}
          <div class="row">
            <input
              placeholder="filter chats (id / universe / scenario)…"
              .value=${this._filter}
              @input=${(e: Event) => (this._filter = (e.target as HTMLInputElement).value)}
            />
            <button @click=${this.restart}>Restart chat</button>
          </div>
          <div class="scroll">
            ${list.map(
              (c) => html`<div class="card" @dblclick=${() => this.open(c.id)} title="double-click to open">
                <div class="row">
                  <button @click=${() => this.open(c.id)}>#${c.id}</button>
                  <span>${c.name || displayName(c.universe)}${c.scenario ? " / " + c.scenario : ""}</span>
                  <span class="spacer"></span>
                  <span class="meta">${c.turns} turns</span>
                  <button @click=${() => this.open(c.id)}>Resume</button>
                  <button title="delete" @click=${(e: Event) => this.deleteChat(c.id, e)}>×</button>
                </div>
                <div class="meta">${this.fmtTime(c.last_activity)}</div>
              </div>`,
            )}
          </div>
        </div>
        <div class="col">
          <h3>New chat</h3>
          <input
            placeholder="filter universes…"
            .value=${this._universeFilter}
            @input=${(e: Event) => (this._universeFilter = (e.target as HTMLInputElement).value)}
          />
          <div class="scroll universes">
            ${universes.map(
              (u) => html`<div
                class="card ${u.name === this._selected ? "last" : ""}"
                @click=${() => this.selectUniverse(u.name)}
              >
                <div class="universe-card">
                  <entity-avatar .src=${u.image ? universeImageURL(u.name, u.image) : ""} .name=${displayName(u.name)} .size=${34}></entity-avatar>
                  <div class="universe-text">
                    <strong>${displayName(u.name)}</strong>
                    <div class="meta">${u.note ?? ""}</div>
                  </div>
                </div>
              </div>`,
            )}
          </div>
          ${this._card
            ? html`
                <div class="newchat">
                  <h3>${displayName(this._card.name)}</h3>
                  <label class="meta">Chat name
                    <input
                      placeholder="default: scenario or universe"
                      .value=${this._name}
                      @input=${(e: Event) => (this._name = (e.target as HTMLInputElement).value)}
                    />
                  </label>
                  <label class="meta">Scenario
                    <select .value=${this._scenario} @change=${(e: Event) => this.chooseScenario((e.target as HTMLSelectElement).value)}>
                      <option value="">none</option>
                      ${(this._card.scenarios ?? []).map((s) => html`<option value=${s.name}>${s.name}</option>`)}
                    </select>
                  </label>
                  ${scenario?.note ? html`<div class="meta">${scenario.note}</div>` : null}
                  <label class="meta">Connection
                    <ui-select
                      .items=${this.connectionOptions()}
                      .value=${this._connection}
                      placeholder=${this._connections.length ? "select a connection…" : "no connections"}
                      searchable
                      virtual
                      row-height="30"
                      menu-height="280"
                      empty-text="No chat connections yet"
                      ?disabled=${this._connections.length === 0}
                      action-icon="+"
                      action-title="Create a connection in Settings → Connections"
                      @change=${(e: CustomEvent<SelectChangeDetail>) => (this._connection = String(e.detail.key))}
                      @select-action=${this.openConnections}
                    ></ui-select>
                  </label>
                  ${this._connections.length === 0
                    ? html`<div class="meta">
                        No chat connections yet.
                        <button type="button" class="link" @click=${this.guideConnection}>
                          Create one in Settings → Connections
                        </button>
                      </div>`
                    : null}

                  <div class="promptbook">
                    <h4>Promptbook</h4>
                    ${defaultPrompts.length
                      ? html`<div class="chips">
                          ${defaultPrompts.map((name) => html`<span class="chip" title="included by the universe/profile">${name} · default</span>`)}
                        </div>`
                      : null}
                    ${this._promptbook.length === 0
                      ? html`<div class="muted">No promptbook entries yet.</div>`
                      : html`
                          <input
                            placeholder="filter promptbook…"
                            .value=${this._promptFilter}
                            @input=${(e: Event) => (this._promptFilter = (e.target as HTMLInputElement).value)}
                          />
                          <div class="prompt-list">
                            ${extraPrompts.length
                              ? extraPrompts.map(
                                  (entry) => html`<label class="prompt-row">
                                    <input
                                      type="checkbox"
                                      .checked=${this._selectedPrompts.includes(entry.name)}
                                      @change=${() => this.togglePrompt(entry.name)}
                                    />
                                    <span title=${entry.text.slice(0, 300)}>${entry.name}</span>
                                  </label>`,
                                )
                              : html`<div class="muted">All entries are already included by default.</div>`}
                          </div>
                        `}
                    ${this._selectedPrompts.length
                      ? html`<div class="meta">${this._selectedPrompts.length} extra selected</div>`
                      : null}
                  </div>

                  <button ?disabled=${this._busy} @click=${this.create}>${this._busy ? "creating…" : "create chat"}</button>
                </div>
              `
            : null}
          ${this._error ? html`<div class="error">${this._error}</div>` : null}
        </div>
      </div>
    `;
  }
}

customElements.define("chat-explorer", ChatExplorer);
