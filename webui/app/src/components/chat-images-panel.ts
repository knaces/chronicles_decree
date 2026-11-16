import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import type {
  ChatInfo,
  Connection,
  ImageSettings,
  ImageSettingsPatch,
} from "../api/types";

const IMAGE_KEYS = [
  "enabled",
  "every_n",
  "probability",
  "source",
  "regex",
  "image_connection",
  "image_text_connection",
  "image_style",
  "focus",
  "focus_text",
  "max_tokens",
  "max_turns",
  "image_textgen_pre",
  "image_textgen_post",
  "image_width",
  "image_height",
  "image_steps",
  "image_cfg",
  "image_prompt",
  "image_negativeprompt",
] as const;

type ImageKey = (typeof IMAGE_KEYS)[number];

function fallbackSettings(): ImageSettings {
  return {
    auto: { enabled: false, every_n: 1, probability: 1, source: "universe", regex: "" },
    image_connection: 0,
    image_text_connection: 0,
    image_style: "",
    focus: "freefocus",
    focus_text: "",
    max_tokens: 4000,
    max_turns: 8,
    image_textgen_pre: "",
    image_textgen_post: "",
    image_width: 1024,
    image_height: 1024,
    image_steps: 28,
    image_cfg: 6.5,
    image_prompt: "{{prompt}}",
    image_negativeprompt: "",
  };
}

