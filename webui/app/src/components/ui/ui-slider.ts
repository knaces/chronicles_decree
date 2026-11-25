import { LitElement, css, html, nothing } from "lit";
import { sharedStyles } from "./styles";

/**
 * One range control. Emits `input` while dragging and `change` on release;
 * both carry the numeric value. The host owns the value (controlled).
 */
export class UiSlider extends LitElement {
  static properties = {
    value: { type: Number },
    min: { type: Number },
    max: { type: Number },
    step: { type: Number },
    label: { type: String },
    ariaLabel: { type: String, attribute: "aria-label" },
    showValue: { type: Boolean, attribute: "show-value" },
    valueText: { type: String, attribute: "value-text" },
    disabled: { type: Boolean, reflect: true },
  };

  static styles = [
    sharedStyles,
    css`
    :host {
      display: grid;
      gap: 2px;
      min-width: 0;
      font-size: var(--font-label);
    }
    .head {
      display: flex;
      align-items: baseline;
      gap: var(--space-1);
    }
    .head .label {
      color: var(--muted);
      min-width: 0;
    }
    .head .value {
      margin-left: auto;
      color: var(--text);
      font-size: var(--font-hint);
      font-variant-numeric: tabular-nums;
    }
    input {
      width: 100%;
      margin: 0;
      accent-color: var(--accent);
      cursor: pointer;
    }
    :host([disabled]) input {
      cursor: default;
      opacity: var(--disabled);
    }
  `,
  ];

  declare value: number;
  declare min: number;
  declare max: number;
  declare step: number;
  declare label: string;
  declare ariaLabel: string;
  declare showValue: boolean;
  declare valueText: string;
  declare disabled: boolean;

  constructor() {
    super();
    this.value = 0;
    this.min = 0;
    this.max = 100;
    this.step = 1;
    this.label = "";
    this.ariaLabel = "";
    this.showValue = false;
    this.valueText = "";
    this.disabled = false;
  }

  private emit(kind: "input" | "change", event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.value = value;
    this.dispatchEvent(
      new CustomEvent<number>(kind, {
        detail: value,
        bubbles: true,
        composed: true,
      }),
    );
  }

  render() {
    const text = this.valueText || String(this.value);
    return html`
      ${this.label || this.showValue
        ? html`<span class="head">
            ${this.label ? html`<span class="label">${this.label}</span>` : nothing}
            ${this.showValue ? html`<span class="value">${text}</span>` : nothing}
          </span>`
        : nothing}
      <input
        type="range"
        .value=${String(this.value)}
        min=${this.min}
        max=${this.max}
        step=${this.step}
        aria-label=${this.ariaLabel || this.label || nothing}
        ?disabled=${this.disabled}
        @input=${(event: Event) => this.emit("input", event)}
        @change=${(event: Event) => this.emit("change", event)}
      />
    `;
  }
}

customElements.define("ui-slider", UiSlider);
