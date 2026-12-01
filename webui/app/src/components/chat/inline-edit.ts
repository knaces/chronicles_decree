import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import "../ui/ui-rich-text";

// Reusable inline text editor: display, edit, save, cancel.
export class InlineEdit extends LitElement {
  static properties = {
    value: { type: String },
    editable: { type: Boolean },
    busy: { type: Boolean },
    rows: { type: Number },
    hideAction: { type: Boolean },
    _editing: { state: true },
    _draft: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .view {
        overflow-wrap: anywhere;
      }
      .view.empty {
        color: var(--muted);
      }
      .row {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        margin-top: 4px;
      }
      .edit {
        padding: 0 6px;
        line-height: 18px;
        font-size: var(--font-hint);
        opacity: 0.7;
      }
      .edit:hover {
        opacity: 1;
      }
      textarea {
        width: 100%;
        min-height: 72px;
        max-height: 60vh;
        field-sizing: fixed;
        resize: none;
        overflow: auto;
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 5px 6px;
      }
      .hint {
        font-size: calc(var(--font-hint) - 1px);
        color: var(--muted);
      }
    `,
  ];

  declare value: string;
  declare editable: boolean;
  declare busy: boolean;
  declare rows: number;
  declare hideAction: boolean;
  declare _editing: boolean;
  declare _draft: string;

  constructor() {
    super();
    this.value = "";
    this.editable = false;
    this.busy = false;
    this.rows = 4;
    this.hideAction = false;
    this._editing = false;
    this._draft = "";
  }

  /** Public entry point for header/menu buttons that trigger editing. */
  beginEdit(): void {
    this.start();
  }

  private start(): void {
    if (!this.editable || this.busy) return;
    this._draft = this.value;
    this._editing = true;
    this.dispatchEvent(new CustomEvent<boolean>("editing-change", {
      detail: true,
      bubbles: true,
      composed: true,
    }));
    this.updateComplete.then(() => {
      const textarea = this.renderRoot.querySelector("textarea") as HTMLTextAreaElement | null;
      textarea?.focus();
    });
  }

  private cancel(): void {
    this._editing = false;
    this._draft = this.value;
    this.dispatchEvent(new CustomEvent<boolean>("editing-change", {
      detail: false,
      bubbles: true,
      composed: true,
    }));
  }

  private save(): void {
    const text = this._draft;
    if (this.busy || !text.trim()) return;
    this._editing = false;
    this.dispatchEvent(new CustomEvent("save", {
      detail: { text },
      bubbles: true,
      composed: true,
    }));
    this.dispatchEvent(new CustomEvent<boolean>("editing-change", {
      detail: false,
      bubbles: true,
      composed: true,
    }));
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      this.cancel();
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.save();
    }
  }

  disconnectedCallback(): void {
    // A chat switch / pop-out close while editing must release the server
    // edit lease; otherwise compression stays paused until the TTL.
    if (this._editing) {
      this._editing = false;
      this.dispatchEvent(new CustomEvent<boolean>("editing-change", {
        detail: false,
        bubbles: true,
        composed: true,
      }));
    }
    super.disconnectedCallback();
  }

  /** Grows the editor to its content instead of a narrow fixed rows box. */
  private autoSize(): void {
    const textarea = this.renderRoot.querySelector("textarea") as HTMLTextAreaElement | null;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }

  protected updated(): void {
    if (this._editing) this.autoSize();
  }

  private onInput(e: Event): void {
    this._draft = (e.target as HTMLTextAreaElement).value;
    this.autoSize();
  }

  render() {
    if (this._editing) {
      return html`
        <textarea
          .rows=${this.rows}
          .value=${this._draft}
          ?disabled=${this.busy}
          @input=${this.onInput}
          @keydown=${this.onKey}
        ></textarea>
        <div class="row">
          <button type="button" ?disabled=${this.busy || !this._draft.trim()} @click=${this.save}>save</button>
          <button type="button" ?disabled=${this.busy} @click=${this.cancel}>cancel</button>
          <span class="hint">Ctrl/Cmd+Enter saves · Esc cancels</span>
        </div>
      `;
    }
    return html`
      <div class="view ${this.value.trim() ? "" : "empty"}"><rich-text .text=${this.value}></rich-text></div>
      ${this.editable && !this.hideAction
        ? html`<div class="row">
            <button type="button" class="edit" ?disabled=${this.busy} @click=${this.start}>edit</button>
          </div>`
        : null}
    `;
  }
}

customElements.define("inline-edit", InlineEdit);
