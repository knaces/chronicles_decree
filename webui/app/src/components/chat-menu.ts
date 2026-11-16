import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { displayName } from "../api/naming";
import { auth } from "../state/auth";
import "./menu/app-menu";
import type { MenuItem, MenuItemAction } from "./menu/types";
import { divider, libraryMenuItems, settingsMenuItems } from "./menu/builders";
import { dispatchMenuCommand } from "./menu/commands";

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
        max-width: min(40vw, 360px);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: right;
        margin-left: 8px;
      }
      .spacer {
        flex: 1;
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
    this.sync();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    super.disconnectedCallback();
  }

  private sync(): void {
    this._enabled = store.compressorConfig.enabled;
    this._rate = store.compressorConfig.rate;
    const info = store.chatInfo;
    const fallback = info
      ? `${displayName(info.universe)}${info.scenario ? " / " + info.scenario : ""}`
      : store.activeChatId
        ? `chat #${store.activeChatId}`
        : "";
    this._label = info?.name && info.name !== info.scenario && info.name !== info.universe
      ? info.name
      : fallback;
  }

  private menuItems(): MenuItem[] {
    const children: MenuItem[] = [
      { id: "close-chat", label: "Close chat", danger: true, command: { type: "close-chat" } },
      { id: "context", label: "Context window", command: { type: "open-context" } },
      {
        id: "debug",
        label: "Debug",
        children: [
          { id: "debug-overview", label: "Overview", command: { type: "open-debug" } },
          { id: "debug-terminal", label: "Terminal", command: { type: "open-debug", tab: "terminal" } },
        ],
      },
      divider(),
      ...libraryMenuItems(),
      { id: "settings", label: "Settings", children: settingsMenuItems(auth.isAdmin) },
      divider(),
      {
        kind: "custom",
        id: "compressor",
        render: () => this.renderCompressor(),
      },
    ];
    return [{ id: "global", label: "Global", align: "right", children }];
  }

  private renderCompressor() {
    return html`
      <div class="custom-stack">
        <button title="Background LLMLingua-2 compression" @click=${this.toggleCompressor}>
          Compress: ${this._enabled ? "on" : "off"}
        </button>
        ${this._enabled
          ? html`<label class="custom-row">rate ${Math.round(this._rate * 100)}%
              <input
                type="range" min="40" max="90" step="5"
                .value=${String(Math.round(this._rate * 100))}
                @change=${this.setRate}
              />
            </label>`
          : null}
      </div>
    `;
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

  private toggleParty(): void {
    dispatchMenuCommand(this, { type: "toggle-party-panel" });
  }

  private toggleActivity(): void {
    dispatchMenuCommand(this, { type: "toggle-activity-panel" });
  }

  private openChatSettings(): void {
    dispatchMenuCommand(this, { type: "open-chat-settings" });
  }

  private openChatLorebook(): void {
    dispatchMenuCommand(this, { type: "open-chat-lorebook", global: false });
  }

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      <button ?disabled=${!store.activeChatId} @click=${this.openChatSettings}>Chat settings</button>
      <button @click=${this.openChatLorebook}>Lorebooks</button>
      <button @click=${this.toggleParty}>Party panel</button>
      <button @click=${this.toggleActivity}>Activity panel</button>
      <span class="spacer"></span>
      ${this._label ? html`<span class="label" title=${this._label}>${this._label}</span>` : null}
      <app-menu .items=${this.menuItems()} @menu-select=${this.onMenuSelect}></app-menu>
    `;
  }
}

customElements.define("chat-menu", ChatMenu);
