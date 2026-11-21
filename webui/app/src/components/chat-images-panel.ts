import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { publishChange, subscribeChange } from "../state/changes";
import { toast } from "../state/toast";
import { SparseOverrides } from "../state/overrides";
import { subscribeProfile } from "../state/profile";
import type { FieldAccess } from "../state/overrides";
import { connections, connectionsFor } from "../state/connections";
import type {
  ChatInfo,
  Connection,
  ImageAutoSettings,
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

// The auto block is exposed as flat keys on the chat patch.
const AUTO_KEYS = ["enabled", "every_n", "probability", "source", "regex"] as const;
type AutoKey = (typeof AUTO_KEYS)[number];

function isAutoKey(key: ImageKey): key is AutoKey {
  return (AUTO_KEYS as readonly string[]).includes(key);
}

const imageAccess: FieldAccess<ImageSettings, ImageKey> = {
  get: (config, key) => (isAutoKey(key) ? config.auto[key] : config[key]),
  set: (config, key, value) => {
    if (isAutoKey(key)) {
      return { ...config, auto: { ...config.auto, [key]: value } as ImageAutoSettings };
    }
    return { ...config, [key]: value } as ImageSettings;
  },
};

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
    _o: { state: true },
    _connections: { state: true },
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
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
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
  declare _o: SparseOverrides<ImageSettings, ImageSettingsPatch, ImageKey>;
  declare _connections: Connection[];
  declare _error: string;
  declare _busy: boolean;
  private _unsubscribeProfile: (() => void) | null = null;
  private _detachChanges?: () => void;
  private _refreshTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.chatId = 0;
    this._o = SparseOverrides.from(
      imageAccess,
      IMAGE_KEYS,
      fallbackSettings(),
      fallbackSettings(),
      {},
    );
    this._connections = [];
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // Profile-level image settings (the inherited layer) can change in
    // Settings → Images or another window; re-resolve instead of showing a
    // stale "inherit — none" until a page reload.
    this._unsubscribeProfile = subscribeProfile(() => this.scheduleRefresh());
    this._detachChanges = subscribeChange(
      "chat-settings",
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        this.scheduleRefresh();
      },
      { remoteOnly: true },
    );
    window.addEventListener("focus", this.onWindowFocus);
  }

  disconnectedCallback(): void {
    this._unsubscribeProfile?.();
    this._unsubscribeProfile = null;
    this._detachChanges?.();
    this._detachChanges = undefined;
    window.removeEventListener("focus", this.onWindowFocus);
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = null;
    super.disconnectedCallback();
  }

  private onWindowFocus = (): void => this.scheduleRefresh();

  private scheduleRefresh(): void {
    // Never clobber an unsaved override draft.
    if (this._o.dirty || this._busy) return;
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      void this.load();
    }, 150);
  }

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const [info, conns] = await Promise.all([
        api.chats.get(this.chatId),
        connections.load(),
      ]);
      if (this._o.dirty) return; // a save started while we were loading
      this.applyInfo(info, conns);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
    }
  }

  private applyInfo(info: ChatInfo, connections: Connection[]): void {
    this._o = SparseOverrides.from(
      imageAccess,
      IMAGE_KEYS,
      info.image ?? fallbackSettings(),
      info.image_inherited ?? info.image ?? fallbackSettings(),
      info.image_overrides,
    );
    this._connections = connections;
  }

  private imageConnections(): Connection[] {
    return connectionsFor(this._connections, "image");
  }

  private textConnections(): Connection[] {
    return connectionsFor(this._connections, "image_text");
  }

  private connectionName(id: number): string {
    if (!id) return "none";
    return this._connections.find((c) => c.id === id)?.name ?? `#${id}`;
  }

  private fieldValue(key: ImageKey): unknown {
    return this._o.get(key);
  }

  private inheritedFieldValue(key: ImageKey): unknown {
    return this._o.inheritedValue(key);
  }

  private setField(key: ImageKey, value: unknown): void {
    this._o = this._o.withValue(key, value);
  }

  private reset(key: ImageKey): void {
    this._o = this._o.withReset(key);
  }

  private overridden(key: ImageKey): boolean {
    return this._o.isOverridden(key);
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
        <option value="inherit" ?selected=${value === "inherit"}>inherit — ${this.connectionName(Number(this.inheritedFieldValue(key)))}</option>
        <option value="0" ?selected=${value === "0"}>none (disabled)</option>
        ${options.map(
          (c) =>
            html`<option value=${String(c.id)} ?selected=${value === String(c.id)}>${c.name} (${c.type})</option>`,
        )}
      </select>`,
    );
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._error = "";
    this._busy = true;
    try {
      const image = this._o.payload();
      if (!image) {
        this._busy = false;
        return;
      }
      const info = await api.chats.updateSettings(this.chatId, { image });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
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
        image: this._o.resetAllPayload(),
      });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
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
    const dirty = this._o.dirty;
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
              <option value="universe" ?selected=${String(this.fieldValue("source")) === "universe"}>universe replies</option>
              <option value="any" ?selected=${String(this.fieldValue("source")) === "any"}>any reply (reserved)</option>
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
              ${["freefocus", "environment", "user", "npc", "target"].map(
                (focus) =>
                  html`<option value=${focus} ?selected=${String(this.fieldValue("focus")) === focus}>${focus}</option>`,
              )}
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
