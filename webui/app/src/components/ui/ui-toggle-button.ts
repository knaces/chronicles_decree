import { LitElement, css, html, nothing } from "lit";
import { sharedStyles } from "./styles";

/**
 * Pressed-button toggle. This is the “toggle text button” shape; keep
 * `ui-toggle` for the slide switch and `ui-segmented` for exclusive choices.
 * Emits `change` with the next boolean.
 */
export class UiToggleButton extends LitElement {
  static properties = {
    checked: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
    label: { type: String },
    onLabel: { type: String, attribute: "on-label" },
    offLabel: { type: String, attribute: "off-label" },
    title: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
    :host {
      display: inline-flex;
      align-items: center;
      font-size: var(--font-label);
    }
    button {
      min-width: 34px;
      padding: 1px 6px;
      font-size: var(--font-hint);
      color: var(--muted);
    }
    :host([checked]) button {
      border-color: var(--accent);
      color: var(--accent);
      background: var(--accent-soft);
    }
    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
  `,
  ];

  declare checked: boolean;
  declare disabled: boolean;
  declare label: string;
  declare onLabel: string;
  declare offLabel: string;
  declare title: string;

  constructor() {
    super();
    this.checked = false;
    this.disabled = false;
    this.label = "";
    this.onLabel = "on";
    this.offLabel = "off";
    this.title = "";
  }

  private toggle = (): void => {
    if (this.disabled) return;
    const next = !this.checked;
    this.checked = next;
    this.dispatchEvent(
      new CustomEvent<boolean>("change", {
        detail: next,
        bubbles: true,
        composed: true,
      }),
    );
  };

  render() {
    return html`
      <button
        type="button"
        class=${this.checked ? "on" : ""}
        aria-pressed=${this.checked ? "true" : "false"}
        aria-label=${this.label || nothing}
        title=${this.title || this.label || nothing}
        ?disabled=${this.disabled}
        @click=${this.toggle}
      >${this.checked ? this.onLabel : this.offLabel}</button>
    `;
  }
}

customElements.define("ui-toggle-button", UiToggleButton);
