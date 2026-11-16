import { LitElement, html, css } from "lit";
import { sharedStyles, formStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { confirmAction } from "./prompt-dialog";
import type { ChatInfo, ConnectionSummary, UniverseCard } from "../api/types";
import "./ui-tabs";
import "./chat-images-panel";
import "./chat-history-panel";
import "./chat-state-panel";

type Tab = "general" | "images" | "history" | "state";

const TABS = [
  { id: "general", label: "General" },
  { id: "images", label: "Images" },
  { id: "history", label: "History" },
  { id: "state", label: "State" },
];

// Chat settings: scenario/connection, instructions, promptbook, and
// chat-level image/history overrides.
export class ChatSettings extends LitElement {
  static properties = {
    initialTab: { attribute: false },
    _tab: { state: true },
    _info: { state: true },
    _card: { state: true },
    _connections: { state: true },
    _instructions: { state: true },
    _post: { state: true },
    _promptbook: { state: true },
    _promptRefs: { state: true },
    _scenario: { state: true },
    _name: { state: true },
    _connection: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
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
      .box {
        width: min(920px, 96vw);
        max-height: 92vh;
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 12px;
        display: grid;
        gap: 10px;
        font-size: 13px;
      }
      h3,
      h4 {
        margin: 0;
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
      }
      .toggle {
        min-width: 34px;
        padding: 1px 6px;
        font-size: 11px;
        color: var(--muted);
      }
      .toggle.on {
        border-color: var(--accent);
        color: var(--accent);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .error {
        color: var(--danger);
      }
      .muted {
        color: var(--muted);
      }
      .head {
        display: flex;
        justify-content: space-between;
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
  declare _info: ChatInfo | null;
  declare _card: UniverseCard | null;
  declare _connections: ConnectionSummary[];
  declare _instructions: Record<string, boolean>;
  declare _post: Record<string, boolean>;
  declare _promptbook: Record<string, boolean>;
  declare _promptRefs: string[];
  declare _scenario: string;
  declare _name: string;
  declare _connection: string;
  declare _error: string;

  constructor() {
    super();
    this.initialTab = "";
    this._tab = "general";
    this._info = null;
    this._card = null;
    this._connections = [];
    this._instructions = {};
    this._post = {};
    this._promptbook = {};
    this._promptRefs = [];
    this._scenario = "";
    this._name = "";
    this._connection = "0";
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("chronicles:promptbook-changed", this.onPromptbookChanged);
    void this.load();
  }

  disconnectedCallback(): void {
    window.removeEventListener("chronicles:promptbook-changed", this.onPromptbookChanged);
    super.disconnectedCallback();
  }

  /** Promptbook writes elsewhere refresh the referenced toggles while open. */
  private onPromptbookChanged = (): void => {
    void this.load();
  };

  protected firstUpdated(): void {
    if (this.initialTab && TABS.some((tab) => tab.id === this.initialTab)) {
      this._tab = this.initialTab as Tab;
    }
  }

  private async load(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      this._error = "No active chat.";
      return;
    }
    try {
      const [info, conns, user] = await Promise.all([
        api.chats.get(chatId),
        api.connections.list(),
        api.user.get(),
      ]);
      this._info = info;
      this._connections = conns.connections.filter((c) => c.type === "chat" || c.type === "multimodal");
      this._scenario = info.scenario ?? "";
      this._name = info.name ?? "";
      this._connection = String(info.connection_id ?? 0);
      const card = await api.universes.get(info.universe);
      this._card = card;
      this._instructions = { ...(info.instructions ?? {}) };
      this._post = { ...(info.post_instructions ?? {}) };
      this._promptbook = { ...(info.promptbook ?? {}) };
      const config = (user.config ?? {}) as Record<string, unknown>;
      const userRefs = Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [];
      this._promptRefs = Array.from(
        new Set([...userRefs, ...(info.promptbook_refs ?? [])]),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async toggleInstruction(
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
      this._info = updated;
      store.setChatInfo(updated);
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId });
      if (kind === "instructions") this._instructions = map;
      else if (kind === "post_instructions") this._post = map;
      else this._promptbook = map;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private async save(): Promise<void> {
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
      this._info = updated;
      store.setChatInfo(updated);
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId });
      await store.refreshTurns();
      toast("chat settings saved", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Clears every per-chat toggle override, returning to card defaults. */
  private async resetToggles(): Promise<void> {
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
      this._info = updated;
      this._instructions = { ...(updated.instructions ?? {}) };
      this._post = { ...(updated.post_instructions ?? {}) };
      this._promptbook = { ...(updated.promptbook ?? {}) };
      store.setChatInfo(updated);
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId });
      toast("toggles reset to defaults", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private scenarioNote(): string {
    return this._card?.scenarios?.find((s) => s.name === this._scenario)?.note ?? "";
  }

  /** Scenario changes are saved explicitly; the server resets the greeting. */
  private changeScenario(name: string): void {
    this._scenario = name;
  }

  private renderGeneral() {
    const card = this._card;
    return html`
      <label>Chat name
        <input
          .value=${this._name}
          placeholder="default: scenario or universe"
          @input=${(e: Event) => (this._name = (e.target as HTMLInputElement).value)}
        />
      </label>
      <div class="grid">
        <label>Scenario
          <select @change=${(e: Event) => this.changeScenario((e.target as HTMLSelectElement).value)}>
            <option value="" ?selected=${this._scenario === ""}>none</option>
            ${(card?.scenarios ?? []).map(
              (s) => html`<option value=${s.name} ?selected=${s.name === this._scenario}>${s.name}</option>`,
            )}
          </select>
        </label>
        <label>Connection
          <select @change=${(e: Event) => (this._connection = (e.target as HTMLSelectElement).value)}>
            <option value="0" ?selected=${this._connection === "0"}>none</option>
            ${this._connections.map(
              (c) => html`<option value=${String(c.id)} ?selected=${String(c.id) === this._connection}>${c.name}</option>`,
            )}
          </select>
        </label>
      </div>
      ${this.scenarioNote() ? html`<div class="muted">${this.scenarioNote()}</div>` : null}

      <h4>Instructions</h4>
      <div class="checks">
        ${(card?.instructions ?? []).map((ins) => {
          const required = ins.required === true;
          const checked = required || (this._instructions[ins.name] ?? ins.default_toggle ?? false);
          return required
            ? html`<span class="check">
                <span class="toggle on">required</span>
                ${ins.name}
              </span>`
            : html`<span class="check">
                <button
                  class="toggle ${checked ? "on" : ""}"
                  @click=${() => this.toggleInstruction("instructions", ins.name, !checked)}
                >${checked ? "on" : "off"}</button>
                ${ins.name}
              </span>`;
        })}
        ${(card?.post_instructions ?? []).map((ins) => {
          const required = ins.required === true;
          const checked = required || (this._post[ins.name] ?? ins.default_toggle ?? false);
          return required
            ? html`<span class="check">
                <span class="toggle on">required</span>
                ${ins.name} (post)
              </span>`
            : html`<span class="check">
                <button
                  class="toggle ${checked ? "on" : ""}"
                  @click=${() => this.toggleInstruction("post_instructions", ins.name, !checked)}
                >${checked ? "on" : "off"}</button>
                ${ins.name} (post)
              </span>`;
        })}
      </div>

      ${this._promptRefs.length
        ? html`<h4>Promptbook</h4>
            <div class="checks">
              ${this._promptRefs.map((name) => {
                const checked = this._promptbook[name] ?? true;
                return html`<span class="check">
                  <button
                    class="toggle ${checked ? "on" : ""}"
                    @click=${() => this.toggleInstruction("promptbook", name, !checked)}
                  >${checked ? "on" : "off"}</button>
                  ${name}
                </span>`;
              })}
            </div>`
        : null}

      <div class="row">
        <button @click=${this.save}>save general settings</button>
        <button title="Reset every instruction/post-instruction/promptbook toggle to the universe defaults" @click=${this.resetToggles}>
          reset toggles
        </button>
      </div>
    `;
  }

  render() {
    const info = this._info;
    return html`
      <div class="box">
        <div class="head">
          <h3>Chat settings ${info ? html`<span class="muted">#${info.id} · ${info.universe}</span>` : null}</h3>
          <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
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
                ${this._tab === "general" ? this.renderGeneral() : null}
                ${this._tab === "images"
                  ? html`<chat-images-panel .chatId=${info.id}></chat-images-panel>`
                  : null}
                ${this._tab === "history"
                  ? html`<chat-history-panel .chatId=${info.id}></chat-history-panel>`
                  : null}
                ${this._tab === "state"
                  ? html`<chat-state-panel .chatId=${info.id}></chat-state-panel>`
                  : null}
              </div>
            `
          : null}
      </div>
    `;
  }
}

customElements.define("chat-settings", ChatSettings);