// Chat-level image overrides: sparse fields layered over profile,
// universe, and image-target defaults.
export class ChatImagesPanel extends LitElement {
  static properties = {
    chatId: { type: Number },
    _draft: { state: true },
    _inherited: { state: true },
    _overrides: { state: true },
    _connections: { state: true },
    _patch: { state: true },
    _clear: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 8px 10px;
        display: grid;
        gap: 8px;
      }
      legend {
        font-size: 11px;
        color: var(--muted);
        text-transform: uppercase;
      }
      .grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      label.field {
        display: grid;
        gap: 3px;
        font-size: 12px;
      }
      .field-head {
        display: flex;
        gap: 6px;
        align-items: center;
        min-height: 18px;
      }
      .field-head .name {
        flex: 1;
      }
      .badge {
        font-size: 10px;
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
      }
      .badge.over {
        color: var(--accent);
        border-color: var(--accent);
      }
      .reset {
        padding: 0 5px;
        font-size: 10px;
        line-height: 17px;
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
      textarea {
        min-height: 52px;
      }
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: 12px;
      }
      .row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: 12px;
      }
      .ok {
        color: #6fbf73;
        font-size: 12px;
      }
    `,
  ];

  declare chatId: number;
  declare _draft: ImageSettings;
  declare _inherited: ImageSettings;
  declare _overrides: ImageSettingsPatch;
  declare _connections: Connection[];
  declare _patch: Partial<Record<ImageKey, unknown>>;
  declare _clear: Set<string>;
  declare _error: string;
  declare _busy: boolean;

  constructor() {
    super();
    this.chatId = 0;
    this._draft = fallbackSettings();
    this._inherited = fallbackSettings();
    this._overrides = {};
    this._connections = [];
    this._patch = {};
    this._clear = new Set();
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const [info, conns] = await Promise.all([
        api.chats.get(this.chatId),
        api.connections.list(),
      ]);
      this.applyInfo(info, conns.connections);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private applyInfo(info: ChatInfo, connections: Connection[]): void {
    this._draft = info.image ?? fallbackSettings();
    this._inherited = info.image_inherited ?? this._draft;
    this._overrides = info.image_overrides ?? {};
    this._connections = connections;
    this._patch = {};
    this._clear = new Set();
  }

  private imageConnections(): Connection[] {
    return this._connections.filter(
      (c) => c.type === "image" || (c.type === "multimodal" && c.config?.multimodal?.image === true),
    );
  }

  private textConnections(): Connection[] {
    return this._connections.filter(
      (c) => c.type === "image_textgen" || c.type === "chat" || c.type === "multimodal",
    );
  }

  private connectionName(id: number): string {
    if (!id) return "none";
    return this._connections.find((c) => c.id === id)?.name ?? `#${id}`;
  }

  private fieldValue(key: ImageKey): unknown {
    switch (key) {
      case "enabled":
      case "every_n":
      case "probability":
      case "source":
      case "regex":
        return this._draft.auto[key];
      default:
        return (this._draft as unknown as Record<string, unknown>)[key];
    }
  }

  private inheritedFieldValue(key: ImageKey): unknown {
    switch (key) {
      case "enabled":
      case "every_n":
      case "probability":
      case "source":
      case "regex":
        return this._inherited.auto[key];
      default:
        return (this._inherited as unknown as Record<string, unknown>)[key];
    }
  }

  private setDraftValue(draft: ImageSettings, key: ImageKey, value: unknown): void {
    switch (key) {
      case "enabled":
        draft.auto = { ...draft.auto, enabled: Boolean(value) };
        return;
      case "every_n":
        draft.auto = { ...draft.auto, every_n: Number(value) };
        return;
      case "probability":
        draft.auto = { ...draft.auto, probability: Number(value) };
        return;
      case "source":
        draft.auto = { ...draft.auto, source: String(value) };
        return;
      case "regex":
        draft.auto = { ...draft.auto, regex: String(value) };
        return;
      default:
        (draft as unknown as Record<string, unknown>)[key] = value;
    }
  }

  private setField(key: ImageKey, value: unknown): void {
    const draft = { ...this._draft, auto: { ...this._draft.auto } };
    this.setDraftValue(draft, key, value);
    this._draft = draft;
    this._patch = { ...this._patch, [key]: value };
    const clear = new Set(this._clear);
    clear.delete(key);
    this._clear = clear;
  }

  private reset(key: ImageKey): void {
    const draft = { ...this._draft, auto: { ...this._draft.auto } };
    this.setDraftValue(draft, key, this.inheritedFieldValue(key));
    this._draft = draft;
    const patch = { ...this._patch };
    delete patch[key];
    this._patch = patch;
    this._clear = new Set([...this._clear, key]);
  }

  private overridden(key: ImageKey): boolean {
    if (this._clear.has(key)) return false;
    if (Object.prototype.hasOwnProperty.call(this._patch, key)) return true;
    return Object.prototype.hasOwnProperty.call(this._overrides, key);
  }

  private inheritedText(key: ImageKey): string {
    const value = this.inheritedFieldValue(key);
    if (key === "image_connection" || key === "image_text_connection") {
      return this.connectionName(Number(value));
    }
    if (typeof value === "boolean") return value ? "on" : "off";
    return value === "" || value === undefined || value === null ? "empty" : String(value);
  }

  private field(label: string, key: ImageKey, control: unknown) {
    const over = this.overridden(key);
    return html`
      <label class="field">
        <span class="field-head">
          <span class="name">${label}</span>
          <span class="badge ${over ? "over" : ""}">${over ? "override" : "inherited"}</span>
          ${over ? html`<button type="button" class="reset" @click=${() => this.reset(key)}>reset</button>` : null}
        </span>
        ${control}
        <span class="hint">Default: ${this.inheritedText(key)}</span>
      </label>
    `;
  }

  private connectionField(label: string, key: "image_connection" | "image_text_connection", options: Connection[]) {
    const over = this.overridden(key);
    const value = over ? String(this.fieldValue(key) ?? 0) : "inherit";
    return this.field(
      label,
      key,
      html`<select
        .value=${value}
        @change=${(e: Event) => {
          const raw = (e.target as HTMLSelectElement).value;
          if (raw === "inherit") this.reset(key);
          else this.setField(key, Number(raw));
        }}
      >
        <option value="inherit">inherit — ${this.connectionName(Number(this.inheritedFieldValue(key)))}</option>
        <option value="0">none (disabled)</option>
        ${options.map(
          (c) => html`<option value=${String(c.id)}>${c.name} (${c.type})</option>`,
        )}
      </select>`,
    );
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._error = "";
    this._busy = true;
    try {
      const image: Record<string, unknown> = { ...this._patch };
      if (this._clear.size) image.clear = [...this._clear];
      if (!Object.keys(image).length) {
        this._busy = false;
        return;
      }
      const info = await api.chats.updateSettings(this.chatId, { image });
      store.setChatInfo(info);
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId: this.chatId });
      this.applyInfo(info, this._connections);
      toast("image settings saved", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async resetAll(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const info = await api.chats.updateSettings(this.chatId, {
        image: { clear: [...IMAGE_KEYS] },
      });
      store.setChatInfo(info);
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId: this.chatId });
      this.applyInfo(info, this._connections);
      toast("image overrides cleared", "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    const dirty = Object.keys(this._patch).length > 0 || this._clear.size > 0;
    return html`
      <div class="row">
        <span class="hint">Chat overrides are layered over profile, universe, and image-target defaults.</span>
        <span class="row" style="margin-left:auto">
          <button type="button" ?disabled=${this._busy} @click=${this.resetAll}>reset all to defaults</button>
          <button type="button" ?disabled=${this._busy || !dirty} @click=${this.save}>save image overrides</button>
        </span>
      </div>
      ${this._error ? html`<div class="error">${this._error}</div>` : null}

      <fieldset>
        <legend>Automatic generation</legend>
        ${this.field(
          "auto-generate after replies",
          "enabled",
          html`<span class="check">
            <input
              type="checkbox"
              .checked=${Boolean(this.fieldValue("enabled"))}
              @change=${(e: Event) => this.setField("enabled", (e.target as HTMLInputElement).checked)}
            />
            enabled
          </span>`,
        )}
        <div class="grid">
          ${this.field(
            "every N replies",
            "every_n",
            html`<input type="number" min="1" .value=${String(this.fieldValue("every_n"))} @change=${(e: Event) => this.setField("every_n", Number((e.target as HTMLInputElement).value) || 1)} />`,
          )}
          ${this.field(
            "probability",
            "probability",
            html`<input type="number" min="0" max="1" step="0.05" .value=${String(this.fieldValue("probability"))} @change=${(e: Event) => this.setField("probability", Number((e.target as HTMLInputElement).value))} />`,
          )}
          ${this.field(
            "source",
            "source",
            html`<select .value=${String(this.fieldValue("source"))} @change=${(e: Event) => this.setField("source", (e.target as HTMLSelectElement).value)}>
              <option value="universe">universe replies</option>
              <option value="any">any reply (reserved)</option>
            </select>`,
          )}
          ${this.field(
            "regex trigger",
            "regex",
            html`<input .value=${String(this.fieldValue("regex"))} @change=${(e: Event) => this.setField("regex", (e.target as HTMLInputElement).value)} />`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>Connections</legend>
        <div class="grid">
          ${this.connectionField("image connection", "image_connection", this.imageConnections())}
          ${this.connectionField("image text connection", "image_text_connection", this.textConnections())}
        </div>
      </fieldset>

      <fieldset>
        <legend>Prompt generation</legend>
        ${this.field(
          "image style",
          "image_style",
          html`<textarea .value=${String(this.fieldValue("image_style"))} @change=${(e: Event) => this.setField("image_style", (e.target as HTMLTextAreaElement).value)}></textarea>`,
        )}
        <div class="grid">
          ${this.field(
            "focus",
            "focus",
            html`<select .value=${String(this.fieldValue("focus"))} @change=${(e: Event) => this.setField("focus", (e.target as HTMLSelectElement).value)}>
              <option value="freefocus">freefocus</option>
              <option value="environment">environment</option>
              <option value="user">user</option>
              <option value="npc">npc</option>
              <option value="target">target</option>
            </select>`,
          )}
          ${this.field(
            "focus text",
            "focus_text",
            html`<input .value=${String(this.fieldValue("focus_text"))} @change=${(e: Event) => this.setField("focus_text", (e.target as HTMLInputElement).value)} />`,
          )}
          ${this.field(
            "history max tokens",
            "max_tokens",
            html`<input type="number" min="1" .value=${String(this.fieldValue("max_tokens"))} @change=${(e: Event) => this.setField("max_tokens", Number((e.target as HTMLInputElement).value) || 4000)} />`,
          )}
          ${this.field(
            "history max turns",
            "max_turns",
            html`<input type="number" min="1" .value=${String(this.fieldValue("max_turns"))} @change=${(e: Event) => this.setField("max_turns", Number((e.target as HTMLInputElement).value) || 8)} />`,
          )}
        </div>
        <div class="grid">
          ${this.field(
            "textgen pre",
            "image_textgen_pre",
            html`<textarea .value=${String(this.fieldValue("image_textgen_pre"))} @change=${(e: Event) => this.setField("image_textgen_pre", (e.target as HTMLTextAreaElement).value)}></textarea>`,
          )}
          ${this.field(
            "textgen post",
            "image_textgen_post",
            html`<textarea .value=${String(this.fieldValue("image_textgen_post"))} @change=${(e: Event) => this.setField("image_textgen_post", (e.target as HTMLTextAreaElement).value)}></textarea>`,
          )}
        </div>
      </fieldset>

      <fieldset>
        <legend>Image model variables</legend>
        <div class="grid">
          ${this.field(
            "width",
            "image_width",
            html`<input type="number" min="0" .value=${String(this.fieldValue("image_width"))} @change=${(e: Event) => this.setField("image_width", Number((e.target as HTMLInputElement).value) || 0)} />`,
          )}
          ${this.field(
            "height",
            "image_height",
            html`<input type="number" min="0" .value=${String(this.fieldValue("image_height"))} @change=${(e: Event) => this.setField("image_height", Number((e.target as HTMLInputElement).value) || 0)} />`,
          )}
          ${this.field(
            "steps",
            "image_steps",
            html`<input type="number" min="0" .value=${String(this.fieldValue("image_steps"))} @change=${(e: Event) => this.setField("image_steps", Number((e.target as HTMLInputElement).value) || 0)} />`,
          )}
          ${this.field(
            "CFG",
            "image_cfg",
            html`<input type="number" min="0" step="0.1" .value=${String(this.fieldValue("image_cfg"))} @change=${(e: Event) => this.setField("image_cfg", Number((e.target as HTMLInputElement).value) || 0)} />`,
          )}
        </div>
        ${this.field(
          "prompt template",
          "image_prompt",
          html`<textarea .value=${String(this.fieldValue("image_prompt"))} @change=${(e: Event) => this.setField("image_prompt", (e.target as HTMLTextAreaElement).value)}></textarea>`,
        )}
        ${this.field(
          "negative prompt",
          "image_negativeprompt",
          html`<textarea .value=${String(this.fieldValue("image_negativeprompt"))} @change=${(e: Event) => this.setField("image_negativeprompt", (e.target as HTMLTextAreaElement).value)}></textarea>`,
        )}
      </fieldset>
    `;
  }
}

customElements.define("chat-images-panel", ChatImagesPanel);
