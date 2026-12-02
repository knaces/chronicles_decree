import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import type { PayloadPreview } from "../../api/types";
import "../settings/payload-viewer";
import "../ui/ui-dialog";

// Pre-send confirmation for the debug payload preview toggle.
export class PayloadPreviewModal extends LitElement {
  static properties = {
    payload: { attribute: false },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: contents;
      }
      .actions { justify-content: flex-end; }
    `,
  ];

  declare payload: PayloadPreview | null;

  constructor() {
    super();
    this.payload = null;
  }

  render() {
    return html`
      <ui-dialog
        .open=${true}
        heading="Payload preview"
        width="min(900px, 96vw)"
        @dialog-close=${() => this.dispatchEvent(new CustomEvent("cancel-send"))}
      >
        <span class="muted">approximate preview — the final request is rebuilt after your turn is committed</span>
        <payload-viewer .payload=${this.payload}></payload-viewer>
        <div slot="footer" class="actions">
          <button @click=${() => this.dispatchEvent(new CustomEvent("cancel-send"))}>cancel</button>
          <button @click=${() => this.dispatchEvent(new CustomEvent("confirm-send"))}>send</button>
        </div>
      </ui-dialog>
    `;
  }
}

customElements.define("payload-preview", PayloadPreviewModal);
