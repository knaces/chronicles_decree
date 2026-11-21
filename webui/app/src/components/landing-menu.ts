import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { loadProfile } from "../state/profile";
import { auth } from "../state/auth";
import "./menu/app-menu";
import type { MenuItem, MenuItemAction } from "./menu/types";
import { libraryMenuItems, settingsMenuItems } from "./menu/builders";
import { dispatchMenuCommand } from "./menu/commands";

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
        flex-wrap: wrap;
        min-width: 0;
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
      @media (max-width: 560px) {
        .rate {
          display: none;
        }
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
      this._user = (await loadProfile()).name;
    } catch {
      this._user = "";
    }
  }

  private menuItems(): MenuItem[] {
    return [
      ...libraryMenuItems(),
      { id: "settings", label: "Settings", children: settingsMenuItems(auth.isAdmin) },
    ];
  }

  private onMenuSelect = (event: CustomEvent<{ item?: MenuItemAction }>): void => {
    const command = event.detail?.item?.command;
    if (command) dispatchMenuCommand(this, command);
  };

  private toggleCompressor(): void {
    dispatchMenuCommand(this, { type: "toggle-compressor" });
  }

  private setRate(e: Event): void {
    const rate = Number((e.target as HTMLInputElement).value) / 100;
    dispatchMenuCommand(this, { type: "compressor-rate", rate });
  }

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      <app-menu .items=${this.menuItems()} @menu-select=${this.onMenuSelect}></app-menu>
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
