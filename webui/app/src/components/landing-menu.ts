import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";

// Landing-page menu: global actions only (no chat/party/pop-out items).
export class LandingMenu extends LitElement {
  static properties = {
    _enabled: { state: true },
    _rate: { state: true },
    _user: { state: true },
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
        margin-right: 8px;
      }
      .spacer {
        flex: 1;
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

  declare _enabled: boolean;
  declare _rate: number;
  declare _user: string;
  private unsubscribe?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
    this._user = "";
    this.unsubscribe = store.subscribe(() => this.sync());
    void this.loadUser();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
  }

  private async loadUser(): Promise<void> {
    try {
      this._user = (await api.user.get()).name;
    } catch {
      this._user = "";
    }
  }

  private openLibrary(kind: string): void {
    this.dispatchEvent(new CustomEvent("open-library", { detail: kind, bubbles: true, composed: true }));
  }

  private openSettings(): void {
    this.dispatchEvent(new CustomEvent("open-settings", { bubbles: true, composed: true }));
  }

  private openLorebooks(): void {
    this.dispatchEvent(new CustomEvent("open-chat-lorebook", { bubbles: true, composed: true }));
  }

  private toggleCompressor(): void {
    this.dispatchEvent(new CustomEvent("toggle-compressor", { bubbles: true, composed: true }));
  }

  private setRate(e: Event): void {
    const rate = Number((e.target as HTMLInputElement).value) / 100;
    this.dispatchEvent(new CustomEvent<number>("compressor-rate", { detail: rate, bubbles: true, composed: true }));
  }

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      <button @click=${() => this.openLibrary("universes")}>Universes</button>
      <button @click=${() => this.openLibrary("promptbook")}>Promptbook</button>
      <button @click=${this.openLorebooks}>Lorebooks</button>
      <button @click=${() => this.openLibrary("characters")}>Characters</button>
      <button @click=${this.openSettings}>Settings</button>
      <span class="spacer"></span>
      <button title="Background LLMLingua-2 compression" @click=${this.toggleCompressor}>
        Compress: ${this._enabled ? "on" : "off"}
      </button>
      ${this._enabled
        ? html`<label class="rate">rate ${Math.round(this._rate * 100)}%
            <input
              type="range" min="40" max="90" step="5"
              .value=${String(Math.round(this._rate * 100))}
              @change=${this.setRate}
            />
          </label>`
        : null}
      <span class="muted">${this._user}</span>
    `;
  }
}

customElements.define("landing-menu", LandingMenu);
