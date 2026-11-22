import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { PayloadPreview } from "../../api/types";
import "./payload-viewer";

// Pre-send confirmation for the debug payload preview toggle.
export class PayloadPreviewModal extends LitElement {
  static properties = {
    payload: { attribute: false },
    sending: { type: Boolean },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 90;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
      }
      .box {
        width: min(900px, 96vw);
        max-height: 92vh;
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        padding: 10px 12px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
      }
      header h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      header .spacer {
        flex: 1;
      }
      .actions {
        display: flex;
        gap: 6px;
        justify-content: flex-end;
      }
    `,
  ];

  declare payload: PayloadPreview | null;
  declare sending: boolean;

  constructor() {
    super();
    this.payload = null;
    this.sending = false;
  }

  render() {
    return html`
      <div class="box">
        <header>
          <h3>Payload preview</h3>
          <span class="muted">approximate preview — the final request is rebuilt after your turn is committed</span>
          <span class="spacer"></span>
        </header>
        <payload-viewer .payload=${this.payload}></payload-viewer>
        <div class="actions">
          <button ?disabled=${this.sending} @click=${() => this.dispatchEvent(new CustomEvent("cancel-send"))}>cancel</button>
          <button ?disabled=${this.sending} @click=${() => this.dispatchEvent(new CustomEvent("confirm-send"))}>
            ${this.sending ? "sending…" : "send"}
          </button>
        </div>
      </div>
    `;
  }
}

customElements.define("payload-preview", PayloadPreviewModal);
