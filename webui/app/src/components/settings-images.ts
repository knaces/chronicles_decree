import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { configObject, loadProfile, saveUserConfig } from "../state/profile";
import { connections, connectionsFor } from "../state/connections";
import { defaultsSource, loadDefaults } from "../state/defaults";
import type { Connection, ImageDefaults } from "../api/types";
import "./ui-help";

// Images tab: application defaults for automatic and manual images.
export class SettingsImages extends LitElement {
  static properties = {
    _connections: { state: true },
    _f: { state: true },
    _status: { state: true },
    _defaults: { state: true },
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
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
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
  declare _defaults: ImageDefaults;
  declare _imageSource: string;

  constructor() {
    super();
    this._connections = [];
    this._f = {};
    this._status = "";
    this._defaults = {};
    this._imageSource = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [profile, conns, defaults] = await Promise.all([
        loadProfile(),
        connections.load(),
        loadDefaults().catch(() => null),
      ]);
      this._connections = conns;
      this._defaults = defaults?.user.image ?? {};
      this._imageSource = defaultsSource(defaults, "user.image");
      const raw = configObject(profile, "image");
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
    return connectionsFor(this._connections, "image");
  }

  private textConnections(): Connection[] {
    return connectionsFor(this._connections, "image_text");
  }

  private async save(): Promise<void> {
    try {
      const existing = configObject(await loadProfile(), "image");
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
          <label>Every N replies (1 = always) <ui-help label="every N replies" text="Auto-image cadence: generate once every N scene replies (1 = every reply)."></ui-help>
            <input type="number" min="1" .value=${this.field("every_n", 1)} @change=${(e: Event) => this.set("every_n", Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
          <label>Probability (0..1) <ui-help label="auto image probability" text="Independent chance an auto image fires when the cadence is due."></ui-help>
            <input type="number" min="0" max="1" step="0.05" .value=${this.field("probability", 1)} @change=${(e: Event) => this.set("probability", Number((e.target as HTMLInputElement).value))} />
          </label>
          <label>Source <ui-help label="auto image source" text="Which replies may trigger an auto image. Any reply is reserved for future use."></ui-help>
            <select .value=${this.field("source", "universe")} @change=${(e: Event) => this.set("source", (e.target as HTMLSelectElement).value)}>
              <option value="universe">universe replies</option>
              <option value="any">any reply (reserved)</option>
            </select>
          </label>
          <label>Regex trigger (optional) <ui-help label="regex trigger" text="Optional regular expression tested against the reply text before an image is queued."></ui-help>
            <input .value=${this.field("regex")} @change=${(e: Event) => this.set("regex", (e.target as HTMLInputElement).value)} />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Connections</legend>
        <div class="grid">
          <label>Image connection (empty disables) <ui-help label="image connection" text="Image-capable connection used for generation. Empty disables automatic images."></ui-help>
            <select .value=${this.field("image_connection", "0")} @change=${(e: Event) => this.set("image_connection", Number((e.target as HTMLSelectElement).value) || 0)}>
              <option value="0" ?selected=${String(this.field("image_connection", "0")) === "0"}>none</option>
              ${this.imageConnections().map((c) => html`<option value=${String(c.id)} ?selected=${String(this.field("image_connection", "0")) === String(c.id)}>${c.name} (${c.type})</option>`)}
            </select>
          </label>
          <label>Image text connection (0 = chat/universe) <ui-help label="image text connection" text="Connection that writes the image description. 0 uses the chat or universe connection."></ui-help>
            <select .value=${this.field("image_text_connection", "0")} @change=${(e: Event) => this.set("image_text_connection", Number((e.target as HTMLSelectElement).value) || 0)}>
              <option value="0" ?selected=${String(this.field("image_text_connection", "0")) === "0"}>chat/universe connection</option>
              ${this.textConnections().map((c) => html`<option value=${String(c.id)} ?selected=${String(this.field("image_text_connection", "0")) === String(c.id)}>${c.name} (${c.type})</option>`)}
            </select>
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Prompt generation</legend>
        <label>Image style <ui-help label="image style" text="Style bias appended to generated image prompts. The active scenario can override it."></ui-help>
          <textarea .value=${this.field("image_style")} @change=${(e: Event) => this.set("image_style", (e.target as HTMLTextAreaElement).value)}></textarea>
        </label>
        <label>Text-generation pre
          <textarea
            .value=${this.field("image_textgen_pre")}
            placeholder=${this._defaults.textgen_pre ?? ""}
            @change=${(e: Event) => this.set("image_textgen_pre", (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          <span class="hint">
            System instructions for the text model that <strong>writes the image description</strong> from the
            scene. Blank follows the shipped default in
            <code>${this._imageSource || "defaults/defines/instructions.json"}</code> (placeholder).
          </span>
        </label>
        <label>Text-generation post
          <textarea
            .value=${this.field("image_textgen_post")}
            placeholder=${this._defaults.textgen_post ?? ""}
            @change=${(e: Event) => this.set("image_textgen_post", (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          <span class="hint">
            Extra guidance appended to that description request, before the focus line. Blank follows the
            shipped default (placeholder).
          </span>
        </label>
        <div class="grid">
          <label>History max tokens <ui-help label="history max tokens" text="The description stage includes scene history until both this token minimum and the turn minimum are met."></ui-help>
            <input type="number" min="1" .value=${this.field("max_tokens", 4000)} @change=${(e: Event) => this.set("max_tokens", Number((e.target as HTMLInputElement).value) || 4000)} />
          </label>
          <label>History max turns <ui-help label="history max turns" text="Minimum number of recent turns the description stage reads."></ui-help>
            <input type="number" min="1" .value=${this.field("max_turns", 8)} @change=${(e: Event) => this.set("max_turns", Number((e.target as HTMLInputElement).value) || 8)} />
          </label>
          <label>Focus <ui-help label="image focus" text="Subject the written description should focus on (freeform, environment, user, NPC, or target)."></ui-help>
            <select .value=${this.field("focus", "freefocus")} @change=${(e: Event) => this.set("focus", (e.target as HTMLSelectElement).value)}>
              ${["freefocus", "environment", "user", "npc", "target"].map(
                (focus) =>
                  html`<option value=${focus} ?selected=${this.field("focus", "freefocus") === focus}>${focus}</option>`,
              )}
            </select>
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Image model variables</legend>
        <div class="grid">
          <label>Width <ui-help label="width" text="Generated image width in pixels (0 uses the provider default)."></ui-help> <input type="number" min="0" .value=${this.field("image_width", 1024)} @change=${(e: Event) => this.set("image_width", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>Height <ui-help label="height" text="Generated image height in pixels (0 uses the provider default)."></ui-help> <input type="number" min="0" .value=${this.field("image_height", 1024)} @change=${(e: Event) => this.set("image_height", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>Steps <ui-help label="steps" text="Diffusion steps: higher is slower and more detailed."></ui-help> <input type="number" min="0" .value=${this.field("image_steps", 28)} @change=${(e: Event) => this.set("image_steps", Number((e.target as HTMLInputElement).value) || 0)} /></label>
          <label>CFG <ui-help label="CFG" text="Classifier-free guidance scale: higher follows the prompt more strictly."></ui-help> <input type="number" min="0" step="0.1" .value=${this.field("image_cfg", 6.5)} @change=${(e: Event) => this.set("image_cfg", Number((e.target as HTMLInputElement).value) || 0)} /></label>
        </div>
        <label>Prompt template
          <textarea
            .value=${this.field("image_prompt")}
            placeholder=${this._defaults.prompt || "{{prompt}}"}
            @change=${(e: Event) => this.set("image_prompt", (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          <span class="hint">
            <code>{{prompt}}</code> is the generated description. Blank follows the shipped template
            (placeholder); a template without the macro is used as a prefix so the description is never
            dropped.
          </span>
        </label>
        <label>Negative prompt
          <textarea
            .value=${this.field("image_negativeprompt")}
            placeholder=${this._defaults.negative ?? ""}
            @change=${(e: Event) => this.set("image_negativeprompt", (e.target as HTMLTextAreaElement).value)}
          ></textarea>
          <span class="hint">Optional exclusions. <code>{{prompt}}</code> also resolves here when present.</span>
        </label>
      </fieldset>

      ${this._status ? html`<div class="hint">${this._status}</div>` : null}
      <div><button @click=${this.save}>save image defaults</button></div>
    `;
  }
}

customElements.define("settings-images", SettingsImages);
