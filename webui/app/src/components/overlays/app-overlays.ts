import { LitElement, html, css } from "lit";
import type { Overlay } from "./overlay-types";
import "../settings/settings";
import "../library/library-screen";
import "../chat/chat-settings";
import "../chat/chat-lorebook";
import "../settings/payload-preview";
import "../settings/user-management";
import "../chat/history-browser";
import "../chat/history-search";
import "./connection-guide";
import "../chat/context-inspector";
import "../chat/chat-state-panel";
import { store } from "../../state/store";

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
      *,
      *::before,
      *::after {
        box-sizing: border-box;
      }
      .context-overlay,
      .state-overlay {
        position: fixed;
        inset: 0;
        z-index: 65;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
        padding: var(--space-3);
        overflow: auto;
      }
      .context-overlay context-inspector {
        width: min(880px, 100%);
      }
      .state-overlay .state-shell {
        width: min(720px, 100%);
        max-height: min(86vh, calc(100dvh - 24px));
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 10px;
        padding: var(--space-3);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.5);
      }
      @media (max-width: 640px) {
        .context-overlay,
        .state-overlay {
          padding: 0;
        }
        .state-overlay .state-shell {
          width: 100%;
          height: 100%;
          max-height: none;
          border: 0;
          border-radius: 0;
          padding:
            max(12px, env(safe-area-inset-top))
            12px
            max(12px, env(safe-area-inset-bottom));
        }
        .context-overlay context-inspector {
          width: 100%;
          height: 100%;
        }
      }
      .state-shell header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        margin-bottom: 8px;
        flex-wrap: wrap;
      }
      .state-shell header h3 {
        margin: 0;
        font-size: var(--font-body);
      }
      .state-shell header .spacer {
        flex: 1;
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
          .focusTurnId=${overlay.focus ?? 0}
          @close=${this.close}
          @jump-to-turn=${(e: CustomEvent) =>
            this.dispatchEvent(new CustomEvent("jump-to-turn", { detail: e.detail, bubbles: true, composed: true }))}
        ></history-browser>`;
      case "search":
        return html`<history-search
          .chatId=${overlay.chatId ?? 0}
          .initialQuery=${overlay.query ?? ""}
          @close=${this.close}
          @search-jump=${(e: CustomEvent) =>
            this.dispatchEvent(new CustomEvent("search-jump", { detail: e.detail, bubbles: true, composed: true }))}
        ></history-search>`;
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
      case "chat-state":
        return html`<div
          class="state-overlay"
          @click=${(e: Event) => {
            if (e.target === e.currentTarget) this.close();
          }}
        >
          <div class="state-shell">
            <header>
              <h3>State notes</h3>
              <span class="spacer"></span>
              <button type="button" @click=${() => this.emit("open-chat-state-window")}>
                open in window
              </button>
              <button type="button" @click=${this.close}>close</button>
            </header>
            <chat-state-panel .chatId=${store.activeChatId ?? 0}></chat-state-panel>
          </div>
        </div>`;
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
