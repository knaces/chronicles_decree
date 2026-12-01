import { LitElement, css, html, nothing } from "lit";
import { sharedStyles, uiStyles } from "./styles";

let dialogSeq = 0;

/**
 * One generic modal shell: backdrop, labelled dialog, close action, focus
 * trap/restore, Escape, optional backdrop close, body/footer slots.
 *
 * Controlled: `open` is owned by the host. Close requests are emitted as
 * `dialog-close` (detail = { reason: "button" | "escape" | "backdrop" }); the
 * host decides whether to set `open = false`.
 */
export class UiDialog extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    heading: { type: String },
    label: { type: String },
    description: { type: String },
    width: { type: String },
    busy: { type: Boolean },
    closeOnBackdrop: { type: Boolean, attribute: "close-on-backdrop" },
    closeOnEscape: { type: Boolean, attribute: "close-on-escape" },
    noClose: { type: Boolean, attribute: "no-close" },
    _hasFooter: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 220;
        display: grid;
        place-items: center;
      }
      :host(:not([open])) {
        display: none;
      }
      .backdrop {
        position: absolute;
        inset: 0;
        background: rgba(0, 0, 0, 0.55);
      }
      .dialog {
        position: relative;
        width: var(--dialog-width, min(640px, 94vw));
        max-height: 92vh;
        display: grid;
        grid-template-rows: auto minmax(0, 1fr) auto;
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        background: var(--panel);
        box-shadow: 0 18px 60px rgba(0, 0, 0, 0.45);
        outline: none;
      }
      .head {
        display: flex;
        align-items: flex-start;
        gap: var(--space-2);
        padding: var(--space-3) var(--space-3) var(--space-2);
        border-bottom: 1px solid var(--border);
      }
      .head h2 {
        margin: 0;
        font-size: var(--font-title);
        min-width: 0;
      }
      .close {
        flex: 0 0 auto;
        width: 30px;
        height: 30px;
        padding: 0;
        line-height: 1;
        font-size: 18px;
      }
      .body {
        min-height: 0;
        overflow: auto;
        padding: var(--space-3);
        display: grid;
        gap: var(--space-2);
        align-content: start;
      }
      .description {
        margin: 0;
        color: var(--muted);
        font-size: calc(var(--font-label) + 1px);
        white-space: pre-wrap;
      }
      .foot {
        display: flex;
        justify-content: flex-end;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: var(--space-2) var(--space-3) var(--space-3);
        border-top: 1px solid var(--border);
      }
      .foot[hidden] {
        display: none;
      }
    `,
  ];

  declare open: boolean;
  declare heading: string;
  declare label: string;
  declare description: string;
  declare width: string;
  declare busy: boolean;
  declare closeOnBackdrop: boolean;
  declare closeOnEscape: boolean;
  declare noClose: boolean;
  declare _hasFooter: boolean;

  private readonly seq = ++dialogSeq;
  private readonly titleId = `ui-dialog-title-${this.seq}`;
  private readonly descriptionId = `ui-dialog-description-${this.seq}`;
  private opener: HTMLElement | null = null;
  private wasOpen = false;

  constructor() {
    super();
    this.open = false;
    this.heading = "";
    this.label = "Dialog";
    this.description = "";
    this.width = "";
    this.busy = false;
    this.closeOnBackdrop = false;
    this.closeOnEscape = true;
    this.noClose = false;
    this._hasFooter = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    // Slotted controls are not descendants of this shadow root, so the key
    // handler must sit on the host to see their Escape/Tab events.
    this.addEventListener("keydown", this.onKeydown);
  }

  updated(changed: Map<string, unknown>): void {
    if (changed.has("open")) {
      if (this.open && !this.wasOpen) this.onOpened();
      if (!this.open && this.wasOpen) this.onClosed();
      this.wasOpen = this.open;
    }
  }

  disconnectedCallback(): void {
    this.removeEventListener("keydown", this.onKeydown);
    if (this.wasOpen) this.restoreFocus();
    this.wasOpen = false;
    super.disconnectedCallback();
  }

  private onOpened(): void {
    this.opener = (document.activeElement as HTMLElement | null) ?? null;
    void this.updateComplete.then(() => {
      if (!this.open) return;
      const first = this.focusable()[0];
      if (first) first.focus();
      else this.dialogElement()?.focus();
    });
  }

  private onClosed(): void {
    this.restoreFocus();
  }

  private restoreFocus(): void {
    const opener = this.opener;
    this.opener = null;
    if (opener && opener.isConnected) opener.focus();
  }

  private dialogElement(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".dialog");
  }

  private focusable(): HTMLElement[] {
    const root = this.dialogElement();
    if (!root) return [];
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const items = [...root.querySelectorAll<HTMLElement>(selector)];
    // Slotted controls live in the host document, not this shadow tree.
    for (const slot of root.querySelectorAll<HTMLSlotElement>("slot")) {
      for (const node of slot.assignedElements({ flatten: true })) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(selector)) items.push(node);
        items.push(...node.querySelectorAll<HTMLElement>(selector));
      }
    }
    const seen = new Set<HTMLElement>();
    return items.filter((item) => {
      if (seen.has(item)) return false;
      seen.add(item);
      return item.offsetParent !== null || item === document.activeElement;
    });
  }

  private requestClose(reason: "button" | "escape" | "backdrop"): void {
    if (this.busy) return;
    this.dispatchEvent(
      new CustomEvent<{ reason: string }>("dialog-close", {
        detail: { reason },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private onKeydown(event: KeyboardEvent): void {
    if (!this.open) return;
    if (event.key === "Escape") {
      if (!this.closeOnEscape) return;
      event.preventDefault();
      event.stopPropagation();
      this.requestClose("escape");
      return;
    }
    if (event.key !== "Tab") return;
    const items = this.focusable();
    if (items.length === 0) {
      event.preventDefault();
      this.dialogElement()?.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = event.composedPath()[0];
    if (event.shiftKey && (active === first || !(active instanceof HTMLElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private onBackdropClick(event: MouseEvent): void {
    if (event.target !== event.currentTarget) return;
    if (this.closeOnBackdrop) this.requestClose("backdrop");
  }

  private onFooterSlotChange(event: Event): void {
    const slot = event.target as HTMLSlotElement;
    this._hasFooter = slot.assignedNodes({ flatten: true }).length > 0;
  }

  render() {
    if (!this.open) return nothing;
    return html`
      <div class="backdrop" @click=${this.onBackdropClick}></div>
      <section
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby=${this.heading ? this.titleId : nothing}
        aria-label=${this.heading ? nothing : this.label}
        aria-describedby=${this.description ? this.descriptionId : nothing}
        tabindex="-1"
        style=${this.width ? `--dialog-width:${this.width}` : nothing}
      >
        <div class="head">
          ${this.heading ? html`<h2 id=${this.titleId}>${this.heading}</h2>` : null}
          <span class="spacer"></span>
          ${this.noClose
            ? null
            : html`<button
                type="button"
                class="close"
                title="close"
                aria-label="Close dialog"
                ?disabled=${this.busy}
                @click=${() => this.requestClose("button")}
              >×</button>`}
        </div>
        <div class="body">
          ${this.description
            ? html`<p class="description" id=${this.descriptionId}>${this.description}</p>`
            : null}
          <slot></slot>
        </div>
        <div class="foot" ?hidden=${!this._hasFooter}>
          <slot name="footer" @slotchange=${this.onFooterSlotChange}></slot>
        </div>
      </section>
    `;
  }
}

customElements.define("ui-dialog", UiDialog);

declare global {
  interface HTMLElementTagNameMap {
    "ui-dialog": UiDialog;
  }
}
