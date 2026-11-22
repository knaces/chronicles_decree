import { LitElement, html, css, nothing } from "lit";
import { sharedStyles } from "../ui/styles";

type DialogMode = "prompt" | "confirm" | "info";

interface DialogOptions {
  mode: DialogMode;
  title: string;
  message?: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Masks the input (password step-up). */
  secret?: boolean;
}

// Singleton modal dialog replacing browser prompt/confirm/alert.
export class PromptDialog extends LitElement {
  static properties = {
    _open: { state: true },
    _mode: { state: true },
    _title: { state: true },
    _message: { state: true },
    _value: { state: true },
    _placeholder: { state: true },
    _confirmLabel: { state: true },
    _cancelLabel: { state: true },
    _danger: { state: true },
    _secret: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 200;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      :host([hidden]) {
        display: none;
      }
      .box {
        width: min(460px, 92vw);
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 10px;
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
        padding: 14px;
        display: grid;
        gap: 10px;
      }
      h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      .message {
        color: var(--muted);
        font-size: calc(var(--font-label) + 1px);
        white-space: pre-wrap;
      }
      input {
        width: 100%;
      }
      .actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
      }
      .danger {
        border-color: var(--danger);
        color: var(--danger);
      }
    `,
  ];

  declare _open: boolean;
  declare _mode: DialogMode;
  declare _title: string;
  declare _message: string;
  declare _value: string;
  declare _placeholder: string;
  declare _confirmLabel: string;
  declare _cancelLabel: string;
  declare _danger: boolean;
  declare _secret: boolean;

  private resolve?: (value: string | boolean | void | null) => void;
  private previousFocus: HTMLElement | null = null;

  constructor() {
    super();
    this._open = false;
    this._mode = "prompt";
    this._title = "";
    this._message = "";
    this._value = "";
    this._placeholder = "";
    this._confirmLabel = "OK";
    this._cancelLabel = "Cancel";
    this._danger = false;
  }

  open(options: DialogOptions): Promise<string | boolean | void | null> {
    if (this._open && this.resolve) {
      const previous = this.resolve;
      this.resolve = undefined;
      previous(this._mode === "prompt" ? null : false);
    }
    this._mode = options.mode;
    this._title = options.title;
    this._message = options.message ?? "";
    this._value = options.value ?? "";
    this._placeholder = options.placeholder ?? "";
    this._confirmLabel = options.confirmLabel ?? (options.mode === "info" ? "OK" : "Save");
    this._cancelLabel = options.cancelLabel ?? "Cancel";
    this._secret = options.secret === true;
    this._danger = options.danger ?? false;
    this._open = true;
    this.hidden = false;
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      const input = this.renderRoot.querySelector("input") as HTMLInputElement | null;
      if (input) {
        input.focus();
        input.select();
        return;
      }
      const actions = this.renderRoot.querySelectorAll<HTMLElement>(".actions button");
      (actions[actions.length - 1] ?? null)?.focus();
    });
    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  private finish(value: string | boolean | void | null): void {
    const resolve = this.resolve;
    const restore = this.previousFocus;
    this.resolve = undefined;
    this.previousFocus = null;
    this._open = false;
    this.hidden = true;
    this.requestUpdate();
    resolve?.(value);
    restore?.focus();
  }

  private submit(): void {
    this.finish(this._mode === "prompt" ? this._value : true);
  }

  private cancel(): void {
    this.finish(this._mode === "prompt" ? null : false);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      this.cancel();
      return;
    }
    if (e.key === "Tab") {
      // Focus trap: keep Tab inside the dialog.
      const focusable = [
        ...this.renderRoot.querySelectorAll<HTMLElement>(
          'input, textarea, select, button, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => !el.hasAttribute("disabled"));
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = this.shadowRoot?.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !active)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (e.key === "Enter" && (this._mode !== "prompt" || !e.shiftKey)) {
      e.preventDefault();
      this.submit();
    }
  }

  render() {
    if (!this._open) return html``;
    return html`
      <div
        class="box"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-dialog-title"
        aria-describedby=${this._message ? "prompt-dialog-message" : nothing}
        @keydown=${this.onKey}
      >
        <h3 id="prompt-dialog-title">${this._title}</h3>
        ${this._message ? html`<div class="message" id="prompt-dialog-message">${this._message}</div>` : null}
        ${this._mode === "prompt"
          ? html`<input
              type=${this._secret ? "password" : "text"}
              .value=${this._value}
              placeholder=${this._placeholder}
              aria-label=${this._title}
              @input=${(e: Event) => (this._value = (e.target as HTMLInputElement).value)}
            />`
          : null}
        <div class="actions">
          ${this._mode === "info"
            ? null
            : html`<button @click=${this.cancel}>${this._cancelLabel}</button>`}
          <button class=${this._danger ? "danger" : ""} @click=${this.submit}>
            ${this._confirmLabel}
          </button>
        </div>
      </div>
    `;
  }
}

let dialogHost: PromptDialog | null = null;

function host(): PromptDialog {
  if (!dialogHost) {
    dialogHost = document.createElement("prompt-dialog") as PromptDialog;
    // Reflected attributes cannot be set in the constructor; hide the
    // full-viewport host right after creation instead.
    dialogHost.hidden = true;
    document.body.append(dialogHost);
  }
  return dialogHost;
}

export function promptText(
  title: string,
  message = "",
  value = "",
  placeholder = "",
): Promise<string | null> {
  return host().open({ mode: "prompt", title, message, value, placeholder }) as Promise<string | null>;
}

/** Password-style prompt for step-up verification. */
export function promptSecret(
  title: string,
  message = "",
  placeholder = "",
): Promise<string | null> {
  return host().open({ mode: "prompt", title, message, placeholder, secret: true }) as Promise<string | null>;
}

export function confirmAction(
  title: string,
  message = "",
  danger = false,
  confirmLabel = "Confirm",
): Promise<boolean> {
  return host().open({
    mode: "confirm", title, message, danger, confirmLabel,
  }) as Promise<boolean>;
}

export function infoDialog(title: string, message = ""): Promise<void> {
  return host().open({ mode: "info", title, message }) as Promise<void>;
}

customElements.define("prompt-dialog", PromptDialog);
