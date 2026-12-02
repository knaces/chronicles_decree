import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { loadProfile } from "../../state/profile";
import { connections, connectionsFor } from "../../state/connections";
import { publishChange, subscribeChange } from "../../state/changes";
import { toast } from "../../state/toast";
import { confirmAction } from "../overlays/prompt-dialog";
import type { ChatInfo, ConnectionSummary, UniverseCard } from "../../api/types";
import "../ui/ui-tabs";
import "../ui/ui-picker";
import "./chat-images-panel";
import "./chat-history-panel";
import "./chat-regex-panel";
import "../ui/ui-pick-panel";
import "../ui/ui-help";
import { renderGeneralTab } from "./chat-settings-views";
import { errorMessage } from "../../api/errors";

type Tab = "general" | "images" | "history" | "regex";

const TABS = [
  { id: "general", label: "General" },
  { id: "images", label: "Images" },
  { id: "history", label: "History" },
  { id: "regex", label: "Regex" },
];

// Chat settings: scenario/connection, instructions, promptbook, and
// chat-level image/history overrides. The General tab is rendered by
// `chat-settings-views.ts`; the other tabs are their own panels.
export class ChatSettings extends LitElement {
  static properties = {
    initialTab: { attribute: false },
    standalone: { type: Boolean, reflect: true },
    _tab: { state: true },
    _info: { state: true },
    _card: { state: true },
    _connections: { state: true },
    _instructions: { state: true },
    _post: { state: true },
    _promptbook: { state: true },
    _promptRefs: { state: true },
    _allPrompts: { state: true },
    _promptNotes: { state: true },
    _promptText: { state: true },
    _promptPlacement: { state: true },
    _promptScope: { state: true },
    _chatRefs: { state: true },
    _profileRefs: { state: true },
    _scenario: { state: true },
    _name: { state: true },
    _connection: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    formStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 60;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
      }
      :host([standalone]) {
        background: var(--bg);
        place-items: stretch;
      }
      :host([standalone]) .box {
        width: 100%;
        max-height: none;
        height: 100%;
        border: none;
        border-radius: 0;
        padding: 14px;
      }
      .box {
        width: min(920px, 96vw);
        max-height: 92vh;
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: var(--space-3);
        display: grid;
        gap: 10px;
        font-size: calc(var(--font-label) + 1px);
      }
      h3,
      h4 {
        margin: 0;
      }
      .checks {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 2px 10px;
      }
      .prompt-list {
        display: grid;
        gap: 2px;
      }
      .picker-title {
        margin: 8px 0 0;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .prompt-picker {
        margin-top: 4px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }
      .prompt-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--space-2);
        align-items: center;
        padding: 4px 0;
        border-bottom: 1px solid var(--border);
      }
      .prompt-main {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .prompt-name {
        font-size: var(--font-label);
      }
      .prompt-note {
        font-size: var(--font-hint);
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .prompt-actions {
        display: flex;
        gap: var(--space-1);
        align-items: center;
      }
      .check {
        display: flex;
        gap: var(--space-1);
        align-items: center;
      }
      .toggle {
        min-width: 34px;
        padding: 1px 6px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .toggle.on {
        border-color: var(--accent);
        color: var(--accent);
      }
      .link {
        padding: 0 4px;
        font-size: calc(var(--font-hint) - 1px);
        line-height: 16px;
        color: var(--muted);
        border-color: transparent;
        background: transparent;
      }
      .link:hover {
        color: var(--accent);
        border-color: var(--border);
      }

      .head {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .head-actions {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .tab-body {
        display: grid;
        gap: 10px;
      }
    `,
  ];

  declare _tab: Tab;
  declare initialTab: string;
  declare standalone: boolean;
  declare _info: ChatInfo | null;
  declare _card: UniverseCard | null;
  declare _connections: ConnectionSummary[];
  declare _instructions: Record<string, boolean>;
  declare _post: Record<string, boolean>;
  declare _promptbook: Record<string, boolean>;
  declare _promptRefs: string[];
  declare _allPrompts: string[];
  declare _promptNotes: Record<string, string>;
  declare _promptText: Record<string, string>;
  declare _promptPlacement: Record<string, string>;
  declare _promptScope: Record<string, string[]>;
  declare _chatRefs: string[];
  declare _profileRefs: string[];
  declare _scenario: string;
  declare _name: string;
  declare _connection: string;
  declare _error: string;
  private loadedChatId: number | null = null;
  private unsubscribe?: () => void;
  private detachChanges?: () => void;

  constructor() {
    super();
    this.initialTab = "";
    this.standalone = false;
    this._tab = "general";
    this._info = null;
    this._card = null;
    this._connections = [];
    this._instructions = {};
    this._post = {};
    this._promptbook = {};
    this._promptRefs = [];
    this._allPrompts = [];
    this._promptNotes = {};
    this._promptText = {};
    this._promptPlacement = {};
    this._promptScope = {};
    this._chatRefs = [];
    this._profileRefs = [];
    this._scenario = "";
    this._name = "";
    this._connection = "0";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.detachChanges = subscribeChange(
      ["promptbook", "chat-settings"],
      (change) => void this.load(change.domain === "chat-settings"),
      { remoteOnly: true },
    );
    this.unsubscribe = store.subscribe(() => {
      if (store.activeChatId !== this.loadedChatId) {
        void this.load();
        return;
      }
      this.syncFromStore();
    });
    void this.load();
  }

  disconnectedCallback(): void {
    this.detachChanges?.();
    this.detachChanges = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  protected firstUpdated(): void {
    if (this.initialTab && TABS.some((tab) => tab.id === this.initialTab)) {
      this._tab = this.initialTab as Tab;
    }
  }

  private async load(force = false): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      this.loadedChatId = null;
      this._error = "No active chat.";
      return;
    }
    this.loadedChatId = chatId;
    this._error = "";
    try {
      const [info, conns, profile, prompts] = await Promise.all([
        this.readInfo(force, chatId),
        connections.load(),
        loadProfile(),
        api.promptbook.list(),
      ]);
      if (store.activeChatId !== chatId) return;
      if (!info) {
        this._error = "No active chat.";
        return;
      }
      this._connections = connectionsFor(conns, "chat");
      const config = profile.config;
      const userRefs = Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [];
      this._profileRefs = Array.from(new Set(userRefs));
      this._allPrompts = prompts.entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
      this._promptNotes = Object.fromEntries(
        prompts.entries.map((entry) => [entry.name, entry.note ?? ""]),
      );
      this._promptText = Object.fromEntries(
        prompts.entries.map((entry) => [entry.name, entry.text ?? ""]),
      );
      this._promptPlacement = Object.fromEntries(
        prompts.entries.map((entry) => [entry.name, entry.placement === "post" ? "post" : "instruction"]),
      );
      this._promptScope = Object.fromEntries(
        prompts.entries.map((entry) => [
          entry.name,
          entry.scope?.length ? entry.scope : ["user", "party", "universe"],
        ]),
      );
      if (!this._card || this._card.name !== info.universe) {
        this._card = await api.universes.get(info.universe);
      }
      const latest = store.chatInfo;
      this.applyInfo(latest?.id === chatId ? latest : info);
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Store snapshot first; the store owns the chat-session read path. */
  private async readInfo(force: boolean, chatId: number): Promise<ChatInfo | null> {
    const cached = store.chatInfo;
    if (!force && cached?.id === chatId) return cached;
    return store.refreshChatSettings();
  }

  /** A same-window write updates the inherited layers without a request. */
  private syncFromStore(): void {
    const info = store.chatInfo;
    if (!info || info.id !== this.loadedChatId || info === this._info) return;
    this.applyInfo(info);
  }

  /**
   * Copies the store snapshot into the rendered fields. A field the user
   * edited away from the previous snapshot is a draft and survives the copy.
   */
  private applyInfo(info: ChatInfo): void {
    const prev = this._info;
    if (!prev || this._scenario === (prev.scenario ?? "")) this._scenario = info.scenario ?? "";
    if (!prev || this._name === (prev.name ?? "")) this._name = info.name ?? "";
    if (!prev || this._connection === String(prev.connection_id ?? 0)) {
      this._connection = String(info.connection_id ?? 0);
    }
    this._instructions = { ...(info.instructions ?? {}) };
    this._post = { ...(info.post_instructions ?? {}) };
    this._promptbook = { ...(info.promptbook ?? {}) };
    this._chatRefs = Array.from(new Set(info.promptbook_refs ?? []));
    this._promptRefs = Array.from(new Set([...this._profileRefs, ...this._chatRefs]));
    this._info = info;
  }

  async toggleInstruction(
    kind: "instructions" | "post_instructions" | "promptbook",
    name: string,
    next: boolean,
  ): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !this._info) return;
    const current =
      kind === "instructions" ? this._instructions : kind === "post_instructions" ? this._post : this._promptbook;
    const map = { ...current, [name]: next };
    try {
      const updated = await api.chats.updateSettings(chatId, { [kind]: map });
      store.setChatInfo(updated);
      this.applyInfo(updated);
      publishChange("chat-settings", { chatId });
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  async save(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !this._info) return;
    this._error = "";
    try {
      const patch: Record<string, unknown> = {
        connection_id: Number(this._connection) || 0,
        instructions: this._instructions,
        post_instructions: this._post,
        promptbook: this._promptbook,
      };
      // Only send a scenario switch when it changed; a present scenario
      // also resets the selected greeting server-side.
      if (this._scenario !== (this._info.scenario ?? "")) {
        patch.scenario = this._scenario;
      }
      const name = this._name.trim();
      if (name && name !== (this._info.name ?? "")) {
        patch.name = name;
      }
      const updated = await api.chats.updateSettings(chatId, patch);
      store.setChatInfo(updated);
      this.applyInfo(updated);
      publishChange("chat-settings", { chatId });
      await store.refreshTurns();
      toast("chat settings saved", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Clears every per-chat toggle override, returning to card defaults. */
  async resetToggles(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !this._info) return;
    const ok = await confirmAction(
      "Reset toggles",
      "Reset instruction, post-instruction, and promptbook toggles to the universe defaults?",
      true,
      "Reset",
    );
    if (!ok) return;
    this._error = "";
    try {
      const updated = await api.chats.updateSettings(chatId, {
        instructions: {},
        post_instructions: {},
        promptbook: {},
      });
      store.setChatInfo(updated);
      this.applyInfo(updated);
      publishChange("chat-settings", { chatId });
      toast("toggles reset to defaults", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Replaces the chat-scoped promptbook refs and refreshes the session. */
  private async patchPromptRefs(next: string[]): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !this._info) return;
    this._error = "";
    try {
      const updated = await api.chats.updateSettings(chatId, { promptbook_refs: next });
      store.setChatInfo(updated);
      this.applyInfo(updated);
      publishChange("chat-settings", { chatId });
      publishChange("promptbook", { attached: next.length });
      toast("promptbook attachments updated", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  attachPrompt(name: string): Promise<void> {
    if (this._chatRefs.includes(name)) return Promise.resolve();
    return this.patchPromptRefs([...this._chatRefs, name]);
  }

  detachPrompt(name: string): Promise<void> {
    if (!this._chatRefs.includes(name)) return Promise.resolve();
    return this.patchPromptRefs(this._chatRefs.filter((entry) => entry !== name));
  }

  /** Scenario changes are saved explicitly; the server resets the greeting. */
  changeScenario(name: string): void {
    this._scenario = name;
  }

  setName(value: string): void {
    this._name = value;
  }

  setConnection(value: string): void {
    this._connection = value;
  }

  /** Opens this panel in a chat-pinned child window. */
  private popOut(): void {
    this.dispatchEvent(
      new CustomEvent("open-chat-settings-window", {
        detail: { tab: this._tab },
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const info = this._info;
    return html`
      <div class="box">
        <div class="head">
          <h3>Chat settings ${info ? html`<span class="muted">#${info.id} · ${info.universe}</span>` : null}</h3>
          <div class="head-actions">
            ${this.standalone
              ? null
              : html`<button title="Open chat settings in its own window" @click=${this.popOut}>pop out</button>`}
            <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
          </div>
        </div>
        <ui-tabs
          .tabs=${TABS}
          .active=${this._tab}
          @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail as Tab)}
        ></ui-tabs>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${info
          ? html`
              <div class="tab-body">
                ${this._tab === "general" ? renderGeneralTab(this) : null}
                ${this._tab === "images"
                  ? html`<chat-images-panel .chatId=${info.id}></chat-images-panel>`
                  : null}
                ${this._tab === "history"
                  ? html`<chat-history-panel .chatId=${info.id}></chat-history-panel>`
                  : null}
                ${this._tab === "regex"
                  ? html`<chat-regex-panel .chatId=${info.id}></chat-regex-panel>`
                  : null}
              </div>
            `
          : null}
      </div>
    `;
  }
}

customElements.define("chat-settings", ChatSettings);
