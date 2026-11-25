import { LitElement, css, html, nothing } from "lit";
import { sharedStyles } from "./styles";
import "./ui-help";

/**
 * One labelled field wrapper. The default variant is a label above the
 * control; the `boxed` variant (the requested “IftaLabel” shape) draws one
 * border around the label and control, as a form-field box.
 *
 * The host is a `<label>` so clicking the caption focuses the slotted native
 * control. Composite controls keep their own internal labelling.
 */
export class UiField extends LitElement {
  static properties = {
    label: { type: String },
    help: { type: String },
    hint: { type: String },
    error: { type: String },
    required: { type: Boolean, reflect: true },
    variant: { type: String, reflect: true },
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
    label.field {
      display: grid;
      gap: 2px;
      min-width: 0;
    }
    label.field.boxed {
      gap: 3px;
      padding: 5px 8px 7px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg);
    }
    label.field.boxed:focus-within {
      border-color: var(--accent);
      box-shadow: var(--ring);
    }
    .label {
      display: flex;
      align-items: center;
      gap: var(--space-1);
      min-width: 0;
      color: var(--muted);
      font-size: var(--font-label);
    }
    .label .required {
      color: var(--danger);
    }
    .control {
      display: grid;
      min-width: 0;
    }
    label.field.boxed ::slotted(input),
    label.field.boxed ::slotted(textarea),
    label.field.boxed ::slotted(select) {
      width: 100%;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      box-shadow: none;
    }
    .hint {
      font-size: var(--font-hint);
      color: var(--muted);
      line-height: 1.35;
    }
    .error {
      font-size: var(--font-label);
      color: var(--danger);
    }
    :host([variant="boxed"]) .label {
      color: var(--text);
    }
  `,
  ];

  declare label: string;
  declare help: string;
  declare hint: string;
  declare error: string;
  declare required: boolean;
  declare variant: string;

  constructor() {
    super();
    this.label = "";
    this.help = "";
    this.hint = "";
    this.error = "";
    this.required = false;
    this.variant = "plain";
  }

  private boxed(): boolean {
    return this.variant === "boxed";
  }

  render() {
    return html`
      <label class="field ${this.boxed() ? "boxed" : ""}">
        ${this.label || this.help
          ? html`<span class="label">
              ${this.label}${this.required
                ? html`<span class="required" aria-hidden="true">*</span>`
                : null}
              ${this.help
                ? html`<ui-help .label=${this.label || "field"} .text=${this.help}></ui-help>`
                : null}
            </span>`
          : nothing}
        <span class="control"><slot></slot></span>
        ${this.hint ? html`<span class="hint">${this.hint}</span>` : null}
        ${this.error ? html`<span class="error" role="alert">${this.error}</span>` : null}
      </label>
    `;
  }
}

customElements.define("ui-field", UiField);
