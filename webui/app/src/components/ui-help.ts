import { LitElement, html, css, nothing } from "lit";
import { sharedStyles } from "./styles";

// Top-layer support is detected once: happy-dom and older browsers keep the
// plain fixed panel (still positioned by us), modern browsers get the popover
// top layer so a clipped/scrollable ancestor cannot hide the tooltip.
const TOP_LAYER =
  typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

let tipSeq = 0;

/**
 * One unified label tooltip (D-093).
 *
 * Usage inside a native label so clicking the text still focuses its control:
 *   `<label>Context size <ui-help text="Maximum prompt tokens ..."></ui-help>
 *     <input ... />
 *   </label>`
 *
 * Hovering the surrounding label (or the `?` button) shows the panel after a
 * short delay; clicking the button pins it; Escape or an outside click closes
 * it. Without a surrounding label the icon itself is the anchor.
 */
export class UiHelp extends LitElement {
  static properties = {
    text: { type: String },
    label: { type: String },
    _open: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: inline-flex;
        align-items: center;
        vertical-align: middle;
        flex: 0 0 auto;
      }
      button {
        width: 14px;
        height: 14px;
        padding: 0;
        border-radius: 50%;
        border: 1px solid var(--border);
        background: transparent;
        color: var(--muted);
        font-size: 9px;
        line-height: 12px;
        cursor: help;
      }
      button:hover,
      button[aria-expanded="true"] {
        color: var(--accent);
        border-color: var(--accent);
        background: var(--accent-soft);
      }
      .tip {
        position: fixed;
        inset: auto;
        z-index: 1500;
        width: max-content;
        max-width: min(320px, calc(100vw - 16px));
        padding: 7px 9px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--panel-raised);
        color: var(--text);
        font-size: 11px;
        line-height: 1.45;
        white-space: normal;
        text-align: left;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      }
    `,
  ];

  declare text: string;
  /** Optional field name used in the button's accessible label. */
  declare label: string;
  declare _open: boolean;

  private readonly tipId = `ui-help-${++tipSeq}`;
  private anchorEl: HTMLElement | null = null;
  private showTimer?: ReturnType<typeof setTimeout>;
  private hideTimer?: ReturnType<typeof setTimeout>;
  private pinned = false;

  constructor() {
    super();
    this.text = "";
    this.label = "";
    this._open = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.anchorEl = this.closest("label") ?? this;
    this.anchorEl.addEventListener("pointerover", this.onAnchorOver);
    this.anchorEl.addEventListener("mouseleave", this.onAnchorLeave);
  }

  disconnectedCallback(): void {
    this.anchorEl?.removeEventListener("pointerover", this.onAnchorOver);
    this.anchorEl?.removeEventListener("mouseleave", this.onAnchorLeave);
    this.anchorEl = null;
    this.clearTimers();
    this.detachDocument();
    super.disconnectedCallback();
  }

  private clearTimers(): void {
    if (this.showTimer) clearTimeout(this.showTimer);
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.showTimer = undefined;
    this.hideTimer = undefined;
  }

  private onAnchorOver = (event: PointerEvent): void => {
    if (!this.text) return;
    // Hovering the control itself should not pop help; the label text and the
    // ? icon do. (Boundary events target the label, so use pointerover.)
    const target = event.target as Element | null;
    if (target?.closest("input, textarea, select, ui-select, ui-multiselect")) return;
    this.clearTimers();
    if (this._open) return;
    this.showTimer = setTimeout(() => this.show(), 180);
  };

  private onAnchorLeave = (): void => {
    this.clearTimers();
    if (this.pinned || !this._open) return;
    this.hideTimer = setTimeout(() => this.hide(), 120);
  };

  /** Shows immediately (icon click, keyboard focus, tooltip hover). */
  private show = (): void => {
    this.clearTimers();
    if (!this.text) return;
    if (!this._open) this._open = true;
    else this.position();
  };

  private hide(force = false): void {
    this.clearTimers();
    if (this.pinned && !force) return;
    this.pinned = false;
    this._open = false;
  }

  private onIconClick = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    if (this._open && this.pinned) this.hide(true);
    else {
      this.pinned = true;
      this.show();
    }
  };

  private onIconPointerDown = (event: Event): void => {
    // Never activate the surrounding label's control just to open help.
    event.preventDefault();
    event.stopPropagation();
  };

  private onIconKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.hide(true);
    }
  };

  private onTipEnter = (): void => {
    this.clearTimers();
  };

  private onTipLeave = (): void => {
    if (this.pinned) return;
    this.hideTimer = setTimeout(() => this.hide(), 120);
  };

  private onDocPointer = (event: PointerEvent): void => {
    if (!this._open) return;
    if (!event.composedPath().includes(this)) this.hide(true);
  };

  private onDocKey = (event: KeyboardEvent): void => {
    if (this._open && event.key === "Escape") this.hide(true);
  };

  private onViewport = (): void => {
    if (this._open) this.position();
  };

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("_open")) return;
    if (this._open) {
      const tip = this.renderRoot.querySelector<HTMLElement>(".tip");
      if (tip && TOP_LAYER) {
        try {
          if (!tip.matches(":popover-open")) tip.showPopover();
        } catch {
          tip.removeAttribute("popover");
        }
      }
      this.position();
      document.addEventListener("pointerdown", this.onDocPointer, true);
      document.addEventListener("keydown", this.onDocKey, true);
      window.addEventListener("resize", this.onViewport);
      window.addEventListener("scroll", this.onViewport, true);
    } else {
      this.detachDocument();
    }
  }

  private detachDocument(): void {
    document.removeEventListener("pointerdown", this.onDocPointer, true);
    document.removeEventListener("keydown", this.onDocKey, true);
    window.removeEventListener("resize", this.onViewport);
    window.removeEventListener("scroll", this.onViewport, true);
  }

  private position(): void {
    const tip = this.renderRoot.querySelector<HTMLElement>(".tip");
    if (!tip) return;
    const anchor = (this.anchorEl ?? this).getBoundingClientRect();
    const rect = tip.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    let left = anchor.left;
    if (left + rect.width > window.innerWidth - margin) {
      left = window.innerWidth - margin - rect.width;
    }
    if (left < margin) left = margin;
    let top = anchor.bottom + gap;
    if (top + rect.height > window.innerHeight - margin) {
      top = anchor.top - rect.height - gap;
    }
    if (top < margin) top = margin;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  render() {
    return html`
      <button
        type="button"
        aria-label=${this.label ? `Help: ${this.label}` : "Help"}
        aria-expanded=${this._open ? "true" : "false"}
        aria-describedby=${this.tipId}
        @pointerdown=${this.onIconPointerDown}
        @click=${this.onIconClick}
        @keydown=${this.onIconKeydown}
        @focus=${() => this.show()}
        @blur=${() => !this.pinned && this.hide()}
      >?</button>
      ${this._open
        ? html`<div
            class="tip"
            id=${this.tipId}
            role="tooltip"
            popover=${TOP_LAYER ? "manual" : nothing}
            @mouseenter=${this.onTipEnter}
            @mouseleave=${this.onTipLeave}
          >${this.text}</div>`
        : null}
    `;
  }
}

customElements.define("ui-help", UiHelp);
