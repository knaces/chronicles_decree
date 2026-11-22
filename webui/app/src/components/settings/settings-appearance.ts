import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import {
  UI_DEFAULTS,
  UI_PRESETS,
  applyUi,
  loadUi,
  resetUi,
  saveUi,
  subscribeUi,
  type UiColors,
  type UiConfig,
} from "../../state/ui";
import { toast } from "../../state/toast";
import "../ui/ui-help";

const COLOR_FIELDS: { key: keyof UiColors; label: string }[] = [
  { key: "bg", label: "Background" },
  { key: "panel", label: "Panel" },
  { key: "panelRaised", label: "Panel raised" },
  { key: "border", label: "Border" },
  { key: "borderStrong", label: "Border strong" },
  { key: "text", label: "Text" },
  { key: "muted", label: "Muted" },
  { key: "accent", label: "Accent" },
  { key: "danger", label: "Danger" },
  { key: "success", label: "Success" },
  { key: "dialogue", label: "Dialogue" },
];

// Appearance tab: typography, density, radii, palette, and advanced CSS.
// Changes preview immediately and persist (debounced) to user.config.ui.
export class SettingsAppearance extends LitElement {
  static properties = {
    _cfg: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: var(--space-3);
        max-width: 980px;
      }
      section {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 10px;
        display: grid;
        gap: var(--space-2);
      }
      h3 {
        margin: 0;
        font-size: var(--font-label);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      label {
        display: grid;
        gap: var(--space-1);
        font-size: var(--font-label);
      }
      label .value {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      input[type="range"] {
        width: 100%;
        accent-color: var(--accent);
      }
      .colors {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
        gap: var(--space-2);
      }
      .color {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: var(--font-label);
      }
      .color input[type="color"] {
        width: 34px;
        height: 24px;
        padding: 0;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: none;
      }
      .row {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        margin: 0;
        color: var(--muted);
        font-size: var(--font-hint);
      }
      textarea {
        min-height: 9em;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: var(--font-hint);
      }
    `,
  ];

  declare _cfg: UiConfig;
  private unsubscribe?: () => void;
  private saveTimer?: number;

  constructor() {
    super();
    this._cfg = UI_DEFAULTS;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeUi((cfg) => (this._cfg = cfg));
    void loadUi();
  }

  disconnectedCallback(): void {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private applyPatch(
    patch: Omit<Partial<UiConfig>, "colors"> & { colors?: Partial<UiColors> },
  ): void {
    this._cfg = {
      ...this._cfg,
      ...patch,
      colors: { ...this._cfg.colors, ...(patch.colors ?? {}) },
    };
    // Preview immediately; persist once the drag settles.
    applyUi(this._cfg);
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = undefined;
      void saveUi(this._cfg);
    }, 400);
  }

  private color(key: keyof UiColors, value: string): void {
    const colors: Partial<UiColors> = {};
    colors[key] = value;
    this.applyPatch({ colors });
  }

  private resetColors(): void {
    this.applyPatch({ colors: { ...UI_DEFAULTS.colors } });
  }

  /** Applies one shipped palette, keeping typography/density/CSS. */
  private preset(name: keyof typeof UI_PRESETS): void {
    this.applyPatch({ colors: { ...UI_PRESETS[name] } });
    toast(`${name} palette applied`, "success");
  }

  /** Line-height choices; keeps a hand-edited value visible. */
  private lineOptions(cfg: UiConfig): number[] {
    const options = [0, 1.2, 1.35, 1.5, 1.7, 2];
    if (!options.includes(cfg.lineHeight)) {
      options.push(cfg.lineHeight);
      options.sort((a, b) => a - b);
    }
    return options;
  }

  private async resetAll(): Promise<void> {
    await resetUi();
    toast("appearance reset", "success");
  }

  render() {
    const cfg = this._cfg;
    return html`
      <section>
        <h3>Typography</h3>
        <label>
          <span>Font size <ui-help label="font size" text="Base body text size applied through the theme variables."></ui-help> <span class="value">${cfg.fontBody}px</span></span>
          <input
            type="range"
            min="11"
            max="22"
            step="1"
            .value=${String(cfg.fontBody)}
            @input=${(e: Event) =>
              this.applyPatch({ fontBody: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        <label>
          <span>
            Line height <ui-help label="line height" text="Body line height; default uses the built-in theme value."></ui-help>
            <span class="value">${cfg.lineHeight > 0 ? cfg.lineHeight.toFixed(2) : "default"}</span>
          </span>
          <select
            .value=${String(cfg.lineHeight)}
            @change=${(e: Event) =>
              this.applyPatch({ lineHeight: Number((e.target as HTMLSelectElement).value) })}
          >
            ${this.lineOptions(cfg).map(
              (value) => html`
                <option value=${String(value)}>
                  ${value === 0 ? "default" : value.toFixed(2)}
                </option>
              `,
            )}
          </select>
        </label>
      </section>

      <section>
        <h3>Layout</h3>
        <label>
          <span>Density <ui-help label="density" text="Spacing scale multiplier for controls and section gaps."></ui-help> <span class="value">${cfg.spacing.toFixed(2)}×</span></span>
          <input
            type="range"
            min="0.75"
            max="1.35"
            step="0.05"
            .value=${String(cfg.spacing)}
            @input=${(e: Event) =>
              this.applyPatch({ spacing: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        <label>
          <span>Corner radius <ui-help label="corner radius" text="Corner radius applied to panels, inputs, and cards."></ui-help> <span class="value">${cfg.radius}px</span></span>
          <input
            type="range"
            min="0"
            max="16"
            step="1"
            .value=${String(cfg.radius)}
            @input=${(e: Event) =>
              this.applyPatch({ radius: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
      </section>

      <section>
        <h3>Palette</h3>
        <div class="row">
          <button @click=${() => this.preset("dark")}>dark (default)</button>
          <button @click=${() => this.preset("light")}>light</button>
          <button @click=${() => this.preset("contrast")}>high contrast</button>
        </div>
        <div class="colors">
          ${COLOR_FIELDS.map(
            (field) => html`
              <label class="color">
                <input
                  type="color"
                  .value=${cfg.colors[field.key]}
                  @input=${(e: Event) =>
                    this.color(field.key, (e.target as HTMLInputElement).value)}
                />
                <span>${field.label}</span>
              </label>
            `,
          )}
        </div>
        <div class="row">
          <button @click=${this.resetColors}>reset colors</button>
        </div>
      </section>

      <section>
        <h3>Advanced</h3>
        <label>
          <span>Custom CSS <ui-help label="custom CSS" text="Document-level CSS. Theme shadow-DOM internals through the --ui-* variables rather than reaching inside components."></ui-help></span>
          <textarea
            spellcheck="false"
            .value=${cfg.customCss}
            placeholder=":root { --ui-accent: #ff9f43; }&#10;chat-history { border-radius: 12px; }"
            @input=${(e: Event) =>
              this.applyPatch({ customCss: (e.target as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        <p class="hint">
          Applies to this window's document. Shadow-DOM internals are themed through the
          <code>--ui-*</code> variables (see the UI kit), so set those or style host elements
          instead of reaching inside components.
        </p>
        <div class="row">
          <button class="danger" @click=${() => void this.resetAll()}>reset all appearance</button>
        </div>
      </section>
    `;
  }
}

customElements.define("settings-appearance", SettingsAppearance);
