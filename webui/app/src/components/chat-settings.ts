import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { toast } from "../state/toast";
import type { ChatInfo, ConnectionSummary, UniverseCard } from "../api/types";

// Chat settings: scenario/connection, instruction toggles, promptbook
// overrides. The chat lorebook lives in its own overlay.
export class ChatSettings extends LitElement {
  static properties = {
    _info: { state: true },
    _card: { state: true },
    _connections: { state: true },
    _instructions: { state: true },
    _post: { state: true },
    _promptbook: { state: true },
    _promptRefs: { state: true },
    _scenario: { state: true },
    _greeting: { state: true },
    _connection: { state: true },
    _imageConnections: { state: true },
    _imageTextConnections: { state: true },
    _image: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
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
        width: min(760px, 94vw);
        max-height: 90vh;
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
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
      }
      select,
      input,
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
    `,
  ];

  declare _info: ChatInfo | null;
  declare _card: UniverseCard | null;
  declare _connections: ConnectionSummary[];
  declare _instructions: Record<string, boolean>;
  declare _post: Record<string, boolean>;
  declare _promptbook: Record<string, boolean>;
  declare _promptRefs: string[];
  declare _scenario: string;
  declare _greeting: string;
  declare _connection: string;
  declare _imageConnections: ConnectionSummary[];
  declare _imageTextConnections: ConnectionSummary[];
  declare _image: import("../api/types").ImageSettings | null;
  declare _error: string;

  constructor() {
    super();
    this._info = null;
    this._card = null;
    this._connections = [];
    this._instructions = {};
    this._post = {};
    this._promptbook = {};
    this._promptRefs = [];
    this._scenario = "";
    this._greeting = "-1";
    this._connection = "0";
    this._imageConnections = [];
    this._imageTextConnections = [];
    this._image = null;
    this._error = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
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
      this._imageConnections = conns.connections.filter(
        (c) => c.type === "image" || (c.type === "multimodal" && c.config?.multimodal?.image === true),
      );
      this._imageTextConnections = conns.connections.filter(
        (c) => c.type === "image_textgen" || c.type === "chat" || c.type === "multimodal",
      );
      this._image = (info.image as import("../api/types").ImageSettings | undefined) ?? null;
      this._scenario = info.scenario ?? "";
      this._greeting =
        info.greeting_index !== undefined && info.greeting_index >= 0
          ? String(info.greeting_index)
          : "-1";
      this._connection = String(info.connection_id ?? 0);
      const card = await api.universes.get(info.universe);
      this._card = card;
      this._instructions = { ...(info.instructions ?? {}) };
      this._post = { ...(info.post_instructions ?? {}) };
      this._promptbook = { ...(info.promptbook ?? {}) };
      const config = (user.config ?? {}) as Record<string, unknown>;
      const userRefs = Array.isArray(config.promptbook) ? (config.promptbook as string[]) : [];
      this._promptRefs = Array.from(
        new Set([...(card.promptbook ?? []), ...userRefs, ...(info.promptbook_refs ?? [])]),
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
      const updated = await api.chats.updateSettings(chatId, {
        scenario: this._scenario,
        greeting_index: this._scenario ? Number(this._greeting) : -1,
        connection_id: Number(this._connection) || 0,
        instructions: this._instructions,
        post_instructions: this._post,
        promptbook: this._promptbook,
        image: this._image
          ? {
              enabled: this._image.auto.enabled,
              every_n: this._image.auto.every_n,
              probability: this._image.auto.probability,
              source: this._image.auto.source,
              regex: this._image.auto.regex,
              image_connection: this._image.image_connection,
              image_text_connection: this._image.image_text_connection,
              image_style: this._image.image_style,
              focus: this._image.focus,
              max_tokens: this._image.max_tokens,
              max_turns: this._image.max_turns,
              image_textgen_pre: this._image.image_textgen_pre,
              image_textgen_post: this._image.image_textgen_post,
              image_width: this._image.image_width,
              image_height: this._image.image_height,
              image_steps: this._image.image_steps,
              image_cfg: this._image.image_cfg,
              image_prompt: this._image.image_prompt,
              image_negativeprompt: this._image.image_negativeprompt,
            }
          : undefined,
      });
      this._info = updated;
      store.setChatInfo(updated);
      await store.refreshTurns();
      toast("chat settings saved", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    }
  }

  private scenarioNote(): string {
    return this._card?.scenarios?.find((s) => s.name === this._scenario)?.note ?? "";
  }

  private greetings(): string[] {
    return this._card?.scenarios?.find((s) => s.name === this._scenario)?.first_messages ?? [];
  }

  /** Scenario switch resets the greeting to that scenario's first entry. */
  private changeScenario(name: string): void {
    this._scenario = name;
    this._greeting = this.greetings().length > 0 ? "0" : "-1";
  }

  render() {
    const info = this._info;
    const card = this._card;
    const greetings = this.greetings();
    return html`
      <div class="box">
        <div class="head">
          <h3>Chat settings ${info ? html`<span class="muted">#${info.id} · ${info.universe}</span>` : null}</h3>
          <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${info
          ? html`
              <div class="grid">
                <label>Scenario
                  <select .value=${this._scenario} @change=${(e: Event) => this.changeScenario((e.target as HTMLSelectElement).value)}>
                    <option value="">none</option>
                    ${(card?.scenarios ?? []).map((s) => html`<option value=${s.name}>${s.name}</option>`)}
                  </select>
                </label>
                <label>Greeting
                  <select
                    .value=${this._greeting}
                    ?disabled=${greetings.length === 0}
                    @change=${(e: Event) => (this._greeting = (e.target as HTMLSelectElement).value)}
                  >
                    ${greetings.map(
                      (text, index) => html`<option value=${String(index)}>${text.slice(0, 80)}</option>`,
                    )}
                    <option value="-1">none</option>
                  </select>
                </label>
                <label>Connection
                  <select .value=${this._connection} @change=${(e: Event) => (this._connection = (e.target as HTMLSelectElement).value)}>
                    <option value="0">none</option>
                    ${this._connections.map((c) => html`<option value=${String(c.id)}>${c.name}</option>`)}
                  </select>
                </label>
              </div>
              ${this.scenarioNote() ? html`<div class="muted">${this.scenarioNote()}</div>` : null}

              <h4>Instructions</h4>
              <div class="checks">
                ${(card?.instructions ?? []).map((ins) => {
                  const def = ins.default_toggle ?? false;
                  const checked = this._instructions[ins.name] ?? def;
                  return html`<span class="check">
                    <button
                      class="toggle ${checked ? "on" : ""}"
                      @click=${() => this.toggleInstruction("instructions", ins.name, !checked)}
                    >${checked ? "on" : "off"}</button>
                    ${ins.name}
                  </span>`;
                })}
                ${(card?.post_instructions ?? []).map((ins) => {
                  const def = ins.default_toggle ?? false;
                  const checked = this._post[ins.name] ?? def;
                  return html`<span class="check">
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

              ${this._image
                ? html`
                    <h4>Images</h4>
                    <div class="grid">
                      <label>Image connection
                        <select .value=${String(this._image.image_connection)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_connection: Number((e.target as HTMLSelectElement).value) || 0 };
                        }}>
                          <option value="0">none (disabled)</option>
                          ${this._imageConnections.map((c) => html`<option value=${String(c.id)}>${c.name}</option>`)}
                        </select>
                      </label>
                      <label>Image text connection
                        <select .value=${String(this._image.image_text_connection)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_text_connection: Number((e.target as HTMLSelectElement).value) || 0 };
                        }}>
                          <option value="0">chat/universe connection</option>
                          ${this._imageTextConnections.map((c) => html`<option value=${String(c.id)}>${c.name}</option>`)}
                        </select>
                      </label>
                    </div>
                    <label class="check">
                      <input type="checkbox" .checked=${this._image.auto.enabled} @change=${(e: Event) => {
                        this._image = { ...this._image!, auto: { ...this._image!.auto, enabled: (e.target as HTMLInputElement).checked } };
                      }} />
                      auto-generate after replies
                    </label>
                    <div class="grid">
                      <label>every N replies
                        <input type="number" min="1" .value=${String(this._image.auto.every_n)} @change=${(e: Event) => {
                          this._image = { ...this._image!, auto: { ...this._image!.auto, every_n: Number((e.target as HTMLInputElement).value) || 1 } };
                        }} />
                      </label>
                      <label>probability
                        <input type="number" min="0" max="1" step="0.05" .value=${String(this._image.auto.probability)} @change=${(e: Event) => {
                          this._image = { ...this._image!, auto: { ...this._image!.auto, probability: Number((e.target as HTMLInputElement).value) } };
                        }} />
                      </label>
                      <label>source
                        <select .value=${this._image.auto.source} @change=${(e: Event) => {
                          this._image = { ...this._image!, auto: { ...this._image!.auto, source: (e.target as HTMLSelectElement).value } };
                        }}>
                          <option value="universe">universe replies</option>
                          <option value="any">any reply (reserved)</option>
                        </select>
                      </label>
                      <label>regex trigger
                        <input .value=${this._image.auto.regex} @change=${(e: Event) => {
                          this._image = { ...this._image!, auto: { ...this._image!.auto, regex: (e.target as HTMLInputElement).value } };
                        }} />
                      </label>
                    </div>
                    <label>image style
                      <textarea .value=${this._image.image_style} @change=${(e: Event) => {
                        this._image = { ...this._image!, image_style: (e.target as HTMLTextAreaElement).value };
                      }}></textarea>
                    </label>
                    <div class="grid">
                      <label>textgen pre
                        <textarea .value=${this._image.image_textgen_pre} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_textgen_pre: (e.target as HTMLTextAreaElement).value };
                        }}></textarea>
                      </label>
                      <label>textgen post
                        <textarea .value=${this._image.image_textgen_post} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_textgen_post: (e.target as HTMLTextAreaElement).value };
                        }}></textarea>
                      </label>
                    </div>
                    <div class="grid">
                      <label>width
                        <input type="number" min="0" .value=${String(this._image.image_width)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_width: Number((e.target as HTMLInputElement).value) || 0 };
                        }} />
                      </label>
                      <label>height
                        <input type="number" min="0" .value=${String(this._image.image_height)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_height: Number((e.target as HTMLInputElement).value) || 0 };
                        }} />
                      </label>
                      <label>steps
                        <input type="number" min="0" .value=${String(this._image.image_steps)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_steps: Number((e.target as HTMLInputElement).value) || 0 };
                        }} />
                      </label>
                      <label>CFG
                        <input type="number" min="0" step="0.1" .value=${String(this._image.image_cfg)} @change=${(e: Event) => {
                          this._image = { ...this._image!, image_cfg: Number((e.target as HTMLInputElement).value) || 0 };
                        }} />
                      </label>
                    </div>
                    <label>prompt template
                      <textarea .value=${this._image.image_prompt} @change=${(e: Event) => {
                        this._image = { ...this._image!, image_prompt: (e.target as HTMLTextAreaElement).value };
                      }}></textarea>
                    </label>
                    <label>negative prompt
                      <textarea .value=${this._image.image_negativeprompt} @change=${(e: Event) => {
                        this._image = { ...this._image!, image_negativeprompt: (e.target as HTMLTextAreaElement).value };
                      }}></textarea>
                    </label>
                  `
                : null}

              <div class="row"><button @click=${this.save}>save settings</button></div>
            `
          : null}
      </div>
    `;
  }
}

customElements.define("chat-settings", ChatSettings);
