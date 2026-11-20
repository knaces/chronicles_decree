import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { connections, connectionsFor } from "../state/connections";
import { loadProfile } from "../state/profile";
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
import "./pick-panel";
import { renderChatList, renderLastChat, renderNewChat } from "./chat-explorer-views";

// Chat explorer / landing page: resume the last chat, filter history, or
// create a new chat from the universe list. State and actions live here;
// the three regions are rendered by `chat-explorer-views.ts`.
export class ChatExplorer extends LitElement {
  static properties = {
    overlay: { type: Boolean },
    _chats: { state: true },
    _universes: { state: true },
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
      .chats {
        flex: 1;
        min-height: 160px;
      }
      .universes {
        width: 100%;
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
      .prompt-copy {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .prompt-note {
        color: var(--muted);
        font-size: 11px;
        overflow-wrap: anywhere;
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
      @media (max-width: 760px) {
        .cols {
          grid-template-columns: 1fr;
          height: auto;
        }
        .universes {
          height: 220px;
          flex: 0 0 220px;
        }
      }
    `,
  ];

  declare overlay: boolean;
  declare _chats: ChatSummary[];
  declare _universes: UniverseSummary[];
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
    this._universes = [];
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

  /** Toggles one chat-scoped promptbook extra. */
  togglePrompt(name: string): void {
    this._selectedPrompts = this._selectedPrompts.includes(name)
      ? this._selectedPrompts.filter((n) => n !== name)
      : [...this._selectedPrompts, name];
  }

  setName(value: string): void {
    this._name = value;
  }

  setConnection(value: string): void {
    this._connection = value;
  }

  setPromptFilter(value: string): void {
    this._promptFilter = value;
  }

  open(id: number): void {
    this.dispatchEvent(new CustomEvent<number>("select-chat", { detail: id, bubbles: true, composed: true }));
    if (this.overlay) this.dispatchEvent(new CustomEvent("close"));
  }

  async deleteChat(id: number, e: Event): Promise<void> {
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

  async restart(): Promise<void> {
    await this.load();
    if (store.activeChatId) this.open(store.activeChatId);
  }

  async selectUniverse(name: string): Promise<void> {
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

  chooseScenario(name: string): void {
    this._scenario = name;
  }

  guideConnection(): void {
    this.dispatchEvent(
      new CustomEvent("open-connection-guide", {
        detail: { need: "chat", reason: "missing" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  openConnections(): void {
    this.dispatchEvent(
      new CustomEvent("open-settings", {
        detail: { tab: "connections" },
        bubbles: true,
        composed: true,
      }),
    );
  }

  async create(): Promise<void> {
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

  render() {
    return html`
      ${this.overlay
        ? html`<button class="close" @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>`
        : null}
      <h2>Chats</h2>
      <div class="cols">
        <div class="col">${renderLastChat(this)}${renderChatList(this)}</div>
        <div class="col">${renderNewChat(this)}</div>
      </div>
    `;
  }
}

customElements.define("chat-explorer", ChatExplorer);
