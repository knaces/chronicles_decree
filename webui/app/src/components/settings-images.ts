import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { saveUserConfig } from "../state/config";
import type { Connection } from "../api/types";

// Images tab: application defaults for automatic and manual images.
export class SettingsImages extends LitElement {
  static properties = {
    _connections: { state: true },
    _f: { state: true },
    _status: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 820px;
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
      label {
        display: grid;
        gap: 2px;
        font-size: 12px;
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
        min-height: 60px;
      }
      .grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
      }
    `,
  ];

  declare _connections: Connection[];
  declare _f: Record<string, unknown>;
  declare _status: string;

  constructor() {
    super();
    this._connections = [];
    this._f = {};
    this._status = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [user, conns] = await Promise.all([api.user.get(), api.connections.list()]);
      this._connections = conns.connections;
      const raw = ((user.config as Record<string, unknown> | undefined)?.["image"] ?? {}) as Record<string, unknown>;
      const auto = (raw["auto"] ?? {}) as Record<string, unknown>;
      this._f = {
        ...raw,
        enabled: auto["enabled"] === true,
        every_n: auto["every_n"] ?? 1,
        probability: auto["probability"] ?? 1,
        source: auto["source"] ?? "universe",
        regex: auto["regex"] ?? "",
      };
    } catch (err) {
      this._status = err instanceof Error ? err.message : String(err);
    }
  }

  private field(key: string, fallback: unknown = ""): string {
    const value = this._f[key];
    return value === undefined || value === null ? String(fallback) : String(value);
  }

  private set(key: string, value: unknown): void {
    this._f = { ...this._f, [key]: value };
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

  private async save(): Promise<void> {
    try {
      const user = await api.user.get();
      const existing = ((user.config as Record<string, unknown> | undefined)?.["image"] ?? {}) as Record<string, unknown>;
      await saveUserConfig({
        image: {
          ...existing,
          auto: {
            ...((existing["auto"] as Record<string, unknown> | undefined) ?? {}),
            enabled: this._f["enabled"] === true,
            every_n: Number(this._f["every_n"]) || 1,
            probability: Math.max(0, Math.min(1, Number(this._f["probability"]) || 0)),
            source: this._f["source"] || "universe",
            regex: this._f["regex"] || "",
          },
          image_connection: Number(this._f["image_connection"]) || 0,
          image_text_connection: Number(this._f["image_text_connection"]) || 0,
          image_style: this._f["image_style"] || "",
          focus: this._f["focus"] || "freefocus",
          max_tokens: Number(this._f["max_tokens"]) || 4000,
          max_turns: Number(this._f["max_turns"]) || 8,
          image_textgen_pre: this._f["image_textgen_pre"] || "",
          image_textgen_post: this._f["image_textgen_post"] || "",
          image_width: Number(this._f["image_width"]) || 0,
          image_height: Number(this._f["image_height"]) || 0,
          image_steps: Number(this._f["image_steps"]) || 0,
          image_cfg: Number(this._f["image_cfg"]) || 0,
          image_prompt: this._f["image_prompt"] || "",
          image_negativeprompt: this._f["image_negativeprompt"] || "",
        },
      });
      this._status = "saved";
    } catch (err) {
      this._status = err instanceof Error ? err.message : String(err);
    }
  }

  render() {
    return html`
      <fieldset>
        <legend>Automatic generation</legend>
        <label class="check">
          <input type="checkbox" .checked=${this._f["enabled"] === true} @change=${(e: Event) => this.set("enabled", (e.target as HTMLInputElement).checked)} />
          enabled (off by default)
        </label>
        <div class="grid">
          <label>Every N replies (1 = always)
            <input type="number" min="1" .value=${this.field("every_n", 1)} @change=${(e: Event) => this.set("every_n", Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
          <label>Probability (0..1)
            <input type="number" min="0" max="1" step="0.05" .value=${this.field("probability", 1)} @change=${(e: Event) => this.set("probability", Number((e.target as HTMLInputElement).value))} />
          </label>
          <label>Source
            <select .value=${this.field("source", "universe")} @change=${(e: Event) => this.set("source", (e.target as HTMLSelectElement).value)}>
              <option value="universe">universe replies</option>
              <option value="any">any reply (reserved)</option>
            </select>
          </label>
          <label>Regex trigger (optional)
            <input .value=${this.field("regex")} @change=${(e: Event) => this.set("regex", (e.target as HTMLInputElement).value)} />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Connections</legend>
        <div class="grid">
          <label>Image connection (empty disables)
            <select .value=${this.field("image_connection", "0")} @change=${(e: Event) => this.set("image_connection", Number((e.target as HTMLSelectElement).value) || 0)}>
              <option value="0">none</option>
              ${this.imageConnections().map((c) => html`<option value=${String(c.id)}>${c.name} (${c.type})</option>`)}
            </select>
          </label>
          <label>Image text connection (0 = chat/universe)
            <select .value=${this.field("image_text_connection", "0")} @change=${(e: Event) => this.set("image_text_connection", Number((e.target as HTMLSelectElement).value) || 0)}>
              <option value="0">chat/universe connection</option>
              ${this.textConnections().map((c) => html`<option value=${String(c.id)}>${c.name} (${c.type})</option>`)}
            </select>
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Prompt generation</legend>
        <label>Image style
          <textarea .value=${this.field("image_style")} @change=${(e: Event) => this.set("image_style", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
        <label>Text-generation pre
          <textarea .value=${this.field("image_textgen_pre")} @change=${(e: Event) => this.set("image_textgen_pre", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
        <label>Text-generation post
          <textarea .value=${this.field("image_textgen_post")} @change=${(e: Event) => this.set("image_textgen_post", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
        <div class="grid">
          <label>History max tokens
            <input type="number" min="1" .value=${this.field("max_tokens", 4000)} @change=${(e: Event) => this.set("max_tokens", Number((e.target as HTMLInputElement).value) || 4000)} />
          </label>
          <label>History max turns
            <input type="number" min="1" .value=${this.field("max_turns", 8)} @change=${(e: Event) => this.set("max_turns", Number((e.target as HTMLInputElement).value) || 8)} />
          </label>
          <label>Focus
            <select .value=${this.field("focus", "freefocus")} @change=${(e: Event) => this.set("focus", (e.target as HTMLSelectElement).value)}>
              <option value="freefocus">freefocus</option>
              <option value="environment">environment</option>
              <option value="user">user</option>
              <option value="npc">npc</option>
              <option value="target">target</option>
            </select>
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Image model variables</legend>
        <div class="grid">
          <label>Width <input type="number" min="0" .value=${this.field("image_width", 1024)} @change=${(e: Event) => this.set("image_width", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>Height <input type="number" min="0" .value=${this.field("image_height", 1024)} @change=${(e: Event) => this.set("image_height", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>Steps <input type="number" min="0" .value=${this.field("image_steps", 28)} @change=${(e: Event) => this.set("image_steps", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>CFG <input type="number" min="0" step="0.1" .value=${this.field("image_cfg", 6.5)} @change=${(e: Event) => this.set("image_cfg", Number((e.target as HTMLInputElement).value) || 0)} /></label>
        </div>
        <label>Prompt template
          <textarea .value=${this.field("image_prompt")} @change=${(e: Event) => this.set("image_prompt", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
        <label>Negative prompt
          <textarea .value=${this.field("image_negativeprompt")} @change=${(e: Event) => this.set("image_negativeprompt", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
      </fieldset>

      ${this._status ? html`<div class="hint">${this._status}</div>` : null}
      <div><button @click=${this.save}>save image defaults</button></div>
    `;
  }
}

customElements.define("settings-images", SettingsImages);
