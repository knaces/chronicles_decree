import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { displayName } from "../../api/naming";
import "./settings-debug";
import "./debug-terminal";
import "./debug-capture";
import "./debug-image-lab";
import "../ui/ui-tabs";

export type DebugTab = "overview" | "capture" | "images" | "terminal";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "capture", label: "Capture" },
  { id: "images", label: "Images" },
  { id: "terminal", label: "Terminal" },
];

// Full-window wrapper for the Debug tab (?window=debug): payload/health
// overview plus the live client activity terminal.
export class DebugScreen extends LitElement {
  static properties = {
    initialTab: { attribute: false },
    _tab: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 60;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      header .spacer {
        flex: 1;
      }
      header .chat {
        font-size: var(--font-hint);
        color: var(--muted);
        max-width: 320px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      main {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: var(--space-3);
        display: flex;
        justify-content: center;
      }
      main > settings-debug {
        flex: 0 1 960px;
        min-width: 0;
      }
      main.terminal {
        padding: var(--space-2);
        justify-content: stretch;
      }
      main.terminal > debug-terminal {
        flex: 1;
        min-width: 0;
      }
      main.images > debug-image-lab {
        flex: 0 1 820px;
        min-width: 0;
      }
      main.capture {
        padding: var(--space-2);
        overflow: hidden;
        justify-content: stretch;
      }
      main.capture > debug-capture {
        flex: 1;
        min-width: 0;
        min-height: 0;
      }
    `,
  ];

  declare initialTab: DebugTab | "";
  declare _tab: DebugTab;
  private unsubscribe?: () => void;

  constructor() {
    super();
    this.initialTab = "";
    this._tab = "overview";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.applyInitialTab();
    this.unsubscribe = store.subscribe(() => this.requestUpdate());
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    super.disconnectedCallback();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("initialTab")) this.applyInitialTab();
  }

  private applyInitialTab(): void {
    if (this.initialTab === "overview" || this.initialTab === "capture" || this.initialTab === "images" || this.initialTab === "terminal") {
      this._tab = this.initialTab;
    }
  }

  private chatLabel(): string {
    const info = store.chatInfo;
    if (!store.activeChatId) return "no chat";
    const name = info?.name || (info ? displayName(info.universe) : "");
    return `chat #${store.activeChatId}${name ? ` · ${name}` : ""}`;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close"));
  }

  render() {
    return html`
      <header>
        <strong>Debug</strong>
        <ui-tabs
          .tabs=${TABS}
          .active=${this._tab}
          @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail as DebugTab)}
        ></ui-tabs>
        <span class="spacer"></span>
        <span class="chat">${this.chatLabel()}</span>
        <button @click=${this.close}>close</button>
      </header>
      <main class=${this._tab}>
        ${this._tab === "terminal"
          ? html`<debug-terminal></debug-terminal>`
          : this._tab === "capture"
            ? html`<debug-capture></debug-capture>`
            : this._tab === "images"
              ? html`<debug-image-lab></debug-image-lab>`
              : html`<settings-debug .standalone=${true}></settings-debug>`}
      </main>
    `;
  }
}

customElements.define("debug-screen", DebugScreen);
