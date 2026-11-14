import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";

// Chat-page menu: chat actions plus a Global dropdown for app-wide items.
export class ChatMenu extends LitElement {
  static properties = {
    _label: { state: true },
    _enabled: { state: true },
    _rate: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      .brand {
        font-weight: 600;
        margin-right: 4px;
      }
      .label {
        font-size: 12px;
        color: var(--muted);
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .spacer {
        flex: 1;
      }
      details {
        position: relative;
      }
      summary {
        list-style: none;
        cursor: pointer;
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 4px 10px;
        background: var(--panel);
      }
      summary::-webkit-details-marker {
        display: none;
      }
      .menu {
        position: absolute;
        right: 0;
        top: calc(100% + 4px);
        z-index: 30;
        min-width: 180px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 6px;
        display: grid;
        gap: 4px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
      }
      .menu button {
        text-align: left;
      }
      .menu .danger {
        color: var(--danger);
      }
      .menu .sep {
        height: 1px;
        background: var(--border);
        margin: 2px 0;
      }
      .rate {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 12px;
        color: var(--muted);
      }
      input[type="range"] {
        width: 80px;
      }
    `,
  ];

  declare _label: string;
  declare _enabled: boolean;
  declare _rate: number;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._label = "";
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
    this.unsubscribe = store.subscribe(() => this.sync());
    document.addEventListener("click", this.onDocClick);
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    document.removeEventListener("click", this.onDocClick);
    super.disconnectedCallback();
  }

  private onDocClick = (e: MouseEvent): void => {
    const details = this.renderRoot.querySelector("details");
    if (!details?.open) return;
    if (!e.composedPath().includes(details)) details.removeAttribute("open");
  };

  private sync(): void {
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
    const info = store.chatInfo;
    this._label = info
      ? `${info.universe}${info.scenario ? " / " + info.scenario : ""}`
      : store.activeChatId
        ? `chat #${store.activeChatId}`
        : "";
  }

  private closeMenu(): void {
    const details = this.renderRoot.querySelector("details");
    details?.removeAttribute("open");
  }

  private openLibrary(kind: string): void {
    this.dispatchEvent(new CustomEvent("open-library", { detail: kind, bubbles: true, composed: true }));
    this.closeMenu();
  }

  private openSettings(): void {
    this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true, composed: true }));
    this.closeMenu();
  }

  private toggleCompressor(): void {
    this.dispatchEvent(new CustomEvent("toggle-compressor", { bubbles: true, composed: true }));
  }

  private setRate(e: Event): void {
    const rate = Number((e.target as HTMLInputElement).value) / 100;
    this.dispatchEvent(new CustomEvent<number>("compressor-rate", { detail: rate, bubbles: true, composed: true }));
  }

  private closeChat(): void {
    this.dispatchEvent(new CustomEvent("close-chat", { bubbles: true, composed: true }));
  }

  private toggleParty(): void {
    this.dispatchEvent(new CustomEvent("toggle-party-panel", { bubbles: true, composed: true }));
  }

  private openChatSettings(): void {
    this.dispatchEvent(new CustomEvent("open-chat-settings", { bubbles: true, composed: true }));
  }

  private openChatLorebook(): void {
    this.dispatchEvent(new CustomEvent("open-chat-lorebook", { bubbles: true, composed: true }));
  }

  private openGlobalLorebooks(): void {
    this.dispatchEvent(new CustomEvent("open-chat-lorebook", {
      detail: { global: true },
      bubbles: true,
      composed: true,
    }));
  }

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      ${this._label ? html`<span class="label">${this._label}</span>` : null}
      <button ?disabled=${!store.activeChatId} @click=${this.openChatSettings}>Chat settings</button>
      <button @click=${this.openChatLorebook}>Lorebooks</button>
      <button @click=${this.toggleParty}>Party panel</button>
      <span class="spacer"></span>
      <details>
        <summary>Global</summary>
        <div class="menu">
          <button class="danger" @click=${this.closeChat}>Close chat</button>
          <div class="sep"></div>
          <button @click=${() => this.openLibrary("universes")}>Universes</button>
          <button @click=${() => this.openLibrary("promptbook")}>Promptbook</button>
          <button @click=${this.openGlobalLorebooks}>Lorebooks</button>
          <button @click=${() => this.openLibrary("characters")}>Characters</button>
          <button @click=${this.openSettings}>Settings</button>
          <button @click=${this.toggleCompressor}>Compress: ${this._enabled ? "on" : "off"}</button>
          ${this._enabled
            ? html`<label class="rate">rate ${Math.round(this._rate * 100)}%
                <input
                  type="range" min="40" max="90" step="5"
                  .value=${String(Math.round(this._rate * 100))}
                  @change=${this.setRate}
                />
              </label>`
            : null}
        </div>
      </details>
    `;
  }
}

customElements.define("chat-menu", ChatMenu);
