import { LitElement, html, css, nothing } from "lit";
import { sharedStyles } from "./styles";

let seq = 0;

/**
 * Small "?" affordance with the shared help bubble. Copy lives in
 * `state/help.ts`; the bubble is a manual popover so scrolling editors cannot
 * clip it. Hover, focus and click reveal it; leave, blur and Escape hide it.
 *
 * The tooltip text is also mirrored into a visually hidden node linked with
 * `aria-describedby`, so screen readers announce it while the visual bubble is
 * closed.
 */
export class HelpTip extends LitElement {
  static properties = {
    text: { type: String },
    label: { type: String },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: inline-flex;
        align-items: center;
        vertical-align: middle;
        margin-left: 4px;
      }
      button {
        width: 15px;
        height: 15px;
        min-height: 0;
        padding: 0;
        border-radius: 50%;
        border: 1px solid var(--border);
        background: var(--panel);
        color: var(--muted);
        font-size: 10px;
        line-height: 12px;
        cursor: help;
      }
      button:hover,
      button:focus-visible {
        color: var(--accent);
        border-color: var(--accent);
      }
      .bubble {
        position: fixed;
        inset: auto;
        display: none;
        margin: 0;
        max-width: min(280px, calc(100vw - 16px));
        padding: 6px 8px;
        border: 1px solid var(--border);
        border-radius: 6px;
        background: var(--panel-raised, var(--panel));
        color: var(--text);
        font-size: 11px;
        line-height: 1.45;
        text-align: left;
        white-space: normal;
        box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45);
        z-index: 400;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
        border: 0;
      }
    `,
  ];

  declare text: string;
  declare label: string;
  private readonly bubbleId = `help-tip-${++seq}`;

  constructor() {
    super();
    this.text = "";
    this.label = "More information";
  }

  render() {
    if (!this.text) return nothing;
    return html`
      <button
        type="button"
        aria-label=${this.label}
        aria-describedby=${this.bubbleId}
        @pointerenter=${this.show}
        @pointerleave=${this.hide}
        @focus=${this.show}
        @blur=${this.hide}
        @click=${this.show}
        @keydown=${this.onKey}
      >?</button>
      <span class="sr-only" id=${this.bubbleId}>${this.text}</span>
      <span class="bubble" role="tooltip" aria-hidden="true" popover="manual">${this.text}</span>
    `;
  }

  private onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") this.hide();
  };

  private bubble(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".bubble");
  }

  private show = (): void => {
    const bubble = this.bubble();
    const anchorEl = this.renderRoot.querySelector("button");
    if (!bubble || !anchorEl) return;
    bubble.style.display = "block";
    if (typeof bubble.showPopover === "function" && !bubble.matches(":popover-open")) {
      try {
        bubble.showPopover();
      } catch {
        // Fixed positioning still works without the top layer.
      }
    }
    const anchor = anchorEl.getBoundingClientRect();
    const rect = bubble.getBoundingClientRect();
    let left = anchor.left + anchor.width / 2 - rect.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
    let top = anchor.top - rect.height - 6;
    if (top < 8) top = anchor.bottom + 6;
    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(top)}px`;
  };

  private hide = (): void => {
    const bubble = this.bubble();
    if (!bubble) return;
    if (typeof bubble.hidePopover === "function" && bubble.matches(":popover-open")) {
      try {
        bubble.hidePopover();
      } catch {
        // Already detached/hidden.
      }
    }
    bubble.style.display = "none";
  };
}

customElements.define("help-tip", HelpTip);
