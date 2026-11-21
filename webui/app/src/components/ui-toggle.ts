import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";

/** One accessible on/off switch (role="switch", focus + keyboard). */
export class UiToggle extends LitElement {
  static properties = {
    checked: { type: Boolean, reflect: true },
    disabled: { type: Boolean, reflect: true },
    label: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--font-label);
      }
      button {
        position: relative;
        width: 34px;
        height: 18px;
        flex: 0 0 auto;
        padding: 0;
        border-radius: var(--radius-pill);
        border: 1px solid var(--border);
        background: var(--bg);
        cursor: pointer;
        transition: background 120ms ease, border-color 120ms ease;
      }
      button::after {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        background: var(--muted);
        transition: transform 120ms ease, background 120ms ease;
      }
      :host([checked]) button {
        background: color-mix(in srgb, var(--accent) 30%, var(--bg));
        border-color: var(--accent);
      }
      :host([checked]) button::after {
        transform: translateX(16px);
        background: var(--accent);
      }
      button:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      @media (prefers-reduced-motion: reduce) {
        button,
        button::after {
          transition: none;
        }
      }
    `,
  ];

  declare checked: boolean;
  declare disabled: boolean;
  declare label: string;

  constructor() {
    super();
    this.checked = false;
    this.disabled = false;
    this.label = "";
  }

  private toggle = (): void => {
    if (this.disabled) return;
    const next = !this.checked;
    this.checked = next;
    this.dispatchEvent(new CustomEvent<boolean>("change", { detail: next, bubbles: true, composed: true }));
  };

  render() {
    return html`
      <button
        type="button"
        role="switch"
        aria-checked=${this.checked ? "true" : "false"}
        aria-label=${this.label || "toggle"}
        title=${this.label || ""}
        ?disabled=${this.disabled}
        @click=${this.toggle}
      ></button>
      ${this.label ? html`<span>${this.label}</span>` : null}
    `;
  }
}

customElements.define("ui-toggle", UiToggle);
