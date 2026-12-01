import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import "../ui/ui-dialog";
import type { UiDialog } from "../ui/ui-dialog";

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

/**
 * Imperative prompt/confirm/info wrapper over `ui-dialog`.
 *
 * The singleton host stays mounted so callers can await a promise. Modal
 * chrome, focus trapping, Escape handling, and focus restore belong to
 * `ui-dialog`; this module owns only the promise lifecycle and prompt input.
 */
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
        display: contents;
      }
      :host([hidden]) {
        display: none;
      }
      input {
        width: 100%;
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
    this._secret = false;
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
    this.requestUpdate();
    void this.updateComplete.then(async () => {
      const dialog = this.renderRoot.querySelector<UiDialog>("ui-dialog");
      await dialog?.updateComplete;
      const input = this.renderRoot.querySelector<HTMLInputElement>("input");
      if (input) {
        input.focus();
        input.select();
        return;
      }
      const buttons = this.renderRoot.querySelectorAll<HTMLElement>('button[slot="footer"]');
      (buttons[buttons.length - 1] ?? null)?.focus();
    });
    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  private finish(value: string | boolean | void | null): void {
    const resolve = this.resolve;
    this.resolve = undefined;
    this._open = false;
    this.hidden = true;
    this.requestUpdate();
    resolve?.(value);
  }

  private submit(): void {
    this.finish(this._mode === "prompt" ? this._value : true);
  }

  private cancel(): void {
    this.finish(this._mode === "prompt" ? null : false);
  }

  private onDialogClose(event: Event): void {
    event.stopPropagation();
    this.cancel();
  }

  private onInputKey(event: KeyboardEvent): void {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    this.submit();
  }

  render() {
    if (!this._open) return html``;
    return html`
      <ui-dialog
        open
        no-close
        .heading=${this._title}
        .label=${this._title || "Dialog"}
        .description=${this._message}
        width="min(460px, 92vw)"
        @dialog-close=${this.onDialogClose}
      >
        ${this._mode === "prompt"
          ? html`<input
              type=${this._secret ? "password" : "text"}
              .value=${this._value}
              placeholder=${this._placeholder}
              aria-label=${this._title}
              @input=${(e: Event) => (this._value = (e.target as HTMLInputElement).value)}
              @keydown=${this.onInputKey}
            />`
          : null}
        ${this._mode === "info"
          ? html`<button slot="footer" class="primary" @click=${this.submit}>
              ${this._confirmLabel}
            </button>`
          : html`
              <button slot="footer" @click=${this.cancel}>${this._cancelLabel}</button>
              <button
                slot="footer"
                class=${this._danger ? "danger" : ""}
                @click=${this.submit}
              >${this._confirmLabel}</button>
            `}
      </ui-dialog>
    `;
  }
}

let dialogHost: PromptDialog | null = null;

function host(): PromptDialog {
  if (!dialogHost) {
    dialogHost = document.createElement("prompt-dialog") as PromptDialog;
    // Reflected attributes cannot be set in the constructor; hide the
    // singleton host right after creation instead.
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
