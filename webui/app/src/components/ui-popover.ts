import { LitElement, html, css } from "lit";
import { ref } from "lit/directives/ref.js";

export type PopoverPlacement = "bottom-start" | "bottom-end" | "top-start" | "top-end";

const GAP = 6;
const MARGIN = 8;

// Anchored, dismissible panel (D-068).
//
// The panel is a fixed-position overlay so a narrow rail or a scrolling pane
// cannot clip it; the parent owns `open` and `anchor`, and listens for
// `popover-close` (outside pointerdown, Escape, or an explicit requestClose).
// Content is slotted, so callers keep their own markup and styles.
export class UiPopover extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    anchor: { attribute: false },
    placement: { type: String },
    label: { type: String },
    panelRole: { type: String },
    width: { type: Number },
  };

  static styles = [
    css`
      :host {
        display: contents;
      }
      .panel {
        position: fixed;
        z-index: 1000;
        top: 0;
        left: 0;
        box-sizing: border-box;
        min-width: 200px;
        max-width: min(380px, calc(100vw - 16px));
        max-height: calc(100vh - 16px);
        overflow: auto;
        overscroll-behavior: contain;
        padding: 10px;
        background: var(--panel-raised, var(--panel, #1b1b1b));
        color: var(--fg, #e6e6e6);
        border: 1px solid var(--border, #333);
        border-radius: var(--radius, 8px);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
        font-size: var(--font-label);
        outline: none;
      }
      .panel:focus-visible {
        border-color: var(--accent, #7aa2f7);
      }
    `,
  ];

  declare open: boolean;
  declare anchor: HTMLElement | null;
  declare placement: PopoverPlacement;
  declare label: string;
  declare panelRole: string;
  declare width: number;

  private panelEl?: HTMLElement;
  private listening = false;

  constructor() {
    super();
    this.open = false;
    this.anchor = null;
    this.placement = "bottom-start";
    this.label = "";
    this.panelRole = "dialog";
    this.width = 0;
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.open) this.listen(true);
  }

  disconnectedCallback(): void {
    this.listen(false);
    super.disconnectedCallback();
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("open")) {
      if (this.open) {
        this.listen(true);
        void this.reveal();
      } else {
        this.listen(false);
      }
    } else if (this.open && (changed.has("anchor") || changed.has("placement"))) {
      void this.reveal();
    }
  }

  /** Ask the owner to close; the owner flips `open` and we sync our listeners. */
  requestClose(): void {
    this.dispatchEvent(new CustomEvent("popover-close", { bubbles: true, composed: true }));
  }

  private async reveal(): Promise<void> {
    await this.updateComplete;
    this.position();
    this.panelEl?.focus({ preventScroll: true });
  }

  private listen(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    if (on) {
      document.addEventListener("pointerdown", this.onPointerDown, true);
      document.addEventListener("keydown", this.onKeyDown, true);
      window.addEventListener("resize", this.position);
      window.addEventListener("scroll", this.position, true);
    } else {
      document.removeEventListener("pointerdown", this.onPointerDown, true);
      document.removeEventListener("keydown", this.onKeyDown, true);
      window.removeEventListener("resize", this.position);
      window.removeEventListener("scroll", this.position, true);
    }
  }

  private onPointerDown = (event: Event): void => {
    const path = event.composedPath();
    if (this.panelEl && path.includes(this.panelEl)) return;
    if (this.anchor && path.includes(this.anchor)) return;
    this.requestClose();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.stopPropagation();
      this.requestClose();
    }
  };

  // Clamp inside the viewport, flip vertically when the preferred side has no
  // room, and keep the panel shorter than the remaining space.
  private position = (): void => {
    const panel = this.panelEl;
    const anchor = this.anchor;
    if (!panel || !anchor || !panel.isConnected) return;
    const a = anchor.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const [side, align] = this.placement.split("-") as ["bottom" | "top", "start" | "end"];

    const spaceBelow = vh - a.bottom - GAP - MARGIN;
    const spaceAbove = a.top - GAP - MARGIN;
    let top = side === "top" ? a.top - rect.height - GAP : a.bottom + GAP;
    if (side === "bottom" && rect.height > spaceBelow && spaceAbove > spaceBelow) {
      top = a.top - rect.height - GAP;
    } else if (side === "top" && rect.height > spaceAbove && spaceBelow > spaceAbove) {
      top = a.bottom + GAP;
    }
    top = Math.min(Math.max(MARGIN, top), Math.max(MARGIN, vh - rect.height - MARGIN));

    let left = align === "end" ? a.right - rect.width : a.left;
    left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, vw - rect.width - MARGIN));

    panel.style.top = `${Math.round(top)}px`;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.maxHeight = `${Math.round(Math.max(120, vh - top - MARGIN))}px`;
    if (this.width > 0) panel.style.width = `${this.width}px`;
  };

  render() {
    if (!this.open) return null;
    return html`
      <div
        class="panel"
        part="panel"
        role=${this.panelRole || "dialog"}
        aria-label=${this.label || undefined}
        tabindex="-1"
        style=${this.width > 0 ? `width:${this.width}px` : ""}
        ${ref((el) => (this.panelEl = el instanceof HTMLElement ? el : undefined))}
      >
        <slot></slot>
      </div>
    `;
  }
}

customElements.define("ui-popover", UiPopover);
