import { LitElement, html, css, type PropertyValues } from "lit";
import { sharedStyles } from "./styles";
import { auth } from "../state/auth";
import { availableSettingsTabs, type SettingsTab } from "./settings-tabs";
import "./settings-profile";
import "./settings-appearance";
import "./settings-quick-replies";
import "./settings-compression";
import "./settings-scroll";
import "./settings-connections";
import "./settings-generation";
import "./settings-images";
import "./settings-history";
import "./settings-regex";
import "./settings-debug";
import "./settings-about";
import "./settings-system";
import "./settings-backup";
import "./settings-shared";

// Full settings surface: tabbed overlay and ?window=settings route.
export class SettingsScreen extends LitElement {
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
        gap: 6px;
        align-items: center;
        padding: 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
      }
      header .spacer {
        flex: 1;
      }
      button.tab.active {
        border-color: var(--accent);
        color: var(--accent);
      }
      main {
        flex: 1;
        overflow: auto;
        padding: 12px;
      }
      main.fill {
        display: flex;
        overflow: hidden;
      }
      main.fill > * {
        flex: 1;
        min-height: 0;
      }
    `,
  ];

  declare initialTab: SettingsTab | "";
  declare _tab: SettingsTab;

  constructor() {
    super();
    this.initialTab = "";
    this._tab = "profile";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.applyInitialTab();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("initialTab")) this.applyInitialTab();
  }

  private applyInitialTab(): void {
    if (!this.initialTab) return;
    if (this.tabs().some(([id]) => id === this.initialTab)) {
      this._tab = this.initialTab;
    }
  }

  private tabs(): [SettingsTab, string][] {
    return availableSettingsTabs(auth.isAdmin).map((tab) => [tab.id, tab.label]);
  }

  render() {
    return html`
      <header>
        <strong>Settings</strong>
        ${this.tabs().map(
          ([id, label]) => html`<button
            class="tab ${this._tab === id ? "active" : ""}"
            @click=${() => (this._tab = id)}
          >${label}</button>`,
        )}
        <span class="spacer"></span>
        <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
      </header>
      <main class=${this._tab === "connections" ? "fill" : ""}>
        ${this._tab === "profile" ? html`<settings-profile></settings-profile>` : null}
        ${this._tab === "appearance" ? html`<settings-appearance></settings-appearance>` : null}
        ${this._tab === "quickreplies" ? html`<settings-quick-replies></settings-quick-replies>` : null}
        ${this._tab === "connections" ? html`<settings-connections></settings-connections>` : null}
        ${this._tab === "compression" ? html`<settings-compression></settings-compression>` : null}
        ${this._tab === "scroll" ? html`<settings-scroll></settings-scroll>` : null}
        ${this._tab === "generation" ? html`<settings-generation></settings-generation>` : null}
        ${this._tab === "images" ? html`<settings-images></settings-images>` : null}
        ${this._tab === "history" ? html`<settings-history></settings-history>` : null}
        ${this._tab === "regex" ? html`<settings-regex></settings-regex>` : null}
        ${this._tab === "system" ? html`<settings-system></settings-system>` : null}
        ${this._tab === "backup" ? html`<settings-backup></settings-backup>` : null}
        ${this._tab === "shared" ? html`<settings-shared></settings-shared>` : null}
        ${this._tab === "debug" ? html`<settings-debug></settings-debug>` : null}
      ${this._tab === "about" ? html`<settings-about></settings-about>` : null}
      </main>
    `;
  }
}

customElements.define("settings-screen", SettingsScreen);
