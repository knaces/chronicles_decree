import { LitElement, css, html, nothing } from "lit";
import { sharedStyles, uiStyles } from "./styles";

export type StepStatus = "pending" | "active" | "done" | "error";

export interface Step {
  id: string;
  label: string;
  description?: string;
  /** Display status; the active step is always shown active. */
  status?: StepStatus;
  disabled?: boolean;
}

/**
 * Ordered progress for multi-page creation. This is not a tab strip: steps
 * carry completion/error state, can be revisited, and the host owns the page
 * body. The active step is controlled via `active`.
 *
 * Events: `step-select` (detail = step id).
 */
export class UiStepper extends LitElement {
  static properties = {
    steps: { attribute: false },
    active: { type: String },
    label: { type: String },
    orientation: { type: String },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        gap: var(--space-1);
        align-items: stretch;
      }
      :host([orientation="vertical"]) ol,
      .vertical ol {
        flex-direction: column;
      }
      li {
        display: flex;
        align-items: center;
        min-width: 0;
        flex: 1;
      }
      .vertical li {
        align-items: stretch;
        flex: 0 0 auto;
      }
      li:not(:last-child)::after {
        content: "";
        flex: 1;
        height: 1px;
        min-width: 12px;
        margin: 0 var(--space-1);
        background: var(--border);
      }
      .vertical li:not(:last-child)::after {
        display: none;
      }
      .step {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        min-width: 0;
        padding: 5px 7px;
        border: 1px solid transparent;
        border-radius: var(--radius);
        background: transparent;
        color: var(--text);
        text-align: left;
      }
      .step:hover:not(:disabled) {
        border-color: var(--border);
        background: var(--panel-raised);
      }
      .step[aria-current="step"] {
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .step:disabled {
        opacity: var(--disabled);
        cursor: default;
      }
      .marker {
        flex: 0 0 auto;
        width: 24px;
        height: 24px;
        display: grid;
        place-items: center;
        border: 1px solid var(--border-strong);
        border-radius: var(--radius-pill);
        background: var(--panel);
        color: var(--muted);
        font-size: var(--font-label);
        font-weight: 600;
      }
      .step[data-status="active"] .marker {
        border-color: var(--accent);
        color: var(--accent);
      }
      .step[data-status="done"] .marker {
        border-color: var(--success);
        color: var(--success);
      }
      .step[data-status="error"] .marker {
        border-color: var(--danger);
        color: var(--danger);
      }
      .copy {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .label {
        font-size: var(--font-label);
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .desc {
        font-size: var(--font-hint);
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .vertical .step {
        flex: 1;
      }
      @media (prefers-reduced-motion: no-preference) {
        .step {
          transition: background 120ms ease, border-color 120ms ease;
        }
      }
    `,
  ];

  declare steps: Step[];
  declare active: string;
  declare label: string;
  declare orientation: "horizontal" | "vertical";

  constructor() {
    super();
    this.steps = [];
    this.active = "";
    this.label = "Progress";
    this.orientation = "horizontal";
  }

  private statusFor(step: Step): StepStatus {
    return step.id === this.active ? "active" : (step.status ?? "pending");
  }

  private focusIndex(): number {
    const active = this.steps.findIndex((step) => step.id === this.active && !step.disabled);
    if (active >= 0) return active;
    return this.steps.findIndex((step) => !step.disabled);
  }

  private select(step: Step): void {
    if (step.disabled || step.id === this.active) return;
    this.dispatchEvent(
      new CustomEvent<string>("step-select", {
        detail: step.id,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private buttons(): HTMLButtonElement[] {
    return [...(this.renderRoot?.querySelectorAll<HTMLButtonElement>(".step") ?? [])];
  }

  private onKeydown(event: KeyboardEvent): void {
    const delta =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
    const buttons = this.buttons().filter((button) => !button.disabled);
    if (buttons.length === 0) return;
    const current = buttons.indexOf((this.renderRoot as ShadowRoot).activeElement as HTMLButtonElement);
    let next = current < 0 ? 0 : current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else next = (current + delta + buttons.length) % buttons.length;
    buttons[next]?.focus();
    event.preventDefault();
  }

  render() {
    const focus = this.focusIndex();
    return html`
      <nav
        class=${this.orientation === "vertical" ? "vertical" : ""}
        aria-label=${this.label}
        @keydown=${this.onKeydown}
      >
        <ol>
          ${this.steps.map((step, index) => {
            const status = this.statusFor(step);
            const current = step.id === this.active;
            return html`
              <li>
                <button
                  type="button"
                  class="step"
                  data-status=${status}
                  ?disabled=${step.disabled}
                  tabindex=${index === focus ? 0 : -1}
                  aria-current=${current ? "step" : nothing}
                  @click=${() => this.select(step)}
                >
                  <span class="marker" aria-hidden="true">
                    ${status === "done" ? "✓" : status === "error" ? "!" : index + 1}
                  </span>
                  <span class="copy">
                    <span class="label">${step.label}</span>
                    ${step.description ? html`<span class="desc">${step.description}</span>` : null}
                  </span>
                </button>
              </li>
            `;
          })}
        </ol>
      </nav>
    `;
  }
}

customElements.define("ui-stepper", UiStepper);

declare global {
  interface HTMLElementTagNameMap {
    "ui-stepper": UiStepper;
  }
}
