import { LitElement, html, css } from "lit";
import type { Overlay } from "./overlay-types";
import "./settings";
import "./library-screen";
import "./chat-settings";
import "./chat-lorebook";
import "./payload-preview";
import "./user-management";
import "./history-browser";
import "./connection-guide";
import "./context-inspector";

// One active modal/overlay at a time. Child-window routing is handled by
// the shell; this component only composes the master-window overlays.
export type { Overlay } from "./overlay-types";

export class AppOverlays extends LitElement {
  static properties = {
    overlay: { attribute: false },
  };

  static styles = [
    css`
      :host {
        display: contents;
      }
      .context-overlay {
        position: fixed;
        inset: 0;
        z-index: 65;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
        padding: 12px;
      }
      .context-overlay context-inspector {
        width: min(880px, 96vw);
      }
    `,
  ];

  declare overlay: Overlay | null;

  constructor() {
    super();
    this.overlay = null;
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("keydown", this.onDocumentKey);
  }

  disconnectedCallback(): void {
    document.removeEventListener("keydown", this.onDocumentKey);
    super.disconnectedCallback();
  }

  private onDocumentKey = (e: KeyboardEvent): void => {
    // Dialogs (prompt-dialog) preventDefault their Escape handling first.
    if (e.key !== "Escape" || !this.overlay || e.defaultPrevented) return;
    e.preventDefault();
    this.close();
  };

  private close(): void {
    this.dispatchEvent(new CustomEvent("close-overlay"));
  }

  private emit(name: string): void {
    this.dispatchEvent(new CustomEvent(name));
  }

  render() {
    const overlay = this.overlay;
    if (!overlay) return null;
    switch (overlay.kind) {
      case "settings":
        return html`<settings-screen
          .initialTab=${overlay.tab ?? ""}
          @close=${this.close}
        ></settings-screen>`;
      case "library":
        return html`<library-screen .kind=${overlay.library} @close=${this.close}></library-screen>`;
      case "chat-settings":
        return html`<chat-settings
          .initialTab=${overlay.tab ?? ""}
          @close=${this.close}
        ></chat-settings>`;
      case "chat-lorebook":
        return html`<chat-lorebook
          .global=${overlay.global}
          @close=${this.close}
        ></chat-lorebook>`;
      case "users":
        return html`<user-management @close=${this.close}></user-management>`;
      case "history":
        return html`<history-browser
          @close=${this.close}
          @jump-to-turn=${(e: CustomEvent) =>
            this.dispatchEvent(new CustomEvent("jump-to-turn", { detail: e.detail, bubbles: true, composed: true }))}
        ></history-browser>`;
      case "preview":
        return html`<payload-preview
          .payload=${overlay.payload}
          .sending=${overlay.sending}
          @confirm-send=${() => this.emit("confirm-preview")}
          @cancel-send=${() => this.emit("cancel-preview")}
        ></payload-preview>`;
      case "connection-guide":
        return html`<connection-guide
          .need=${overlay.need}
          .reason=${overlay.reason}
          @close=${this.close}
          @open-settings=${(e: CustomEvent) =>
            this.dispatchEvent(new CustomEvent("open-settings", { detail: e.detail, bubbles: true, composed: true }))}
          @open-chat-settings=${(e: CustomEvent) =>
            this.dispatchEvent(new CustomEvent("open-chat-settings", { detail: e.detail, bubbles: true, composed: true }))}
        ></connection-guide>`;
      case "context":
        return html`<div
          class="context-overlay"
          @click=${(e: Event) => {
            if (e.target === e.currentTarget) this.close();
          }}
        >
          <context-inspector
            @close=${this.close}
            @open-context-window=${() => this.emit("open-context-window")}
          ></context-inspector>
        </div>`;
    }
  }
}

customElements.define("app-overlays", AppOverlays);
