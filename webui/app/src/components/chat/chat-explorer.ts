import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { connections, connectionsFor, profileConnectionDefaults } from "../../state/connections";
import { loadProfile, subscribeProfile } from "../../state/profile";
import type {
  ChatSummary,
  Connection,
  PromptbookEntry,
  UniverseCard,
  UniverseSummary,
} from "../../api/types";
import { confirmAction } from "../overlays/prompt-dialog";
import { subscribeChange } from "../../state/changes";
import { chooseChatConnection, lastChatConnection, rememberChatConnection } from "../../state/last-connection";
import "../ui/ui-picker";
import "../ui/ui-entity-avatar";
import "../ui/ui-pick-panel";
import { renderChatList, renderLastChat, renderNewChat } from "./chat-explorer-views";
import { errorMessage } from "../../api/errors";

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
    uiStyles,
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
        font-size: calc(var(--font-title) + 1px);
      }
      h3 {
        margin: 0 0 6px;
        font-size: calc(var(--font-label) + 1px);
      }
      .cols {
        display: grid;
        grid-template-columns: minmax(280px, 1fr) minmax(320px, 1.2fr);
        gap: var(--space-3);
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
        border-radius: var(--radius);
        padding: 6px;
        display: grid;
        gap: var(--space-1);
      }
      .promptbook h4 {
        margin: 0;
        font-size: var(--font-label);
        color: var(--muted);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-1);
      }
      .chip {
        font-size: calc(var(--font-hint) - 1px);
        border: 1px solid var(--border);
        border-radius: var(--radius-pill);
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
        font-size: var(--font-label);
      }
      .prompt-copy {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .prompt-note {
        color: var(--muted);
        font-size: var(--font-hint);
        overflow-wrap: anywhere;
      }
      .prompt-row .meta {
        margin-left: auto;
      }
      .card {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--panel);
        padding: 6px 8px;
      }
      .universe-card {
        display: flex;
        gap: var(--space-2);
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

      .meta {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .link {
        background: none;
        border: none;
        padding: 0;
        font: inherit;
        font-size: var(--font-hint);
        color: var(--accent);
        cursor: pointer;
        text-decoration: underline;
      }
      input,
      select,
      textarea {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }
      .close {
        position: absolute;
        top: 8px;
        right: 8px;
      }
      @media (max-width: 760px) {
        :host {
          /* One scroll surface on small screens: the chat list keeps a bounded
             height and the new-chat form below it flows into the page instead
             of being clipped by the explorer viewport. */
          overflow-y: auto;
          overflow-x: hidden;
          overscroll-behavior: contain;
          -webkit-overflow-scrolling: touch;
          padding-bottom: max(10px, env(safe-area-inset-bottom));
        }
        .cols {
          grid-template-columns: 1fr;
          height: auto;
          align-content: start;
        }
        .chats {
          flex: 0 0 auto;
          height: min(360px, 42vh);
          min-height: 200px;
        }
        .newchat {
          overflow: visible;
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
  private detachUniverseChange?: () => void;
  private detachProfile?: () => void;
  /** user.config.connections.chat_connection; 0 when unset. */
  private profileChatConnection = 0;
  /** True once the user picks a connection in this form session. */
  private connectionTouched = false;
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
    this.detachUniverseChange = subscribeChange("universes", () => {
      void this.load();
    });
    this.unsubscribeConnections = connections.subscribe((list) => {
      const previous = new Set(this._connections.map((c) => String(c.id)));
      const chat = connectionsFor(list, "chat");
      this._connections = chat;
      const added = previous.size > 0 ? chat.find((c) => !previous.has(String(c.id))) : undefined;
      this.syncConnectionSelection(added);
    });
    this.detachProfile = subscribeProfile((profile) => {
      const chatDefault = profileConnectionDefaults(profile.config).chat;
      if (chatDefault === this.profileChatConnection) return;
      this.profileChatConnection = chatDefault;
      this.syncConnectionSelection();
    });
    void this.load();
  }

  disconnectedCallback(): void {
    this.detachUniverseChange?.();
    this.unsubscribeConnections?.();
    this.detachProfile?.();
    super.disconnectedCallback();
  }

  /** Keeps a real connection selected; profile default, then new/last used. */
  private syncConnectionSelection(preferred?: Connection): void {
    const pick = chooseChatConnection({
      available: this._connections.map((connection) => connection.id),
      current: this._connection,
      touched: this.connectionTouched,
      profileDefault: this.profileChatConnection,
      preferred: preferred?.id,
      remembered: lastChatConnection(),
    });
    this._connection = pick ? String(pick) : "";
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
      this.profileChatConnection = profileConnectionDefaults(profile.config).chat;
      this.syncConnectionSelection();
      this._promptbook = prompts.entries;
      const config = profile.config;
      this._profileRefs = Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [];
      if (!this._selected && this._universes.length > 0) {
        await this.selectUniverse(this._universes[0].name);
      }
    } catch (err) {
      this._error = errorMessage(err);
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
    this.connectionTouched = true;
  }

  setPromptFilter(value: string): void {
    this._promptFilter = value;
  }

  open(id: number): void {
    this.dispatchEvent(new CustomEvent<number>("select-chat", { detail: id, bubbles: true, composed: true }));
    if (this.overlay) this.dispatchEvent(new CustomEvent("close"));
  }

  openSearch(): void {
    this.dispatchEvent(
      new CustomEvent("open-history-search", { detail: { scope: "profile" }, bubbles: true, composed: true }),
    );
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
      this._error = errorMessage(err);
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
      const card = await api.universes.get(name);
      if (this._selected !== name) return;
      this._card = card;
      // New chats start on the universe's first scenario; "none" stays a choice.
      this._scenario = card.scenarios?.[0]?.name ?? "";
    } catch (err) {
      this._error = errorMessage(err);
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
      rememberChatConnection(this._connection);
      await this.load();
      this.open(info.id);
    } catch (err) {
      this._error = errorMessage(err);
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
